//! Replacing a file whole on disk: a temp file in the same directory, then a
//! rename over the target, so no reader ever sees a torn file.
//!
//! The checked write in [`crate::native`] starts from the same temp file.
//! [`replace`] with `durable` also flushes the temp file before the rename and the directory after it, so the
//! new bytes and the new name both survive a power cut. On macOS that flush is
//! `F_FULLFSYNC`, a full flush of the drive's cache, and costs milliseconds,
//! which is why [`crate::Vfs::write_file`] does without it.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

/// How many temp names a write tries before it gives up.
const TEMP_ATTEMPTS: u32 = 65;

/// Writes `bytes` to `path` through a temp file and a rename. `path`'s
/// directory must exist.
///
/// A symlink at `path` is replaced by a regular file, not written through.
/// Every failure removes the temp file.
pub(crate) fn replace(
    path: &Path,
    bytes: &[u8],
    durable: bool,
    mode: Option<u32>,
) -> io::Result<()> {
    let mut tmp = temp_beside(path, bytes, durable, mode)?;
    fs::rename(tmp.path(), path)?;
    tmp.disarm();
    if durable {
        sync_dir(path);
    }
    Ok(())
}

/// Writes `bytes` to a new temp file in `path`'s directory, ready to take
/// `path`'s place.
///
/// `mode` is its exact `0o777` mode bits on Unix. Without one it takes those
/// of the file at `path`, or that file's read-only flag on Windows; with no
/// file there either, the platform default.
pub(crate) fn temp_beside(
    path: &Path,
    bytes: &[u8],
    durable: bool,
    mode: Option<u32>,
) -> io::Result<TempGuard> {
    temp_named(path, bytes, durable, mode, temp_name)
}

/// [`temp_beside`] with the names passed in, so a test can take one first.
fn temp_named(
    path: &Path,
    bytes: &[u8],
    durable: bool,
    mode: Option<u32>,
    mut name_for: impl FnMut(&Path) -> PathBuf,
) -> io::Result<TempGuard> {
    let keep = given_permissions(mode).or_else(|| {
        fs::metadata(path)
            .ok()
            .filter(fs::Metadata::is_file)
            .map(|m| kept_permissions(&m))
    });
    for _ in 0..TEMP_ATTEMPTS {
        let candidate = name_for(path);
        let mut options = fs::OpenOptions::new();
        // `create_new` (O_EXCL): two writers never share a temp file.
        options.write(true).create_new(true);
        // Created with the kept mode, so an owner-only file's new content is
        // never readable by others while it is written.
        #[cfg(unix)]
        if let Some(perms) = &keep {
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            options.mode(perms.mode());
        }
        match options.open(&candidate) {
            Ok(mut file) => {
                // Armed before the first call that can fail.
                let guard = TempGuard::new(candidate);
                file.write_all(bytes)?;
                if let Some(perms) = keep {
                    file.set_permissions(perms)?;
                }
                if durable {
                    // Before the rename, or a crash can leave the name
                    // pointing at bytes that never reached the disk.
                    file.sync_all()?;
                }
                return Ok(guard);
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "every temp file name tried is taken",
    ))
}

/// A new name in `path`'s directory. Short and independent of the target's
/// name, so a target whose name is near the filesystem's limit still has room
/// for its temp file.
///
/// Random, because the name must not be one that a crash left behind: that
/// file can hold a text someone still wants. The bits come from std's random
/// hash keys, so the crate needs no dependency for them.
pub(crate) fn temp_name(path: &Path) -> PathBuf {
    use std::hash::{BuildHasher, Hasher};
    let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
    // The keys are per thread and a forked child inherits them; without the
    // process id a parent and child draw the same names.
    hasher.write_u32(std::process::id());
    let bits = hasher.finish() & 0xffff_ffff_ffff;
    parent_dir(path).join(format!(".vfs-seam-{bits:012x}.tmp"))
}

/// Flushes the names in `path`'s directory to the drive. Best effort: Windows
/// cannot open a directory, and a failure here costs the rename's durability,
/// not the file's contents.
pub(crate) fn sync_dir(path: &Path) {
    if let Ok(d) = fs::File::open(parent_dir(path)) {
        let _ = d.sync_all();
    }
}

/// Deletes a temp file, best effort: what it holds is known, so one that stays
/// is only litter.
pub(crate) fn discard(path: &Path) {
    // It may carry the target's read-only flag, and Windows refuses to delete
    // a read-only file.
    #[cfg(windows)]
    clear_readonly(path);
    let _ = fs::remove_file(path);
}

/// The directory that holds `path`. A bare name has the empty path as its
/// parent, which cannot be opened, so it maps to `.`.
pub(crate) fn parent_dir(path: &Path) -> &Path {
    path.parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
}

/// The permissions the replacement takes from the file it replaces. On Unix
/// only the `0o777` bits: the new file belongs to the writing process, so
/// setuid, setgid and sticky are not carried to a different owner.
fn kept_permissions(old: &fs::Metadata) -> fs::Permissions {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::Permissions::from_mode(old.permissions().mode() & 0o777)
    }
    #[cfg(not(unix))]
    {
        old.permissions()
    }
}

/// The permissions for an asked-for mode. Only the `0o777` bits, for the same
/// reason as [`kept_permissions`]. Nothing off Unix.
fn given_permissions(mode: Option<u32>) -> Option<fs::Permissions> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        mode.map(|m| fs::Permissions::from_mode(m & 0o777))
    }
    #[cfg(not(unix))]
    {
        let _ = mode;
        None
    }
}

/// Removes the temp file when dropped, unless disarmed, so no early return
/// can leave one behind.
pub(crate) struct TempGuard {
    path: PathBuf,
    armed: bool,
}

impl TempGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    /// Once the rename or the swap has succeeded, the temp path names nothing,
    /// or a file that is not ours to delete.
    pub(crate) fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempGuard {
    fn drop(&mut self) {
        if self.armed {
            discard(&self.path);
        }
    }
}

#[cfg(windows)]
pub(crate) fn clear_readonly(path: &Path) {
    if let Ok(meta) = fs::metadata(path) {
        let mut perms = meta.permissions();
        if perms.readonly() {
            // On Windows this clears only the read-only attribute.
            #[allow(clippy::permissions_set_readonly_false)]
            perms.set_readonly(false);
            let _ = fs::set_permissions(path, perms);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Up to the rename the target has its old bytes and the temp file all of
    /// the new ones, so no reader of either sees half a file.
    #[test]
    fn the_temp_file_is_whole_and_the_target_is_untouched() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("x.md");
        fs::write(&p, b"old").unwrap();
        let tmp = temp_beside(&p, b"new and longer", true, None).unwrap();
        assert_eq!(fs::read(tmp.path()).unwrap(), b"new and longer");
        assert_eq!(tmp.path().parent(), p.parent());
        assert_eq!(fs::read(&p).unwrap(), b"old");
        // As when a later step fails.
        let name = tmp.path().to_path_buf();
        drop(tmp);
        assert!(!name.exists());
        assert_eq!(fs::read(&p).unwrap(), b"old");
    }

    #[test]
    fn a_disarmed_guard_removes_nothing() {
        let d = tempfile::tempdir().unwrap();
        let theirs = d.path().join("renamed.tmp");
        fs::write(&theirs, b"someone else's file").unwrap();
        let mut guard = TempGuard::new(theirs.clone());
        guard.disarm();
        drop(guard);
        assert!(theirs.exists());
    }

    #[test]
    fn a_taken_temp_name_moves_on_and_leaves_that_file_alone() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("x.md");
        let taken = d.path().join(".taken");
        fs::write(&taken, b"mine").unwrap();
        let mut names = [taken.clone(), d.path().join(".free")].into_iter();
        let tmp = temp_named(&p, b"new", false, None, |_| names.next().unwrap()).unwrap();
        assert_eq!(tmp.path(), d.path().join(".free"));
        assert_eq!(fs::read(&taken).unwrap(), b"mine");
    }

    #[test]
    fn when_every_temp_name_is_taken_the_write_fails() {
        let d = tempfile::tempdir().unwrap();
        let taken = d.path().join(".taken");
        fs::write(&taken, b"mine").unwrap();
        let mut tried = 0;
        let name = |_: &Path| {
            tried += 1;
            taken.clone()
        };
        let err = temp_named(&d.path().join("x.md"), b"new", false, None, name).err();
        assert_eq!(err.unwrap().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(tried, TEMP_ATTEMPTS);
        assert_eq!(fs::read(&taken).unwrap(), b"mine");
    }

    #[test]
    fn a_bare_name_lives_in_the_current_directory() {
        assert_eq!(parent_dir(Path::new("x.md")), Path::new("."));
        assert_eq!(parent_dir(Path::new("a/x.md")), Path::new("a"));
    }
}
