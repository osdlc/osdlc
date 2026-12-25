//! File timestamps in the representation node speaks: node's
//! `statSync()` millisecond floats.
//!
//! # Why the arithmetic is spelled out rather than `as_secs_f64`
//!
//! Node computes `mtimeMs` as `sec * 1000 + nsec / 1000000` in `double`
//! arithmetic (`msFromTimeSpec` in its `lib/internal/fs/utils.js`), where
//! `sec` and `nsec` are the parts of a POSIX `timespec`. The obvious one-liner,
//! `as_secs_f64() * 1000.0`, rounds once more, to a float of seconds, and that
//! changes the result for about a quarter of present-day times.
//!
//! That matters to a cache that Node code and Rust code share and that tests
//! `cached.mtimeMs == file.mtimeMs`, an **exact** float comparison: a time one
//! bit off reads as a changed file. So the arithmetic here is Node's, with the
//! same operations in the same order.
//!
//! # Through a `Vfs`
//!
//! A [`Vfs`] reports whole nanoseconds ([`vfs_seam::Metadata::modified_ns`]),
//! which is what the walk and the vault caches stamp a file with:
//! [`modified_ns`] asks for it, and [`vfs_seam::ns_to_ms_f64`] turns it into
//! node's float with the same arithmetic as [`ms_since_epoch`]. The float
//! forms below take a `SystemTime` or a `std::fs::Metadata`, for native
//! callers that hold one.

use std::fs::Metadata;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use vfs_seam::Vfs;

/// A file's last modification through `vfs`, in nanoseconds since the epoch.
/// `None` when the file is not there or the host has no time for it, which a
/// cache must treat as never fresh.
pub fn modified_ns(vfs: &dyn Vfs, path: &Path) -> Option<i64> {
    vfs.metadata(path).ok().and_then(|m| m.modified_ns)
}

/// [`modified_ns`] in whole milliseconds, rounded down.
pub fn modified_ms(vfs: &dyn Vfs, path: &Path) -> Option<i64> {
    modified_ns(vfs, path).map(vfs_seam::ns_to_ms)
}

/// Milliseconds since the epoch, node's arithmetic exactly.
///
/// Pre-1970 timestamps exist on restored archives; node reports them negative
/// rather than clamping, so this does too. A `timespec` counts such a time as
/// whole seconds rounded down plus nanoseconds forward from there, and the last
/// bit of the float depends on it.
pub fn ms_since_epoch(t: SystemTime) -> f64 {
    match t.duration_since(UNIX_EPOCH) {
        Ok(d) => d.as_secs() as f64 * 1000.0 + f64::from(d.subsec_nanos()) / 1_000_000.0,
        Err(e) => {
            let d = e.duration();
            let (sec, nsec) = match d.subsec_nanos() {
                0 => (d.as_secs(), 0),
                nanos => (d.as_secs() + 1, 1_000_000_000 - nanos),
            };
            -(sec as f64) * 1000.0 + f64::from(nsec) / 1_000_000.0
        }
    }
}

/// `statSync().mtimeMs`. `0.0` when the platform cannot supply one — which a
/// cache must treat as never-fresh rather than as a valid timestamp.
pub fn mtime_ms(meta: &Metadata) -> f64 {
    meta.modified().map(ms_since_epoch).unwrap_or(0.0)
}

/// `st.birthtimeMs || st.mtimeMs`: birthtime where the platform has it,
/// falling back to mtime (not to `ctimeMs`, the time of the last change to the
/// file's metadata).
///
/// JavaScript's `||` also falls through on `0`, which is what node reports for
/// a filesystem without birthtime, so a birthtime of `0` falls back here too.
pub fn created_ms(meta: &Metadata) -> f64 {
    let birth = meta.created().map(ms_since_epoch).unwrap_or(0.0);
    if birth != 0.0 {
        return birth;
    }
    mtime_ms(meta)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn the_arithmetic_is_nodes_and_not_the_convenient_one() {
        // The divergence this module exists to prevent, on a timestamp whose
        // nanoseconds do not divide evenly: `as_secs_f64() * 1000.0` rounds
        // once more and lands elsewhere.
        let t = UNIX_EPOCH + Duration::new(1_784_508_521, 15_838);
        let ours = ms_since_epoch(t);
        let convenient = t.duration_since(UNIX_EPOCH).unwrap().as_secs_f64() * 1000.0;
        assert_ne!(
            ours.to_bits(),
            convenient.to_bits(),
            "if these agree the fixture no longer exercises the difference"
        );
        assert_eq!(ours, 1_784_508_521_000.015_9);
        assert_eq!(convenient, 1_784_508_521_000.015_6);
        // The `Vfs` stamp gives the same float.
        assert_eq!(
            vfs_seam::ns_to_ms_f64(1_784_508_521_000_015_838).to_bits(),
            ours.to_bits()
        );
    }

    #[test]
    fn modified_ms_reads_the_vfs_time() {
        let vfs = vfs_seam::MemVfs::new();
        vfs.insert("/v/a.md", "x").unwrap();
        vfs.set_modified_ns(Path::new("/v/a.md"), Some(1_700_000_000_123_456_789))
            .unwrap();
        assert_eq!(
            modified_ns(&vfs, Path::new("/v/a.md")),
            Some(1_700_000_000_123_456_789)
        );
        assert_eq!(
            modified_ms(&vfs, Path::new("/v/a.md")),
            Some(1_700_000_000_123)
        );
        assert_eq!(modified_ms(&vfs, Path::new("/v/gone.md")), None);
    }

    #[test]
    fn a_pre_epoch_timestamp_is_negative_rather_than_clamped() {
        let t = UNIX_EPOCH - Duration::from_millis(1500);
        assert_eq!(ms_since_epoch(t), -1500.0);
    }

    #[test]
    fn a_pre_epoch_timestamp_is_nodes_to_the_last_bit() {
        // Node 22's `statSync().mtimeMs` for a file with this time. Negating
        // the float of the distance to 1970 gives -112.2931. The times here are
        // whole 100 ns, the unit a `SystemTime` counts in on Windows.
        let t = UNIX_EPOCH - Duration::from_nanos(112_293_100);
        assert_eq!(ms_since_epoch(t), -112.293_099_999_999_98);
        // The `Vfs` stamp gives the same float, on both sides of 1970 and at
        // a whole second.
        for ns in (-3_000_000_000..=3_000_000_000_i64).step_by(12_345_700) {
            for ns in [ns, ns - ns % 1_000_000_000] {
                let distance = Duration::from_nanos(ns.unsigned_abs());
                let t = if ns < 0 {
                    UNIX_EPOCH - distance
                } else {
                    UNIX_EPOCH + distance
                };
                assert_eq!(
                    ms_since_epoch(t).to_bits(),
                    vfs_seam::ns_to_ms_f64(ns).to_bits(),
                    "{ns}"
                );
            }
        }
    }

    #[test]
    fn created_falls_back_to_mtime_when_birthtime_is_absent() {
        // Not asserting WHICH is used — that is the platform's business — only
        // that a real file gets a real timestamp from either path.
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("a.md");
        std::fs::write(&p, "x").unwrap();
        let meta = std::fs::metadata(&p).unwrap();
        assert!(created_ms(&meta) > 0.0);
        assert!(mtime_ms(&meta) > 0.0);
    }
}
