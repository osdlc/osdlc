//! The [`Vfs`] trait and its three implementations.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

use crate::error::VfsError;
#[cfg(feature = "native")]
use crate::native;
use crate::write_if::{
    CheckedOutcome, Expect, Step, WriteIfGuarantee, WriteOutcome, check, etag, write_if_by_check,
};

/// One entry in a directory listing. Deliberately the minimum a walk needs:
/// a name and whether to descend into it.
///
/// `is_dir` is resolved *without* following symlinks, matching the walker's
/// contract — a symlinked directory reports `is_dir: false` and is therefore
/// never descended into.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirEntry {
    /// The entry's file name.
    pub name: String,
    /// Whether the entry is a directory (symlinks are not followed).
    pub is_dir: bool,
}

/// What [`Vfs::metadata`] reports about one path: the size and the
/// modification time, the two things an incremental cache stamps a file with.
///
/// Symlinks are not followed, as with [`DirEntry::is_dir`].
///
/// # Why the time is whole nanoseconds
///
/// The time is an `i64` count of nanoseconds, not milliseconds and not a
/// float. It is what the operating system reports, so nothing is lost, and
/// two stamps compare exactly. A host that must match a JavaScript tool's
/// fractional `mtimeMs` (for JS consumers, e.g. Obsidian, or a cache shared
/// with node) derives it with [`Metadata::modified_ms_f64`], which does
/// node's arithmetic, and a JS host turns an `mtimeMs` back into
/// nanoseconds with [`ms_f64_to_ns`]. An `f64` of milliseconds cannot hold
/// every nanosecond of a present-day time, so storing one would lose the
/// value it is derived from. An `i64` covers the years 1677 to 2262; a time
/// outside them is `None`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Metadata {
    /// Size in bytes. `0` for a directory.
    pub len: u64,
    /// Last modification, in nanoseconds since the Unix epoch. `None` when
    /// the host cannot supply one, which a cache must treat as never fresh.
    /// A host with only whole milliseconds uses `ms.checked_mul(1_000_000)`;
    /// a JS host with node's fractional `mtimeMs` uses [`ms_f64_to_ns`].
    pub modified_ns: Option<i64>,
    /// Whether the path is a directory.
    pub is_dir: bool,
    /// Whether the path is itself a symlink. `len` and `modified_ns` then
    /// describe the link, not its target.
    pub is_symlink: bool,
}

impl Metadata {
    /// A file of `len` bytes, last changed at `modified_ns` (nanoseconds
    /// since the Unix epoch).
    pub fn file_ns(len: u64, modified_ns: Option<i64>) -> Self {
        Self {
            len,
            modified_ns,
            is_dir: false,
            is_symlink: false,
        }
    }

    /// A directory, last changed at `modified_ns` (nanoseconds since the
    /// Unix epoch).
    pub fn dir_ns(modified_ns: Option<i64>) -> Self {
        Self {
            len: 0,
            modified_ns,
            is_dir: true,
            is_symlink: false,
        }
    }

    /// The modification time in whole milliseconds, rounded down. See
    /// [`ns_to_ms`].
    pub fn modified_ms(&self) -> Option<i64> {
        self.modified_ns.map(ns_to_ms)
    }

    /// The modification time in fractional milliseconds, equal to node's
    /// `fs.statSync().mtimeMs` for the same file. See [`ns_to_ms_f64`].
    pub fn modified_ms_f64(&self) -> Option<f64> {
        self.modified_ns.map(ns_to_ms_f64)
    }
}

/// Nanoseconds since the epoch as whole milliseconds, rounded down (toward
/// the past, also before 1970).
pub fn ns_to_ms(ns: i64) -> i64 {
    ns.div_euclid(1_000_000)
}

/// Nanoseconds since the epoch as fractional milliseconds, with node's
/// arithmetic: `sec * 1000 + nsec / 1e6` in `f64`, where `sec` and `nsec`
/// are the parts of a POSIX `timespec` (`nsec` is never negative).
///
/// The two operations, in that order, are the point. `ns as f64 / 1e6`
/// rounds differently in the last bit for most present-day times, and a cache
/// that compares `mtimeMs` exactly would then see every file as changed.
pub fn ns_to_ms_f64(ns: i64) -> f64 {
    let sec = ns.div_euclid(1_000_000_000);
    let nsec = ns.rem_euclid(1_000_000_000);
    sec as f64 * 1000.0 + nsec as f64 / 1_000_000.0
}

/// Fractional milliseconds since the epoch, such as node's `mtimeMs`, as
/// whole nanoseconds: the way back from [`ns_to_ms_f64`], for a JS host that
/// fills in [`Metadata::modified_ns`].
///
/// The whole milliseconds and the fraction are converted apart, and the
/// fraction rounds to the nearest nanosecond, a tie to the later one (also
/// before 1970). `ms * 1e6` in `f64` would not do: an `f64` of nanoseconds
/// since 1970 has no room for the last digits.
///
/// The result is the nanosecond nearest the `f64`, which for a present-day
/// time is only within about an eighth of a microsecond of the one the
/// operating system reported, because that is all an `f64` of milliseconds
/// holds. It is near enough that [`ns_to_ms_f64`] gives back the same
/// `mtimeMs`, bit for bit, so a cache that compares `mtimeMs` sees no change.
///
/// `None` for NaN, an infinity, or a time outside what an `i64` of
/// nanoseconds holds (before 1677 or after 2262).
pub fn ms_f64_to_ns(ms: f64) -> Option<i64> {
    if !ms.is_finite() {
        return None;
    }
    let whole = ms.floor();
    let frac_ns = ((ms - whole) * 1_000_000.0).round() as i128;
    // `as i64` saturates, and a saturated value fails the `try_from`. In
    // `i128` the product cannot overflow.
    i64::try_from(whole as i64 as i128 * 1_000_000 + frac_ns).ok()
}

/// The host's filesystem, as this crate needs it.
pub trait Vfs {
    /// Reads a file's bytes.
    fn read_file(&self, path: &Path) -> Result<Vec<u8>, VfsError>;
    /// Lists a directory's entries.
    fn read_dir(&self, path: &Path) -> Result<Vec<DirEntry>, VfsError>;
    /// Writes a file, replacing any existing one. The parent directory must
    /// exist.
    ///
    /// No check and no promise about what was there: [`Vfs::write_if`] is
    /// the write for a file someone else may also be editing.
    fn write_file(&self, path: &Path, bytes: &[u8]) -> Result<(), VfsError>;
    /// Creates a directory and its parents.
    fn create_dir_all(&self, path: &Path) -> Result<(), VfsError>;
    /// Whether the path exists. A link is followed, so a dangling one does
    /// not; [`Vfs::metadata`] and [`Vfs::is_symlink`] see the link itself.
    fn exists(&self, path: &Path) -> bool;
    /// The size and modification time of a file or directory, without
    /// following a symlink. A path that is not there is a `NotFound` error.
    fn metadata(&self, path: &Path) -> Result<Metadata, VfsError>;
    /// Whether the file has its execute bit set.
    fn is_executable(&self, path: &Path) -> bool;
    /// Sets or clears the file's execute bit.
    fn set_executable(&self, path: &Path, yes: bool) -> Result<(), VfsError>;

    /// Moves a file, or a directory with everything under it, from `from` to
    /// `to`.
    ///
    /// The contract is deliberately narrower than `std::fs::rename`: `from`
    /// must exist, `to` must **not**, and `to`'s parent directory must. The
    /// platforms replace a file at `to` silently, and differ on what they do
    /// with a directory there, so a seam that passed the platform's answer
    /// through would lose a file on every host and make the same swap succeed
    /// on one host and fail on another. Refusing an occupied
    /// destination everywhere keeps the one calling pattern — rename the old
    /// aside, rename the new in — portable, and that pattern is the whole
    /// reason the method exists: it is the temp-and-rename the marketplace's
    /// atomic commit stages through.
    fn rename(&self, from: &Path, to: &Path) -> Result<(), VfsError>;

    /// Removes a file, or a directory and everything under it.
    ///
    /// Removing what is not there is an error rather than a no-op. The
    /// callers this serves — the swap's rollback, and later the orphan sweep
    /// — know exactly what they expect to remove, and a silent pass on a
    /// missing path would hide the moment they are wrong about it. A caller
    /// that genuinely does not care asks [`Vfs::exists`] first.
    ///
    /// The implementations here refuse the root, the current directory and one
    /// above it (`..`), for [`Vfs::rename`] too.
    fn remove(&self, path: &Path) -> Result<(), VfsError>;

    /// Writes `bytes` at `path` only if what is there matches `expect`: the
    /// compare-and-swap write. The parent directory must exist.
    ///
    /// The check comes first. A mismatch is [`WriteOutcome::Conflict`], not
    /// an error, and writes nothing; an [`Expect::Etag`] with nothing at the
    /// path is a conflict too (the file was removed since it was read). Then,
    /// if the bytes are already there, it is [`WriteOutcome::Unchanged`] and
    /// nothing is touched, so an autosave of the same text never moves the
    /// modification time. Otherwise the bytes are written and the outcome
    /// is [`WriteOutcome::Written`] with their etag.
    ///
    /// Required, not defaulted, so no backend inherits a weak guarantee
    /// without saying so: [`Vfs::write_if_guarantee`] states the one it keeps.
    /// A backend with nothing better calls [`write_if_by_check`] by name.
    ///
    /// # Errors
    ///
    /// An unreadable file (anything but not-found) is an error, never taken
    /// for an absent one; so is a failed write.
    fn write_if(
        &self,
        path: &Path,
        bytes: &[u8],
        expect: Expect<'_>,
    ) -> Result<WriteOutcome, VfsError>;

    /// How this backend keeps [`Vfs::write_if`]'s promise: the least it gives
    /// anywhere. [`Vfs::write_if_guarantee_at`] answers for one directory.
    fn write_if_guarantee(&self) -> WriteIfGuarantee;

    /// How this backend keeps the promise of [`Vfs::write_if`],
    /// [`Vfs::remove_if`] and [`Vfs::rename_if`] for the files in `dir`. On
    /// disks it depends on the filesystem.
    ///
    /// The default is [`Vfs::write_if_guarantee`]. [`NativeVfs`] tries it out
    /// with two small temp files in `dir`, so ask once and keep the answer.
    ///
    /// # Errors
    ///
    /// When `dir` cannot be written to.
    fn write_if_guarantee_at(&self, dir: &Path) -> Result<WriteIfGuarantee, VfsError> {
        let _ = dir;
        Ok(self.write_if_guarantee())
    }

    /// Removes the file at `path` only if its etag is `expected` (see
    /// [`etag`]). A different file, or none, is a
    /// [`CheckedOutcome::Conflict`] and stays.
    ///
    /// The default reads, checks, then calls [`Vfs::remove`], so a write in
    /// between is lost with the file. [`MemVfs`] and [`NativeVfs`] do better.
    ///
    /// # Errors
    ///
    /// An unreadable file or a directory is an error, never taken for an
    /// absent file; so is a failed removal.
    fn remove_if(&self, path: &Path, expected: &str) -> Result<CheckedOutcome, VfsError> {
        match checked(self.read_file(path), expected)? {
            CheckedOutcome::Done => self.remove(path).map(|()| CheckedOutcome::Done),
            conflict => Ok(conflict),
        }
    }

    /// Renames the file at `from` to `to` only if its etag is `expected` (see
    /// [`etag`]). A different file, or none, is a
    /// [`CheckedOutcome::Conflict`] and stays. For `to`, the rules are those of
    /// [`Vfs::rename`]: it must be free, and its parent must exist.
    ///
    /// The default reads, checks, then calls [`Vfs::rename`], so what is
    /// renamed can be a newer file. [`MemVfs`] and [`NativeVfs`] do better.
    ///
    /// # Errors
    ///
    /// An unreadable file or a directory at `from`; an occupied `to`, or one
    /// without a parent.
    fn rename_if(
        &self,
        from: &Path,
        to: &Path,
        expected: &str,
    ) -> Result<CheckedOutcome, VfsError> {
        match checked(self.read_file(from), expected)? {
            CheckedOutcome::Done => self.rename(from, to).map(|()| CheckedOutcome::Done),
            conflict => Ok(conflict),
        }
    }

    /// Is this path itself a symlink — the link, not what it points at?
    ///
    /// The question a tool that refuses links asks (skillwright's skill discovery, for one): a source may not contain
    /// links, because a link reads as inside the tree and resolves outside
    /// it, and a bundle copied file-by-file would silently flatten it.
    /// [`Vfs::read_dir`] already refuses to *descend* into a symlinked
    /// directory by reporting `is_dir: false` — but that makes a linked
    /// directory indistinguishable from a file, and refusing loudly needs the
    /// two told apart. This method is that distinction.
    ///
    /// The default is `false`, mirroring [`Vfs::canonicalize`]'s lexical
    /// default: a host with no link resolution — [`MemVfs`], or the wasm
    /// bridge when its host object has no link methods — has no links to
    /// report, and the honest answer costs it no new method.
    fn is_symlink(&self, _path: &Path) -> bool {
        false
    }

    /// Where `path` really leads, with every symlink on the way resolved.
    ///
    /// The containment check in a write guard compares a
    /// destination root against a path under it, and a lexical comparison walks
    /// straight past a symlinked alias: `dest/skills/x` is inside `dest/` by
    /// every rule a string can state, and outside it on disk the moment
    /// `dest/skills` is a link. Only this method can tell the difference, and
    /// only a host holding a real filesystem can implement it.
    ///
    /// # The default is lexical — a floor, not an answer
    ///
    /// A host with no link resolution — the wasm bridge when its host object
    /// has no link methods, [`MemVfs`], any tree that has no links to see
    /// through — gets `.` and
    /// `..` folded away and nothing else — never *weaker* than the lexical
    /// rule the check also applies. A host that can resolve links should
    /// override this.
    ///
    /// # Errors
    ///
    /// Implementations that resolve links report a path that does not exist as
    /// an error, exactly as `std::fs::canonicalize` does — there is nothing on
    /// disk to follow. Callers are expected to walk up to an ancestor that does
    /// exist rather than treat that as a refusal.
    fn canonicalize(&self, path: &Path) -> Result<PathBuf, VfsError> {
        Ok(normalize(path))
    }

    /// Can a symlink hide from this host?
    ///
    /// `true` means either [`Vfs::canonicalize`] reflects the physical
    /// filesystem ([`NativeVfs`]) or the tree cannot hold a link at all
    /// ([`MemVfs`]) — so a lexical answer is a complete answer. The default
    /// is `false`: a bridge that left `canonicalize` at the lexical default
    /// while fronting a real filesystem (the wasm bridge over a host object
    /// with no link methods) is exactly the host a link can hide from, and the
    /// publish rail must not narrow there.
    fn sees_links(&self) -> bool {
        false
    }

    /// The target text of the symlink at `path`, unresolved, as
    /// `std::fs::read_link` answers.
    ///
    /// The guard asks this of a path that [`Vfs::canonicalize`] cannot
    /// resolve, so a dangling link is checked by where its target would land.
    /// The default is an error: a host with no links has none to read. A host
    /// that overrides [`Vfs::canonicalize`] must override this too, or a
    /// dangling link is not followed.
    fn read_link(&self, path: &Path) -> Result<PathBuf, VfsError> {
        Err(VfsError::io(
            path,
            io::Error::new(io::ErrorKind::Unsupported, "this host has no symlinks"),
        ))
    }
}

/// `std::fs`. What a CLI and this crate's own tests use.
#[cfg(feature = "native")]
#[derive(Debug, Clone, Copy, Default)]
pub struct NativeVfs;

#[cfg(feature = "native")]
impl NativeVfs {
    /// [`Vfs::write_file`], flushed to the drive like [`Vfs::write_if`], so the
    /// new bytes survive a power cut. A blind write: it replaces whatever is
    /// there.
    ///
    /// `mode` is the exact Unix permission bits of the file, whatever the umask
    /// and the old file's mode. Only the `0o777` bits are used. `None` keeps the
    /// old file's bits, or gives a new file the platform default. Ignored off
    /// Unix.
    ///
    /// # Errors
    ///
    /// The parent directory does not exist, or a step of the write failed. The
    /// file at `path` is then as it was.
    pub fn write_durable(
        &self,
        path: &Path,
        bytes: &[u8],
        mode: Option<u32>,
    ) -> Result<(), VfsError> {
        crate::atomic::replace(path, bytes, true, mode).map_err(|e| VfsError::io(path, e))
    }
}

#[cfg(feature = "native")]
impl Vfs for NativeVfs {
    fn metadata(&self, path: &Path) -> Result<Metadata, VfsError> {
        let meta = std::fs::symlink_metadata(path).map_err(|e| VfsError::io(path, e))?;
        let modified_ns = meta.modified().ok().and_then(system_time_ns);
        Ok(Metadata {
            len: if meta.is_dir() { 0 } else { meta.len() },
            modified_ns,
            is_dir: meta.is_dir(),
            is_symlink: meta.file_type().is_symlink(),
        })
    }

    fn read_file(&self, path: &Path) -> Result<Vec<u8>, VfsError> {
        std::fs::read(path).map_err(|e| VfsError::io(path, e))
    }

    fn read_dir(&self, path: &Path) -> Result<Vec<DirEntry>, VfsError> {
        let entries = std::fs::read_dir(path).map_err(|e| VfsError::io(path, e))?;
        let mut out = Vec::new();
        for entry in entries {
            // A listing that breaks off is an error, never a shorter listing.
            let entry = entry.map_err(|e| VfsError::io(path, e))?;
            // `DirEntry::file_type` reads the link itself, not its target, so a
            // symlink to a directory is reported as a non-directory and the
            // walk above never follows it.
            let is_dir = entry.file_type().is_ok_and(|t| t.is_dir());
            // Lossy because `DirEntry::name` is a `String`: a name that is not
            // UTF-8 cannot cross the wasm boundary intact, and mangling it here
            // costs at most one unreachable path on one exotic filesystem.
            out.push(DirEntry {
                name: entry.file_name().to_string_lossy().into_owned(),
                is_dir,
            });
        }
        Ok(out)
    }

    /// Whole or not at all: a temp file beside the target, then a rename over
    /// it, so a reader never sees a torn file. Not flushed to the drive, which
    /// on macOS would cost milliseconds a file (a full cache flush), so a
    /// power cut can still lose it; [`Vfs::write_if`] flushes.
    ///
    /// The file's mode is kept. A symlink at `path` is replaced by a regular
    /// file, not written through.
    fn write_file(&self, path: &Path, bytes: &[u8]) -> Result<(), VfsError> {
        crate::atomic::replace(path, bytes, false, None).map_err(|e| VfsError::io(path, e))
    }

    /// Read, check, then swap a temp file with the file at `path` and check
    /// what came out. Linux and macOS swap in one step. On Windows nothing is
    /// at `path` for a moment. A write by another program in between comes out there, is
    /// swapped back, and is a [`WriteOutcome::Conflict`]. For the moment that
    /// takes, other programs see the new bytes.
    ///
    /// The file that came out is read once more before it is deleted, because a
    /// program that still has it open can write to it. A write that program
    /// makes after that is lost, as it is with any save by replacement.
    ///
    /// Programs that write through this crate take turns, by a lock on the
    /// directory that they hold for the swap and the check. On Windows only the
    /// writers of one process do.
    ///
    /// Two writes by other programs in the same moment can leave a text that
    /// has no place to go back to. That is an error, and [`VfsError::kept`]
    /// names the file that text is in. A crash in the same moment can leave the
    /// other program's text in a `.vfs-seam-*.tmp` file beside `path`.
    ///
    /// Not every disk can swap ([`Vfs::write_if_guarantee_at`]). On one that
    /// cannot, this renames over the target right after a second check.
    /// [`Expect::Any`] always renames.
    ///
    /// The temp file and the directory are flushed to the drive, so the new
    /// bytes survive a power cut.
    ///
    /// The check reads through a symlink at `path`, and the write replaces the
    /// link. So a dangling link counts as absent, for [`Expect::Absent`] too.
    fn write_if(
        &self,
        path: &Path,
        bytes: &[u8],
        expect: Expect<'_>,
    ) -> Result<WriteOutcome, VfsError> {
        native::write_if(&native::Disk, path, bytes, expect)
    }

    /// The least any disk gives: [`WriteIfGuarantee::CheckThenReplace`].
    fn write_if_guarantee(&self) -> WriteIfGuarantee {
        WriteIfGuarantee::CheckThenReplace
    }

    /// [`WriteIfGuarantee::SwapThenCheck`] where a swap works: the usual disks
    /// of Linux, macOS (APFS) and Windows (NTFS). A network drive, a FAT disk
    /// or a path longer than Windows' 260 characters often cannot.
    fn write_if_guarantee_at(&self, dir: &Path) -> Result<WriteIfGuarantee, VfsError> {
        native::guarantee_at(&native::Disk, dir)
    }

    /// Moves the file out of the way, reads it there, and deletes it only when
    /// it is still the expected one. Otherwise it goes back. [`VfsError::kept`]
    /// names it when a new file has taken its place meanwhile.
    fn remove_if(&self, path: &Path, expected: &str) -> Result<CheckedOutcome, VfsError> {
        native::remove_if(&native::Disk, path, expected)
    }

    /// Renames, reads the file at its new name, and renames it back when it is
    /// not the expected one. [`VfsError::kept`] names it when a new file has
    /// taken the old name meanwhile.
    fn rename_if(
        &self,
        from: &Path,
        to: &Path,
        expected: &str,
    ) -> Result<CheckedOutcome, VfsError> {
        native::rename_if(&native::Disk, from, to, expected, || occupied(to))
    }

    fn create_dir_all(&self, path: &Path) -> Result<(), VfsError> {
        std::fs::create_dir_all(path).map_err(|e| VfsError::io(path, e))
    }

    fn exists(&self, path: &Path) -> bool {
        path.exists()
    }

    #[cfg(unix)]
    fn is_executable(&self, path: &Path) -> bool {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path).is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
    }

    /// Windows has no execute bit. Reporting `false` rather than guessing from
    /// an extension keeps the answer honest; the publish writer treats an
    /// unset bit as "nothing to do".
    #[cfg(not(unix))]
    fn is_executable(&self, _path: &Path) -> bool {
        false
    }

    #[cfg(unix)]
    fn set_executable(&self, path: &Path, yes: bool) -> Result<(), VfsError> {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = std::fs::metadata(path)
            .map_err(|e| VfsError::io(path, e))?
            .permissions();
        let mode = perms.mode();
        perms.set_mode(if yes { mode | 0o111 } else { mode & !0o111 });
        std::fs::set_permissions(path, perms).map_err(|e| VfsError::io(path, e))
    }

    /// A no-op, not an error: the caller asked for a bit this platform does
    /// not have, and failing the whole publish over it would be the wrong trade.
    #[cfg(not(unix))]
    fn set_executable(&self, _path: &Path, _yes: bool) -> Result<(), VfsError> {
        Ok(())
    }

    fn rename(&self, from: &Path, to: &Path) -> Result<(), VfsError> {
        if always_there(&normalize(from)) {
            return Err(stays(from));
        }
        // Asked first, so a missing source is reported as the source, and a
        // `NotFound` from the rename below can only be `to`'s parent.
        std::fs::symlink_metadata(from).map_err(|e| VfsError::io(from, e))?;
        // The occupied-destination refusal is the contract's, not the
        // platform's: `std::fs::rename` would replace a file here. A
        // destination that is a link counts as occupied: the link, not its
        // target, is what a rename onto it would clobber.
        if std::fs::symlink_metadata(to).is_ok() {
            return Err(occupied(to));
        }
        native::move_new(&native::Disk, from, to).map_err(|e| match e.kind() {
            // It appeared since the look above.
            io::ErrorKind::AlreadyExists => occupied(to),
            io::ErrorKind::NotFound => VfsError::io(to, e),
            _ => VfsError::io(from, e),
        })
    }

    fn remove(&self, path: &Path) -> Result<(), VfsError> {
        if always_there(&normalize(path)) {
            // `remove_dir_all` would empty the directory and then fail.
            return Err(stays(path));
        }
        // `symlink_metadata`, so a link is removed as itself: it reports as
        // not-a-directory, `remove_file` unlinks it, and whatever it pointed
        // at is untouched. Following it first would delete the target.
        let meta = std::fs::symlink_metadata(path).map_err(|e| VfsError::io(path, e))?;
        if meta.is_dir() {
            std::fs::remove_dir_all(path)
        } else {
            std::fs::remove_file(path)
        }
        .map_err(|e| VfsError::io(path, e))
    }

    /// The real thing, like [`NativeVfs::canonicalize`]: the one
    /// implementation with links to see.
    fn is_symlink(&self, path: &Path) -> bool {
        std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink())
    }

    /// The real thing. This is the one implementation that can see a symlink,
    /// and it is the reason the method is on the trait at all.
    fn canonicalize(&self, path: &Path) -> Result<PathBuf, VfsError> {
        std::fs::canonicalize(path).map_err(|e| VfsError::io(path, e))
    }

    fn sees_links(&self) -> bool {
        true
    }

    fn read_link(&self, path: &Path) -> Result<PathBuf, VfsError> {
        std::fs::read_link(path).map_err(|e| VfsError::io(path, e))
    }
}

/// An in-memory tree.
///
/// Public rather than `#[cfg(test)]` on purpose: integration tests, examples and
/// any host that wants to rehearse a publish need a filesystem that exists
/// where no filesystem does. It is also the cheapest way to write a walk test
/// that does not depend on what a real directory happens to return first.
///
/// Faithful to `std::fs` where it matters — writing into a directory that was
/// never created fails, and rewriting a file keeps its execute bit — so a test
/// that passes here is not passing on leniency the native path does not have.
/// The root and the current directory (`.`, which a bare name is written into)
/// are always there, as on a disk.
///
/// It has no symlinks, so it keeps the trait's lexical [`Vfs::canonicalize`]:
/// there is nothing here for a resolver to see through, and inventing one would
/// let a test pass on a filesystem property no real tree has.
///
/// # Modification times
///
/// Every write stamps the file with the next tick of a counter that starts at
/// 1 ms and goes up by 1 ms per write, so a rewrite always reads as changed,
/// even at the same size, and in whole milliseconds too. A tick that a test
/// already gave the file by hand is skipped.
/// [`MemVfs::set_modified_ns`] sets a file's time outright, to the
/// nanosecond, for a test that wants a particular one. Directories report no
/// time.
///
/// # Threads
///
/// `Send` and `Sync`: the tree sits behind one lock, so a server can share
/// one between requests, and [`Vfs::write_if`]'s check and write happen under
/// that lock as one step ([`WriteIfGuarantee::Atomic`]).
#[derive(Debug, Default)]
pub struct MemVfs {
    inner: Mutex<Tree>,
    tick: AtomicI64,
}

#[derive(Debug, Default)]
struct Tree {
    dirs: BTreeSet<PathBuf>,
    files: BTreeMap<PathBuf, MemFile>,
}

#[derive(Debug, Clone)]
struct MemFile {
    bytes: Vec<u8>,
    executable: bool,
    modified_ns: Option<i64>,
}

impl Tree {
    fn is_dir(&self, path: &Path) -> bool {
        always_there(path) || self.dirs.contains(path)
    }

    fn read(&self, path: &Path) -> Result<Vec<u8>, VfsError> {
        let path = normalize(path);
        match self.files.get(&path) {
            Some(file) => Ok(file.bytes.clone()),
            None if self.is_dir(&path) => Err(is_a_directory(&path)),
            None => Err(missing(&path)),
        }
    }
}

impl MemVfs {
    /// Creates an empty in-memory filesystem.
    pub fn new() -> Self {
        Self::default()
    }

    /// Writes `bytes` at `path`, creating the parent directories first. The
    /// short way to fill a tree in a test.
    pub fn insert(&self, path: impl AsRef<Path>, bytes: impl AsRef<[u8]>) -> Result<(), VfsError> {
        let path = path.as_ref();
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            self.create_dir_all(parent)?;
        }
        self.write_file(path, bytes.as_ref())
    }

    /// Sets the modification time [`Vfs::metadata`] reports for the file at
    /// `path`, in nanoseconds since the epoch. The next write to it stamps a
    /// new time over this one.
    pub fn set_modified_ns(&self, path: &Path, modified_ns: Option<i64>) -> Result<(), VfsError> {
        let path = normalize(path);
        match self.tree().files.get_mut(&path) {
            Some(file) => {
                file.modified_ns = modified_ns;
                Ok(())
            }
            None => Err(missing(&path)),
        }
    }

    /// The tree, locked. A panic while it was held cannot leave it half
    /// changed (every change is one map operation after its checks), so a
    /// poisoned lock is taken as it is.
    fn tree(&self) -> MutexGuard<'_, Tree> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The next write's time: one more millisecond, in nanoseconds.
    fn next_tick(&self) -> i64 {
        (self.tick.fetch_add(1, Ordering::Relaxed) + 1) * 1_000_000
    }

    /// [`Vfs::write_file`] on a tree already locked, so
    /// [`Vfs::write_if`] can check and write under one lock.
    fn write_locked(&self, inner: &mut Tree, path: PathBuf, bytes: &[u8]) -> Result<(), VfsError> {
        if inner.is_dir(&path) {
            return Err(is_a_directory(&path));
        }
        match path.parent() {
            Some(parent) if inner.is_dir(parent) => {}
            _ => return Err(missing(&path)),
        }
        // Rewriting a file keeps its mode, as an `fs::write` over an existing
        // file does.
        let old = inner.files.get(&path);
        let executable = old.is_some_and(|f| f.executable);
        let old_ms = old.and_then(|f| f.modified_ns).map(ns_to_ms);
        let mut tick = self.next_tick();
        if old_ms == Some(ns_to_ms(tick)) {
            // `set_modified_ns` put the file at this very time.
            tick = self.next_tick();
        }
        let modified_ns = Some(tick);
        inner.files.insert(
            path,
            MemFile {
                bytes: bytes.to_vec(),
                executable,
                modified_ns,
            },
        );
        Ok(())
    }

    fn rename_locked(inner: &mut Tree, from: &Path, to: &Path) -> Result<(), VfsError> {
        let from = normalize(from);
        let to = normalize(to);
        if always_there(&from) {
            return Err(stays(&from));
        }

        let moving_file = inner.files.contains_key(&from);
        if !moving_file && !inner.is_dir(&from) {
            return Err(missing(&from));
        }
        if inner.files.contains_key(&to) {
            return Err(in_the_way(&to, "a file"));
        }
        if inner.is_dir(&to) {
            return Err(in_the_way(&to, "a directory"));
        }
        match to.parent() {
            Some(parent) if inner.is_dir(parent) => {}
            _ => return Err(missing(&to)),
        }

        if moving_file {
            let file = inner.files.remove(&from).expect("presence checked above");
            // Moved whole, mode and all — a rename never touches content.
            inner.files.insert(to, file);
            return Ok(());
        }

        // A directory into its own subtree has nowhere coherent to land; the
        // real filesystems refuse it (EINVAL) and so does this one.
        if to.starts_with(&from) {
            return Err(into_itself(&from));
        }
        let relocate = |path: &Path| to.join(path.strip_prefix(&from).expect("prefix-filtered"));
        let dirs: Vec<PathBuf> = inner
            .dirs
            .iter()
            .filter(|d| d.starts_with(&from))
            .cloned()
            .collect();
        for dir in dirs {
            inner.dirs.remove(&dir);
            inner.dirs.insert(relocate(&dir));
        }
        let files: Vec<PathBuf> = inner
            .files
            .keys()
            .filter(|f| f.starts_with(&from))
            .cloned()
            .collect();
        for file in files {
            let value = inner.files.remove(&file).expect("listed above");
            inner.files.insert(relocate(&file), value);
        }
        Ok(())
    }

    fn remove_locked(inner: &mut Tree, path: &Path) -> Result<(), VfsError> {
        let path = normalize(path);
        if always_there(&path) {
            return Err(stays(&path));
        }
        if inner.files.remove(&path).is_some() {
            return Ok(());
        }
        if !inner.is_dir(&path) {
            return Err(missing(&path));
        }
        inner.dirs.retain(|d| !d.starts_with(&path));
        inner.files.retain(|f, _| !f.starts_with(&path));
        Ok(())
    }
}

impl Vfs for MemVfs {
    /// No way to create a link in this tree, so nothing can hide from the
    /// lexical default.
    fn sees_links(&self) -> bool {
        true
    }

    fn metadata(&self, path: &Path) -> Result<Metadata, VfsError> {
        let path = normalize(path);
        let inner = self.tree();
        match inner.files.get(&path) {
            Some(file) => Ok(Metadata::file_ns(file.bytes.len() as u64, file.modified_ns)),
            None if inner.is_dir(&path) => Ok(Metadata::dir_ns(None)),
            None => Err(missing(&path)),
        }
    }

    fn read_file(&self, path: &Path) -> Result<Vec<u8>, VfsError> {
        self.tree().read(path)
    }

    fn read_dir(&self, path: &Path) -> Result<Vec<DirEntry>, VfsError> {
        let dir = normalize(path);
        let inner = self.tree();
        if inner.files.contains_key(&dir) {
            return Err(not_a_directory(&dir));
        }
        if !inner.is_dir(&dir) {
            return Err(missing(&dir));
        }
        let children = |name: &PathBuf| name.parent() == Some(dir.as_path());
        let mut out: Vec<DirEntry> = inner
            .dirs
            .iter()
            .filter(|d| children(d))
            .map(|d| DirEntry {
                name: leaf(d),
                is_dir: true,
            })
            .collect();
        out.extend(
            inner
                .files
                .keys()
                .filter(|f| children(f))
                .map(|f| DirEntry {
                    name: leaf(f),
                    is_dir: false,
                }),
        );
        Ok(out)
    }

    fn write_file(&self, path: &Path, bytes: &[u8]) -> Result<(), VfsError> {
        self.write_locked(&mut self.tree(), normalize(path), bytes)
    }

    /// The check and the write under one lock.
    fn write_if(
        &self,
        path: &Path,
        bytes: &[u8],
        expect: Expect<'_>,
    ) -> Result<WriteOutcome, VfsError> {
        let path = normalize(path);
        let mut inner = self.tree();
        if inner.is_dir(&path) {
            return Err(is_a_directory(&path));
        }
        let current = inner.files.get(&path).map(|f| f.bytes.as_slice());
        match check(current, bytes, expect) {
            Step::Done(outcome) => Ok(outcome),
            Step::Write => {
                self.write_locked(&mut inner, path, bytes)?;
                Ok(WriteOutcome::Written { etag: etag(bytes) })
            }
        }
    }

    fn write_if_guarantee(&self) -> WriteIfGuarantee {
        WriteIfGuarantee::Atomic
    }

    fn create_dir_all(&self, path: &Path) -> Result<(), VfsError> {
        let path = normalize(path);
        let mut inner = self.tree();
        let mut ancestors: Vec<&Path> = path.ancestors().collect();
        ancestors.reverse();
        for ancestor in ancestors {
            if always_there(ancestor) {
                continue;
            }
            if inner.files.contains_key(ancestor) {
                return Err(in_the_way(ancestor, "a file"));
            }
            inner.dirs.insert(ancestor.to_path_buf());
        }
        Ok(())
    }

    fn exists(&self, path: &Path) -> bool {
        let path = normalize(path);
        let inner = self.tree();
        inner.is_dir(&path) || inner.files.contains_key(&path)
    }

    fn is_executable(&self, path: &Path) -> bool {
        let path = normalize(path);
        self.tree().files.get(&path).is_some_and(|f| f.executable)
    }

    fn set_executable(&self, path: &Path, yes: bool) -> Result<(), VfsError> {
        let path = normalize(path);
        let mut inner = self.tree();
        match inner.files.get_mut(&path) {
            Some(file) => {
                file.executable = yes;
                Ok(())
            }
            None => Err(missing(&path)),
        }
    }

    fn rename(&self, from: &Path, to: &Path) -> Result<(), VfsError> {
        Self::rename_locked(&mut self.tree(), from, to)
    }

    fn remove(&self, path: &Path) -> Result<(), VfsError> {
        Self::remove_locked(&mut self.tree(), path)
    }

    /// The check and the removal under one lock.
    fn remove_if(&self, path: &Path, expected: &str) -> Result<CheckedOutcome, VfsError> {
        let mut inner = self.tree();
        let outcome = checked(inner.read(path), expected)?;
        if outcome == CheckedOutcome::Done {
            Self::remove_locked(&mut inner, path)?;
        }
        Ok(outcome)
    }

    /// The check and the rename under one lock.
    fn rename_if(
        &self,
        from: &Path,
        to: &Path,
        expected: &str,
    ) -> Result<CheckedOutcome, VfsError> {
        let mut inner = self.tree();
        let outcome = checked(inner.read(from), expected)?;
        if outcome == CheckedOutcome::Done {
            Self::rename_locked(&mut inner, from, to)?;
        }
        Ok(outcome)
    }
}

/// A write-capturing overlay over another filesystem — the mechanism behind
/// a dry run.
///
/// Reads fall through to the filesystem underneath unless this overlay has
/// already written the path; writes land in memory and never reach it. So a
/// publish run against one classifies every file exactly as it would against
/// the real tree, and leaves the real tree byte-identical.
///
/// It captures rather than discards because a wrapper whose writes were no-ops
/// breaks as soon as one run writes a path and then looks at it again: the
/// second look would see the stale bytes underneath and classify them wrong.
///
/// # What it is faithful about, and what it is not
///
/// Faithful: the merged view of what exists, the bytes at a path, the execute
/// bit, a rewrite preserving the previous bit, a write into a directory that
/// was never created failing, and `create_dir_all` refusing to put a directory
/// where a file is — the same rules [`MemVfs`] holds itself to.
///
/// Not faithful, and it cannot be: a write into memory does not fail for
/// permissions, a read-only mount, or a full disk. A preview can report
/// `written` where a real run fails with `io`.
///
/// Nor does it see through links to its own changes. The overlay knows a path
/// by its [`normalize`]d text, so a write to `link/a.md` is not seen at
/// `real/a.md`, and `link/../a.md` is read as `a.md`. A relative link that
/// was renamed is still followed from its old place.
///
/// # The captured bytes
///
/// [`PreviewVfs::into_writes`] hands back exactly what would have landed, per
/// path. A caller that only wants the plan leaves it alone.
pub struct PreviewVfs<'a> {
    under: &'a dyn Vfs,
    overlay: RefCell<Overlay>,
}

/// The overlay alone: [`Vfs`] is not `Debug`, and what a reader wants from a
/// preview is what it captured.
impl std::fmt::Debug for PreviewVfs<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PreviewVfs")
            .field("captured", &self.overlay)
            .finish_non_exhaustive()
    }
}

/// One file a preview captured: the bytes that would have landed, and the
/// execute bit they would have landed with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreviewWrite {
    /// The bytes that would have been written.
    pub bytes: Vec<u8>,
    /// The execute bit the file would have had.
    pub executable: bool,
}

/// One mutation a preview captured instead of performing — the rename/remove
/// half of the plan, beside the bytes [`PreviewVfs::into_writes`] holds.
///
/// Captured as an *operation* rather than expanded into per-file writes and
/// deletions, because that is what the real run performs: a swap that renames
/// a directory moves one inode, and a report that listed its every file as
/// written would describe a much more dangerous run than the one planned.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlannedOp {
    /// `rename(from, to)` would have moved this file or tree.
    Rename {
        /// The path moved from.
        from: PathBuf,
        /// The path moved to.
        to: PathBuf,
    },
    /// `remove(path)` would have taken this file or tree away.
    Remove {
        /// The path removed.
        path: PathBuf,
    },
}

#[derive(Debug, Default)]
struct Overlay {
    /// Directories the run created. One that was already there is not here:
    /// it is still the one underneath, with its time, and may be a link.
    dirs: BTreeSet<PathBuf>,
    files: BTreeMap<PathBuf, PreviewWrite>,
    /// Bytes the run wrote and then renamed, at their post-rename paths. A
    /// separate map from `files` so [`PreviewVfs::into_writes`] stays what its
    /// name says: `ops` already carries the rename, and reporting the file as
    /// a write at its new path would count it twice.
    moved: BTreeMap<PathBuf, PreviewWrite>,
    /// Where a rename moved something that is underneath: the new path, and
    /// the path underneath that still answers for it and for all below it.
    relocated: BTreeMap<PathBuf, PathBuf>,
    /// Execute-bit changes to files this overlay did *not* write. The
    /// chmod-only path is a real publish outcome, and a later read has to see
    /// it without the file underneath being touched.
    modes: BTreeMap<PathBuf, bool>,
    /// Roots a remove — or the outbound half of a rename — took away.
    /// Tombstones over the tree underneath: a path at or below one is gone
    /// from the merged view unless an overlay map re-created it afterwards,
    /// which is why every consultation checks the maps before this set. A
    /// relocation at the same path or nearer outranks it.
    removed: BTreeSet<PathBuf>,
    /// Every rename and remove, in call order — the half of the plan that is
    /// operations rather than bytes.
    ops: Vec<PlannedOp>,
}

impl Overlay {
    /// The path underneath that answers for `path` where `files`, `moved` and
    /// `dirs` do not, or `None` when the run took it away. The overlay maps
    /// outrank this, and callers consult them first.
    fn source(&self, path: &Path) -> Option<PathBuf> {
        for ancestor in path.ancestors() {
            if let Some(source) = self.relocated.get(ancestor) {
                return Some(rebase(path, ancestor, source));
            }
            if self.removed.contains(ancestor) {
                return None;
            }
        }
        // `normalize` folds `.` to the empty path, which no filesystem opens.
        Some(if path.as_os_str().is_empty() {
            PathBuf::from(".")
        } else {
            path.to_path_buf()
        })
    }

    /// What the run itself wrote at `path`, renamed since or not.
    fn written(&self, path: &Path) -> Option<&PreviewWrite> {
        self.files.get(path).or_else(|| self.moved.get(path))
    }

    /// Takes `root` out of the merged view: every overlay entry at or under
    /// it, so a stale capture cannot shadow the tombstone that replaces it.
    fn vacate(&mut self, root: &Path) {
        self.files.retain(|p, _| !p.starts_with(root));
        self.moved.retain(|p, _| !p.starts_with(root));
        self.relocated.retain(|p, _| !p.starts_with(root));
        self.modes.retain(|p, _| !p.starts_with(root));
        self.dirs.retain(|p| !p.starts_with(root));
        self.removed.retain(|p| !p.starts_with(root));
        self.removed.insert(root.to_path_buf());
    }

    /// Moves the overlay's entries at and under `from` to `to`, and leaves
    /// `from` vacated. `source` is the path underneath that answered for
    /// `from`, when there is one.
    fn relocate(&mut self, from: &Path, to: &Path, source: Option<PathBuf>) {
        // Nothing was at `to`, so a tombstone below it is about a tree that is
        // no longer in the merged view. One at `to` itself still counts.
        self.removed.retain(|p| p == to || !p.starts_with(to));
        for (path, write) in under(&self.moved, from) {
            self.moved.insert(rebase(&path, from, to), write);
        }
        for (path, write) in under(&self.files, from) {
            self.moved.insert(rebase(&path, from, to), write);
        }
        for (path, yes) in under(&self.modes, from) {
            self.modes.insert(rebase(&path, from, to), yes);
        }
        for (path, source) in under(&self.relocated, from) {
            self.relocated.insert(rebase(&path, from, to), source);
        }
        let below = |set: &BTreeSet<PathBuf>| -> Vec<PathBuf> {
            set.iter()
                .filter(|p| p.starts_with(from))
                .cloned()
                .collect()
        };
        for path in below(&self.dirs) {
            self.dirs.insert(rebase(&path, from, to));
        }
        for path in below(&self.removed) {
            self.removed.insert(rebase(&path, from, to));
        }
        self.vacate(from);
        if let Some(source) = source {
            self.relocated.insert(to.to_path_buf(), source);
        }
    }
}

/// The entries of `map` at or under `root`.
fn under<T: Clone>(map: &BTreeMap<PathBuf, T>, root: &Path) -> Vec<(PathBuf, T)> {
    map.iter()
        .filter(|(p, _)| p.starts_with(root))
        .map(|(p, value)| (p.clone(), value.clone()))
        .collect()
}

/// `path`, which is at or under `from`, with `from` replaced by `to`.
fn rebase(path: &Path, from: &Path, to: &Path) -> PathBuf {
    match path.strip_prefix(from) {
        // Joining an empty rest would leave a trailing separator.
        Ok(rest) if !rest.as_os_str().is_empty() => to.join(rest),
        _ => to.to_path_buf(),
    }
}

impl<'a> PreviewVfs<'a> {
    /// Wraps `under`. Nothing is copied — the overlay starts empty and fills
    /// as the run writes.
    pub fn over(under: &'a dyn Vfs) -> Self {
        Self {
            under,
            overlay: RefCell::new(Overlay::default()),
        }
    }

    /// Every file the run would have written, in path order.
    ///
    /// Only genuine writes: a file the run left alone is absent, one it merely
    /// chmod'd is absent, and so is content a rename merely relocated — the
    /// renames and removals are [`PreviewVfs::operations`]' to report. A
    /// write the run itself later renamed or removed is absent too, at both
    /// paths; [`Vfs::read_file`] on the preview still gives the renamed bytes.
    pub fn into_writes(self) -> BTreeMap<PathBuf, PreviewWrite> {
        self.overlay.into_inner().files
    }

    /// Every rename and remove the run asked for, in call order — the plan a
    /// dry run reports.
    ///
    /// By reference rather than consuming, unlike [`PreviewVfs::into_writes`]:
    /// a caller assembling a report wants both halves of the plan, and a
    /// second consuming accessor could only hand over one of them.
    pub fn operations(&self) -> Vec<PlannedOp> {
        self.overlay.borrow().ops.clone()
    }

    /// Is this a directory in the merged view, or a link to one? What a write
    /// has to ask about its parent.
    fn is_dir(&self, path: &Path) -> bool {
        let source = {
            let overlay = self.overlay.borrow();
            if overlay.dirs.contains(path) {
                return true;
            }
            if overlay.written(path).is_some() {
                return false;
            }
            overlay.source(path)
        };
        let Some(source) = source else {
            return false;
        };
        match self.under.metadata(&source) {
            Ok(meta) if !meta.is_symlink => meta.is_dir,
            // Through the link. A host that cannot resolve one may still list
            // what it points at.
            _ => {
                self.under
                    .canonicalize(&source)
                    .and_then(|target| self.under.metadata(&target))
                    .is_ok_and(|meta| meta.is_dir)
                    || self.under.read_dir(&source).is_ok()
            }
        }
    }

    /// Is anything at `path` in the merged view, a dangling link included?
    /// What a rename and a removal ask, where [`Vfs::exists`] follows links.
    fn is_occupied(&self, path: &Path) -> bool {
        self.metadata(path).is_ok() || self.exists(path)
    }

    /// Is `path` itself a directory in the merged view, and not a link to one?
    fn is_real_dir(&self, path: &Path) -> bool {
        self.is_dir(path) && !self.metadata(path).is_ok_and(|meta| meta.is_symlink)
    }
}

/// An error from a relocated path, named by the path that was asked for.
fn named(path: &Path, e: VfsError) -> VfsError {
    VfsError::io(path, e.into_io_error())
}

impl Vfs for PreviewVfs<'_> {
    /// What the run wrote or created reports its captured size and no time:
    /// it was never written anywhere that keeps one. What it only renamed
    /// reports what the tree underneath does, as a rename keeps the time.
    fn metadata(&self, path: &Path) -> Result<Metadata, VfsError> {
        let path = normalize(path);
        let overlay = self.overlay.borrow();
        if let Some(file) = overlay.written(&path) {
            return Ok(Metadata::file_ns(file.bytes.len() as u64, None));
        }
        if overlay.dirs.contains(&path) {
            return Ok(Metadata::dir_ns(None));
        }
        let source = overlay.source(&path).ok_or_else(|| missing(&path))?;
        self.under.metadata(&source).map_err(|e| named(&path, e))
    }

    fn read_file(&self, path: &Path) -> Result<Vec<u8>, VfsError> {
        let path = normalize(path);
        let overlay = self.overlay.borrow();
        if let Some(file) = overlay.written(&path) {
            return Ok(file.bytes.clone());
        }
        if overlay.dirs.contains(&path) {
            return Err(is_a_directory(&path));
        }
        let source = overlay.source(&path).ok_or_else(|| missing(&path))?;
        self.under.read_file(&source).map_err(|e| named(&path, e))
    }

    fn read_dir(&self, path: &Path) -> Result<Vec<DirEntry>, VfsError> {
        let dir = normalize(path);
        let overlay = self.overlay.borrow();
        if overlay.written(&dir).is_some() {
            return Err(not_a_directory(&dir));
        }
        // A name written here shadows the same name underneath, which is what
        // makes the merged listing agree with the merged reads.
        let mut names: BTreeMap<String, bool> = BTreeMap::new();
        // A directory the run created holds only what the overlay holds.
        if !overlay.dirs.contains(&dir) {
            let source = overlay.source(&dir).ok_or_else(|| missing(&dir))?;
            for entry in self.under.read_dir(&source).map_err(|e| named(&dir, e))? {
                // A tombstoned child is out of the merged view; one the run
                // re-created comes back in the overlay passes.
                if overlay.source(&dir.join(&entry.name)).is_some() {
                    names.insert(entry.name, entry.is_dir);
                }
            }
        }
        let child_of = |p: &&PathBuf| p.parent() == Some(dir.as_path());
        for (moved, source) in overlay.relocated.iter().filter(|(p, _)| child_of(p)) {
            let is_dir = self.under.metadata(source).is_ok_and(|meta| meta.is_dir);
            names.insert(leaf(moved), is_dir);
        }
        for created in overlay.dirs.iter().filter(child_of) {
            names.insert(leaf(created), true);
        }
        for written in overlay
            .files
            .keys()
            .chain(overlay.moved.keys())
            .filter(child_of)
        {
            names.insert(leaf(written), false);
        }
        Ok(names
            .into_iter()
            .map(|(name, is_dir)| DirEntry { name, is_dir })
            .collect())
    }

    fn write_file(&self, path: &Path, bytes: &[u8]) -> Result<(), VfsError> {
        let path = normalize(path);
        // A link to a directory is replaced, as `NativeVfs` replaces it.
        if self.is_real_dir(&path) {
            return Err(is_a_directory(&path));
        }
        match path.parent() {
            Some(parent) if self.is_dir(parent) => {}
            _ => return Err(missing(&path)),
        }
        // A rewrite preserves the mode, as `fs::write` over an existing file
        // does — including when the file it is rewriting is underneath. The
        // bits of a directory behind a link are not a file's.
        let executable = !self.is_dir(&path) && self.is_executable(&path);
        let replaces_link = self.is_symlink(&path);
        let mut overlay = self.overlay.borrow_mut();
        if replaces_link {
            // What was reached through the link is not below the new file.
            overlay.vacate(&path);
        }
        overlay.files.insert(
            path,
            PreviewWrite {
                bytes: bytes.to_vec(),
                executable,
            },
        );
        Ok(())
    }

    /// Checked against the merged view, then captured like
    /// [`PreviewVfs::write_file`], so a dry run reports the conflict or the
    /// unchanged file a real run would.
    fn write_if(
        &self,
        path: &Path,
        bytes: &[u8],
        expect: Expect<'_>,
    ) -> Result<WriteOutcome, VfsError> {
        write_if_by_check(self, path, bytes, expect)
    }

    /// A check, then a capture: never more than [`WriteIfGuarantee::CheckThenWrite`],
    /// whatever is underneath. A dry run that needs the real run's guarantee
    /// asks the backend it wraps.
    fn write_if_guarantee(&self) -> WriteIfGuarantee {
        WriteIfGuarantee::CheckThenWrite
    }

    fn create_dir_all(&self, path: &Path) -> Result<(), VfsError> {
        let path = normalize(path);
        let mut ancestors: Vec<&Path> = path.ancestors().collect();
        ancestors.reverse();
        for ancestor in ancestors {
            // One that is there stays what it is, a link to a directory too.
            if always_there(ancestor) || self.is_dir(ancestor) {
                continue;
            }
            if self.is_occupied(ancestor) {
                return Err(in_the_way(ancestor, "a file"));
            }
            self.overlay
                .borrow_mut()
                .dirs
                .insert(ancestor.to_path_buf());
        }
        Ok(())
    }

    fn exists(&self, path: &Path) -> bool {
        let path = normalize(path);
        let overlay = self.overlay.borrow();
        overlay.written(&path).is_some()
            || overlay.dirs.contains(&path)
            || overlay
                .source(&path)
                .is_some_and(|source| self.under.exists(&source))
    }

    fn is_executable(&self, path: &Path) -> bool {
        let path = normalize(path);
        let overlay = self.overlay.borrow();
        if let Some(file) = overlay.written(&path) {
            return file.executable;
        }
        // Gone is not executable — asking underneath would answer for a file
        // the merged view no longer has.
        overlay.source(&path).is_some_and(|source| {
            overlay
                .modes
                .get(&path)
                .copied()
                .unwrap_or_else(|| self.under.is_executable(&source))
        })
    }

    fn set_executable(&self, path: &Path, yes: bool) -> Result<(), VfsError> {
        let path = normalize(path);
        // Asked before the mutable borrow, because the filesystem underneath
        // must not be consulted while this overlay is held open to change.
        let exists_underneath = self
            .overlay
            .borrow()
            .source(&path)
            .is_some_and(|source| self.under.exists(&source));
        let mut overlay = self.overlay.borrow_mut();
        if let Some(file) = overlay.files.get_mut(&path) {
            file.executable = yes;
            return Ok(());
        }
        if let Some(file) = overlay.moved.get_mut(&path) {
            file.executable = yes;
            return Ok(());
        }
        // Nothing to chmod: never created here, and gone or absent underneath
        // — the same refusal `MemVfs` and `NativeVfs` give.
        if !exists_underneath {
            return Err(missing(&path));
        }
        overlay.modes.insert(path, yes);
        Ok(())
    }

    /// Captured, not performed: the merged view moves, the plan records it,
    /// and the tree underneath never learns. The preconditions are the same
    /// ones the real implementations enforce, asked of the merged view, so a
    /// dry run refuses exactly where a real run would. A link moves as the
    /// link it is.
    fn rename(&self, from: &Path, to: &Path) -> Result<(), VfsError> {
        let from = normalize(from);
        let to = normalize(to);
        if always_there(&from) {
            return Err(stays(&from));
        }
        if !self.is_occupied(&from) {
            return Err(missing(&from));
        }
        if self.is_occupied(&to) {
            let what = if self.is_real_dir(&to) {
                "a directory"
            } else {
                "a file"
            };
            return Err(in_the_way(&to, what));
        }
        match to.parent() {
            Some(parent) if self.is_dir(parent) => {}
            _ => return Err(missing(&to)),
        }
        if to.starts_with(&from) && self.is_real_dir(&from) {
            return Err(into_itself(&from));
        }

        let mut overlay = self.overlay.borrow_mut();
        // What the run wrote or created moves with the overlay's own entries;
        // anything else is still underneath, and is not read to be moved.
        let source = if overlay.written(&from).is_some() || overlay.dirs.contains(&from) {
            None
        } else {
            overlay.source(&from)
        };
        overlay.relocate(&from, &to, source);
        overlay.ops.push(PlannedOp::Rename { from, to });
        Ok(())
    }

    /// Captured, not performed — a tombstone over the merged view and a line
    /// in the plan.
    fn remove(&self, path: &Path) -> Result<(), VfsError> {
        let path = normalize(path);
        if always_there(&path) {
            return Err(stays(&path));
        }
        if !self.is_occupied(&path) {
            return Err(missing(&path));
        }
        let mut overlay = self.overlay.borrow_mut();
        overlay.vacate(&path);
        overlay.ops.push(PlannedOp::Remove { path });
        Ok(())
    }

    /// Answered like [`PreviewVfs::canonicalize`] — from the tree underneath,
    /// with the path as written — except where the overlay has spoken: what a
    /// preview writes is bytes, never a link, what it renamed is what it was
    /// at its old path, and what it tombstoned has nothing left to be one. The
    /// overlay is keyed by normalised spelling.
    fn is_symlink(&self, path: &Path) -> bool {
        let key = normalize(path);
        let overlay = self.overlay.borrow();
        if overlay.written(&key).is_some() || overlay.dirs.contains(&key) {
            return false;
        }
        match overlay.source(&key) {
            None => false,
            Some(source) if source == key => self.under.is_symlink(path),
            Some(source) => self.under.is_symlink(&source),
        }
    }

    /// Asked of the tree underneath, always.
    ///
    /// The overlay holds bytes, not links, and nothing it invents is on disk to
    /// resolve — so a directory this preview created or renamed answers "not
    /// there", and the caller walks up to an ancestor that is. That is what
    /// makes a dry run's containment check the same check a real run performs:
    /// both are asking the one filesystem that has links in it.
    fn canonicalize(&self, path: &Path) -> Result<PathBuf, VfsError> {
        self.under.canonicalize(path)
    }

    /// The links are underneath, so whether they can be seen is decided there.
    fn sees_links(&self) -> bool {
        self.under.sees_links()
    }

    /// Answered like [`PreviewVfs::is_symlink`]. A link the run renamed is
    /// read at its old path, because its text did not change, and one it
    /// removed or wrote over is there no more.
    fn read_link(&self, path: &Path) -> Result<PathBuf, VfsError> {
        let key = normalize(path);
        let overlay = self.overlay.borrow();
        if overlay.written(&key).is_some() || overlay.dirs.contains(&key) {
            return Err(VfsError::new(
                path,
                io::ErrorKind::InvalidInput,
                "not a link",
            ));
        }
        match overlay.source(&key) {
            None => Err(missing(path)),
            Some(source) if source == key => self.under.read_link(path),
            Some(source) => self.under.read_link(&source).map_err(|e| named(path, e)),
        }
    }
}

/// Resolves `.` and `..` lexically so two spellings of one path are one key.
///
/// Purely lexical: it folds the segments and asks the filesystem nothing, which
/// is also why it is the default [`Vfs::canonicalize`] rather than an answer a
/// host can rely on to see through a link. Public so a host that overrides
/// `canonicalize` only some of the time can fall back to the same answer.
///
/// A `..` that nothing in front of it can take stays (`../a` is `../a`), and
/// one at the root is the root. The current directory is the empty path, which
/// joins and compares as nothing.
pub fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => match out.components().next_back() {
                Some(Component::Normal(_)) => {
                    out.pop();
                }
                _ if out.has_root() => {}
                _ => out.push(".."),
            },
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// A system time as nanoseconds since the epoch, negative before it. `None`
/// outside what an `i64` holds (before 1677 or after 2262).
#[cfg(feature = "native")]
fn system_time_ns(t: std::time::SystemTime) -> Option<i64> {
    use std::time::UNIX_EPOCH;
    match t.duration_since(UNIX_EPOCH) {
        Ok(d) => i64::try_from(d.as_nanos()).ok(),
        Err(e) => i64::try_from(e.duration().as_nanos()).ok().map(|ns| -ns),
    }
}

/// Whether a normalised path names a directory no filesystem is without: the
/// root, the current directory (the empty path) or one above it (`..`).
fn always_there(path: &Path) -> bool {
    !path.components().any(|c| matches!(c, Component::Normal(_)))
}

fn leaf(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn missing(path: &Path) -> VfsError {
    VfsError::io(
        path,
        io::Error::new(io::ErrorKind::NotFound, "no such file or directory"),
    )
}

/// The refusal of a rename onto a taken name on a disk.
#[cfg(feature = "native")]
fn occupied(to: &Path) -> VfsError {
    let is_dir = std::fs::symlink_metadata(to).is_ok_and(|m| m.is_dir());
    in_the_way(to, if is_dir { "a directory" } else { "a file" })
}

/// The check of [`Vfs::remove_if`] and [`Vfs::rename_if`] on what was read at
/// the path: `Done` is go ahead.
fn checked(read: Result<Vec<u8>, VfsError>, expected: &str) -> Result<CheckedOutcome, VfsError> {
    let current = match read {
        Ok(bytes) => Some(etag(&bytes)),
        Err(e) if e.is_not_found() => None,
        Err(e) => return Err(e),
    };
    Ok(if current.as_deref() == Some(expected) {
        CheckedOutcome::Done
    } else {
        CheckedOutcome::Conflict { current }
    })
}

fn in_the_way(path: &Path, what: &str) -> VfsError {
    VfsError::io(
        path,
        io::Error::new(
            io::ErrorKind::AlreadyExists,
            format!("{what} is already there"),
        ),
    )
}

fn stays(path: &Path) -> VfsError {
    VfsError::new(
        path,
        io::ErrorKind::InvalidInput,
        "cannot move or remove the root, the current directory or one above it",
    )
}

fn is_a_directory(path: &Path) -> VfsError {
    VfsError::new(path, io::ErrorKind::IsADirectory, "is a directory")
}

fn not_a_directory(path: &Path) -> VfsError {
    VfsError::new(path, io::ErrorKind::NotADirectory, "not a directory")
}

fn into_itself(path: &Path) -> VfsError {
    VfsError::io(
        path,
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "cannot move a directory into its own subtree",
        ),
    )
}

/// The time conversions are pure, so they are tested in every build,
/// including the `--no-default-features` one a JS host uses.
#[cfg(test)]
mod time_tests {
    use super::*;

    #[test]
    fn nanoseconds_become_milliseconds_with_nodes_arithmetic() {
        // A time whose nanoseconds do not divide evenly: `as_secs_f64() *
        // 1000.0`, the obvious form, rounds elsewhere in the last bit.
        let ns = 1_784_508_521_000_015_838;
        let obvious = std::time::Duration::from_nanos(ns as u64).as_secs_f64() * 1000.0;
        assert_eq!(ns_to_ms_f64(ns), 1_784_508_521_000.015_9);
        assert_eq!(obvious, 1_784_508_521_000.015_6);
        assert_eq!(ns_to_ms(ns), 1_784_508_521_000);
        // Before the epoch the whole part rounds toward the past and the
        // fraction stays positive, as in a `timespec`.
        assert_eq!(ns_to_ms(-1), -1);
        assert_eq!(ns_to_ms_f64(-1_500_000), -1.5);
    }

    #[test]
    fn a_js_mtime_becomes_nanoseconds_and_keeps_its_fraction() {
        assert_eq!(ms_f64_to_ns(1.5), Some(1_500_000));
        assert_eq!(ms_f64_to_ns(42.500_001), Some(42_500_001));
        assert_eq!(ms_f64_to_ns(0.000_001), Some(1));
        // Below a nanosecond, the fraction rounds to the nearest one, also
        // up into the next millisecond.
        assert_eq!(ms_f64_to_ns(0.000_000_4), Some(0));
        assert_eq!(ms_f64_to_ns(0.000_000_6), Some(1));
        assert_eq!(ms_f64_to_ns(0.999_999_9), Some(1_000_000));
        // An exact half (7812.5 ns) goes to the later nanosecond, on both
        // sides of the epoch.
        assert_eq!(ms_f64_to_ns(0.007_812_5), Some(7_813));
        assert_eq!(ms_f64_to_ns(-0.007_812_5), Some(-7_812));
        // Before the epoch the fraction still counts up from the whole
        // millisecond below, as in `ns_to_ms_f64`.
        assert_eq!(ms_f64_to_ns(-1.25), Some(-1_250_000));
        assert_eq!(ms_f64_to_ns(-0.0), Some(0));
        assert_eq!(ms_f64_to_ns(-1e-300), Some(0));
        // Subnormals.
        assert_eq!(ms_f64_to_ns(5e-324), Some(0));
        assert_eq!(ms_f64_to_ns(-5e-324), Some(0));

        // A present-day `mtimeMs`. `ms * 1e6` lands on a nanosecond whose
        // `mtimeMs` is a different `f64`, so a cache would see a change.
        let ms = ns_to_ms_f64(1_793_352_519_934_700_969);
        let obvious = (ms * 1_000_000.0).round() as i64;
        assert_ne!(ns_to_ms_f64(obvious), ms);
        let ns = ms_f64_to_ns(ms).unwrap();
        assert_eq!(ns_to_ms_f64(ns), ms);
        assert_eq!(ns_to_ms(ns), 1_793_352_519_934);
    }

    #[test]
    fn ns_to_ms_f64_and_back_gives_the_same_mtime_ms() {
        let check = |ns: i64| {
            let ms = ns_to_ms_f64(ns);
            let back = ms_f64_to_ns(ms).unwrap_or_else(|| panic!("{ns} is in range"));
            assert_eq!(ns_to_ms_f64(back).to_bits(), ms.to_bits(), "{ns}");
            back
        };
        for ns in [i64::MIN, i64::MIN + 1, -1, 0, 1, i64::MAX - 1, i64::MAX] {
            check(ns);
        }
        // A fixed xorshift sequence: the whole range, around now, and the
        // weeks either side of 1970, where an `f64` of milliseconds still
        // holds every nanosecond and the time itself comes back.
        let mut x: u64 = 0x9e37_79b9_7f4a_7c15;
        for _ in 0..10_000 {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            check(x as i64);
            check(1_700_000_000_000_000_000 + (x % 200_000_000_000_000_000) as i64);
            let early = (x as i64) % 4_000_000_000_000_000;
            assert_eq!(check(early), early);
        }
    }

    #[test]
    fn a_js_mtime_that_is_no_i64_of_nanoseconds_is_none() {
        assert_eq!(ms_f64_to_ns(f64::NAN), None);
        assert_eq!(ms_f64_to_ns(f64::INFINITY), None);
        assert_eq!(ms_f64_to_ns(f64::NEG_INFINITY), None);
        assert_eq!(ms_f64_to_ns(1e300), None);
        assert_eq!(ms_f64_to_ns(-1e300), None);
        // The next `f64` past either end of the `i64` range.
        let max = ns_to_ms_f64(i64::MAX);
        let min = ns_to_ms_f64(i64::MIN);
        assert!(ms_f64_to_ns(max).is_some() && ms_f64_to_ns(min).is_some());
        assert_eq!(ms_f64_to_ns(f64::from_bits(max.to_bits() + 1)), None);
        assert_eq!(ms_f64_to_ns(f64::from_bits(min.to_bits() + 1)), None);
    }
}

#[cfg(all(test, feature = "native"))]
mod tests {
    use super::*;

    /// The names in a directory, sorted.
    fn names(vfs: &dyn Vfs, dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = vfs
            .read_dir(dir)
            .unwrap()
            .into_iter()
            .map(|e| e.name)
            .collect();
        names.sort();
        names
    }

    /// The behaviour both implementations owe callers, run against each so the
    /// in-memory one cannot drift into being more forgiving than the real one.
    /// Taking `&dyn Vfs` also pins object safety, which the wasm bridge needs.
    fn round_trip(vfs: &dyn Vfs, base: &Path) {
        let notes = base.join("notes");
        let a = notes.join("a.md");

        assert!(!vfs.exists(&a));
        assert!(vfs.read_file(&a).is_err());
        assert!(vfs.read_dir(&notes).is_err());
        // No parent directory yet.
        assert!(vfs.write_file(&a, b"alpha").is_err());

        vfs.create_dir_all(&notes).unwrap();
        vfs.write_file(&a, b"alpha").unwrap();
        vfs.write_file(&notes.join("b.md"), b"beta").unwrap();
        vfs.create_dir_all(&notes.join("nested")).unwrap();

        assert_eq!(vfs.read_file(&a).unwrap(), b"alpha");
        assert!(vfs.exists(&a));
        assert!(vfs.exists(&notes));

        let mut listing = vfs.read_dir(&notes).unwrap();
        listing.sort_by(|x, y| x.name.cmp(&y.name));
        assert_eq!(
            listing,
            vec![
                DirEntry {
                    name: "a.md".into(),
                    is_dir: false
                },
                DirEntry {
                    name: "b.md".into(),
                    is_dir: false
                },
                DirEntry {
                    name: "nested".into(),
                    is_dir: true
                },
            ]
        );

        // Overwrite in place; only immediate children are listed.
        vfs.write_file(&a, b"revised").unwrap();
        assert_eq!(vfs.read_file(&a).unwrap(), b"revised");
        vfs.write_file(&notes.join("nested/deep.md"), b"deep")
            .unwrap();
        assert_eq!(vfs.read_dir(&notes).unwrap().len(), 3);

        // The two mutations, same contract everywhere: a move needs its
        // source present, its destination free, and the destination's parent
        // in place; a removal needs its target present.
        let renamed = notes.join("renamed.md");
        assert!(vfs.rename(&notes.join("missing.md"), &renamed).is_err());
        vfs.rename(&a, &renamed).unwrap();
        assert!(!vfs.exists(&a));
        assert_eq!(vfs.read_file(&renamed).unwrap(), b"revised");
        // An occupied destination refuses rather than replacing — the POSIX
        // silent replace is exactly what the narrowed contract rules out.
        assert!(vfs.rename(&renamed, &notes.join("b.md")).is_err());
        // No parent to land in.
        assert!(vfs.rename(&renamed, &base.join("absent/x.md")).is_err());

        // A directory moves with everything under it, and never into itself.
        let moved = base.join("moved");
        assert!(vfs.rename(&notes, &notes.join("nested/inner")).is_err());
        vfs.rename(&notes, &moved).unwrap();
        assert!(!vfs.exists(&notes));
        assert_eq!(
            vfs.read_file(&moved.join("nested/deep.md")).unwrap(),
            b"deep"
        );

        // Remove a file, then the whole tree; nothing is left of either, and
        // removing what is already gone is an error, not a shrug.
        vfs.remove(&moved.join("b.md")).unwrap();
        assert!(!vfs.exists(&moved.join("b.md")));
        vfs.remove(&moved).unwrap();
        assert!(!vfs.exists(&moved));
        assert!(!vfs.exists(&moved.join("nested/deep.md")));
        assert!(vfs.remove(&moved).is_err());
    }

    #[test]
    fn mem_vfs_round_trips() {
        round_trip(&MemVfs::new(), Path::new("/w"));
    }

    #[test]
    fn native_vfs_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        round_trip(&NativeVfs, &dir.path().join("w"));
    }

    #[test]
    fn mem_vfs_tracks_the_execute_bit_and_keeps_it_across_a_rewrite() {
        let vfs = MemVfs::new();
        vfs.create_dir_all(Path::new("/w")).unwrap();
        vfs.write_file(Path::new("/w/run.sh"), b"#!/bin/sh\n")
            .unwrap();

        assert!(!vfs.is_executable(Path::new("/w/run.sh")));
        vfs.set_executable(Path::new("/w/run.sh"), true).unwrap();
        assert!(vfs.is_executable(Path::new("/w/run.sh")));

        vfs.write_file(Path::new("/w/run.sh"), b"#!/bin/sh\necho\n")
            .unwrap();
        assert!(vfs.is_executable(Path::new("/w/run.sh")));

        vfs.set_executable(Path::new("/w/run.sh"), false).unwrap();
        assert!(!vfs.is_executable(Path::new("/w/run.sh")));
        // Nothing to chmod.
        assert!(vfs.set_executable(Path::new("/w/gone.sh"), true).is_err());
    }

    #[test]
    fn mem_vfs_normalizes_equivalent_spellings_to_one_key() {
        let vfs = MemVfs::new();
        vfs.create_dir_all(Path::new("/w/./notes")).unwrap();
        vfs.write_file(Path::new("/w/notes/a.md"), b"x").unwrap();
        assert!(vfs.exists(Path::new("/w/notes/../notes/a.md")));
    }

    #[cfg(unix)]
    #[test]
    fn native_vfs_toggles_the_execute_bit() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("run.sh");
        let vfs = NativeVfs;
        vfs.write_file(&script, b"#!/bin/sh\n").unwrap();

        assert!(!vfs.is_executable(&script));
        vfs.set_executable(&script, true).unwrap();
        assert!(vfs.is_executable(&script));
        vfs.set_executable(&script, false).unwrap();
        assert!(!vfs.is_executable(&script));
    }

    #[test]
    fn preview_vfs_round_trips_and_the_tree_underneath_never_learns_about_it() {
        // The same contract as the other two, so the overlay cannot drift into
        // being more forgiving than the filesystem it stands in front of — the
        // whole value of a preview is that it is not more forgiving.
        let under = MemVfs::new();
        round_trip(&PreviewVfs::over(&under), Path::new("/w"));
        assert!(!under.exists(Path::new("/w")));
    }

    #[test]
    fn preview_vfs_reads_through_shadows_what_it_wrote_and_keeps_the_bytes() {
        let under = MemVfs::new();
        under.create_dir_all(Path::new("/dest")).unwrap();
        under
            .write_file(Path::new("/dest/a.md"), b"original")
            .unwrap();

        let preview = PreviewVfs::over(&under);
        assert_eq!(
            preview.read_file(Path::new("/dest/a.md")).unwrap(),
            b"original"
        );

        preview
            .write_file(Path::new("/dest/a.md"), b"revised")
            .unwrap();
        preview.create_dir_all(Path::new("/dest/new")).unwrap();
        preview
            .write_file(Path::new("/dest/new/b.md"), b"fresh")
            .unwrap();

        // Reading back what it wrote is the difference between this and a
        // no-op writer: a run that looks at one path twice sees what a real
        // run would.
        assert_eq!(
            preview.read_file(Path::new("/dest/a.md")).unwrap(),
            b"revised"
        );
        assert!(preview.exists(Path::new("/dest/new/b.md")));
        let mut listing: Vec<String> = preview
            .read_dir(Path::new("/dest"))
            .unwrap()
            .into_iter()
            .map(|e| e.name)
            .collect();
        listing.sort();
        assert_eq!(listing, vec!["a.md", "new"]);

        // And nothing underneath moved.
        assert_eq!(
            under.read_file(Path::new("/dest/a.md")).unwrap(),
            b"original"
        );
        assert!(!under.exists(Path::new("/dest/new")));

        // The plan's bytes, for a caller that wants more than a status.
        let writes = preview.into_writes();
        assert_eq!(writes.len(), 2);
        assert_eq!(writes[Path::new("/dest/a.md")].bytes, b"revised");
        assert_eq!(writes[Path::new("/dest/new/b.md")].bytes, b"fresh");
    }

    #[test]
    fn preview_vfs_keeps_the_execute_bit_faithful_in_both_directions() {
        let under = MemVfs::new();
        under.create_dir_all(Path::new("/dest")).unwrap();
        under
            .write_file(Path::new("/dest/run.sh"), b"#!/bin/sh\n")
            .unwrap();
        under
            .set_executable(Path::new("/dest/run.sh"), true)
            .unwrap();

        let preview = PreviewVfs::over(&under);
        assert!(preview.is_executable(Path::new("/dest/run.sh")));

        // A chmod on a file this overlay never wrote is visible to it and
        // invisible underneath. The publish writer's chmod-only outcome — a
        // peer whose bytes match and whose bit does not — depends on both.
        preview
            .set_executable(Path::new("/dest/run.sh"), false)
            .unwrap();
        assert!(!preview.is_executable(Path::new("/dest/run.sh")));
        assert!(under.is_executable(Path::new("/dest/run.sh")));

        // A rewrite preserves the mode, as `fs::write` over an existing file
        // does — including when the file being rewritten is underneath.
        preview
            .write_file(Path::new("/dest/run.sh"), b"#!/bin/sh\necho\n")
            .unwrap();
        assert!(!preview.is_executable(Path::new("/dest/run.sh")));

        // Nothing to chmod, here or underneath.
        assert!(
            preview
                .set_executable(Path::new("/dest/gone.sh"), true)
                .is_err()
        );
    }

    #[cfg(unix)]
    #[test]
    fn preview_vfs_over_a_real_directory_leaves_it_alone() {
        // MemVfs is the easy case. The one that matters is the filesystem a
        // publish actually runs against.
        let dir = tempfile::tempdir().unwrap();
        let preview = PreviewVfs::over(&NativeVfs);
        let target = dir.path().join(".claude/skills/x/SKILL.md");

        preview.create_dir_all(target.parent().unwrap()).unwrap();
        preview.write_file(&target, b"# x\n").unwrap();
        preview.set_executable(&target, true).unwrap();

        assert_eq!(preview.read_file(&target).unwrap(), b"# x\n");
        assert!(preview.is_executable(&target));
        // Not one entry on disk.
        assert!(!dir.path().join(".claude").exists());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn mem_vfs_rename_carries_the_execute_bit_with_the_file() {
        let vfs = MemVfs::new();
        vfs.create_dir_all(Path::new("/w")).unwrap();
        vfs.write_file(Path::new("/w/run.sh"), b"#!/bin/sh\n")
            .unwrap();
        vfs.set_executable(Path::new("/w/run.sh"), true).unwrap();

        vfs.rename(Path::new("/w/run.sh"), Path::new("/w/tool.sh"))
            .unwrap();
        assert!(vfs.is_executable(Path::new("/w/tool.sh")));
        // The default `is_symlink` answer: this tree has no links to report.
        assert!(!vfs.is_symlink(Path::new("/w/tool.sh")));
    }

    #[cfg(unix)]
    #[test]
    fn native_vfs_sees_a_symlink_and_removes_the_link_not_its_target() {
        let dir = tempfile::tempdir().unwrap();
        let vfs = NativeVfs;
        vfs.create_dir_all(&dir.path().join("real")).unwrap();
        vfs.write_file(&dir.path().join("real/kept.md"), b"kept")
            .unwrap();
        std::os::unix::fs::symlink(dir.path().join("real"), dir.path().join("link")).unwrap();

        assert!(vfs.is_symlink(&dir.path().join("link")));
        assert!(!vfs.is_symlink(&dir.path().join("real")));
        assert!(!vfs.is_symlink(&dir.path().join("absent")));

        vfs.remove(&dir.path().join("link")).unwrap();
        assert!(!dir.path().join("link").exists());
        // The link went; what it pointed at did not.
        assert_eq!(
            vfs.read_file(&dir.path().join("real/kept.md")).unwrap(),
            b"kept"
        );
    }

    #[test]
    fn preview_vfs_captures_rename_and_remove_as_a_plan_and_touches_nothing() {
        // The marketplace's swap, previewed: a plugin tree renamed into
        // place, a stale file swept.
        let under = MemVfs::new();
        under
            .create_dir_all(Path::new("/market/plugins/old/skills"))
            .unwrap();
        under
            .write_file(Path::new("/market/plugins/old/skills/SKILL.md"), b"# old\n")
            .unwrap();
        under
            .write_file(Path::new("/market/stale.json"), b"{}\n")
            .unwrap();

        let preview = PreviewVfs::over(&under);
        preview
            .rename(
                Path::new("/market/plugins/old"),
                Path::new("/market/plugins/new"),
            )
            .unwrap();
        preview.remove(Path::new("/market/stale.json")).unwrap();

        // The merged view moved: reads and listings agree the tree is at its
        // new path and the swept file is gone.
        assert!(!preview.exists(Path::new("/market/plugins/old")));
        assert_eq!(
            preview
                .read_file(Path::new("/market/plugins/new/skills/SKILL.md"))
                .unwrap(),
            b"# old\n"
        );
        assert!(!preview.exists(Path::new("/market/stale.json")));
        let listing: Vec<String> = preview
            .read_dir(Path::new("/market"))
            .unwrap()
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert_eq!(listing, vec!["plugins"]);

        // The plan says so, in call order — operations, not per-file writes.
        assert_eq!(
            preview.operations(),
            vec![
                PlannedOp::Rename {
                    from: PathBuf::from("/market/plugins/old"),
                    to: PathBuf::from("/market/plugins/new"),
                },
                PlannedOp::Remove {
                    path: PathBuf::from("/market/stale.json"),
                },
            ]
        );
        // A relocation is not a write.
        assert!(preview.into_writes().is_empty());

        // And the tree underneath never learned any of it happened.
        assert!(under.exists(Path::new("/market/plugins/old/skills/SKILL.md")));
        assert!(under.exists(Path::new("/market/stale.json")));
        assert!(!under.exists(Path::new("/market/plugins/new")));
    }

    #[test]
    fn a_preview_write_after_a_remove_revives_only_what_it_writes() {
        // The tombstone half of the overlay: a removed tree stays gone even
        // where the filesystem underneath still holds it, and a later write
        // brings back exactly the paths it writes — not the neighbours.
        let under = MemVfs::new();
        under.create_dir_all(Path::new("/dest/pack")).unwrap();
        under
            .write_file(Path::new("/dest/pack/a.md"), b"a")
            .unwrap();
        under
            .write_file(Path::new("/dest/pack/b.md"), b"b")
            .unwrap();

        let preview = PreviewVfs::over(&under);
        preview.remove(Path::new("/dest/pack")).unwrap();
        assert!(!preview.exists(Path::new("/dest/pack")));
        assert!(preview.read_file(Path::new("/dest/pack/a.md")).is_err());

        preview.create_dir_all(Path::new("/dest/pack")).unwrap();
        preview
            .write_file(Path::new("/dest/pack/a.md"), b"fresh")
            .unwrap();

        assert_eq!(
            preview.read_file(Path::new("/dest/pack/a.md")).unwrap(),
            b"fresh"
        );
        assert!(!preview.exists(Path::new("/dest/pack/b.md")));
        let names: Vec<String> = preview
            .read_dir(Path::new("/dest/pack"))
            .unwrap()
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert_eq!(names, vec!["a.md"]);
        // Underneath, both originals are exactly where they were.
        assert_eq!(under.read_file(Path::new("/dest/pack/b.md")).unwrap(), b"b");
        assert_eq!(under.read_file(Path::new("/dest/pack/a.md")).unwrap(), b"a");
    }

    #[test]
    fn a_preview_rename_reports_the_move_not_a_write_and_keeps_the_bit() {
        // A file the run wrote and then renamed lands once, at the new path,
        // as a move: `operations` carries the rename and `into_writes` does
        // not double-count the bytes it relocated.
        let under = MemVfs::new();
        under.create_dir_all(Path::new("/stage")).unwrap();

        let preview = PreviewVfs::over(&under);
        preview
            .write_file(Path::new("/stage/tool.sh"), b"#!/bin/sh\n")
            .unwrap();
        preview
            .set_executable(Path::new("/stage/tool.sh"), true)
            .unwrap();
        preview
            .rename(Path::new("/stage/tool.sh"), Path::new("/stage/run.sh"))
            .unwrap();

        assert!(!preview.exists(Path::new("/stage/tool.sh")));
        assert!(preview.is_executable(Path::new("/stage/run.sh")));
        assert_eq!(
            preview.operations(),
            vec![PlannedOp::Rename {
                from: PathBuf::from("/stage/tool.sh"),
                to: PathBuf::from("/stage/run.sh"),
            }]
        );
        assert!(preview.into_writes().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn preview_is_symlink_answers_from_underneath_until_a_tombstone_lands() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("real")).unwrap();
        std::os::unix::fs::symlink(dir.path().join("real"), dir.path().join("link")).unwrap();

        let preview = PreviewVfs::over(&NativeVfs);
        assert!(preview.is_symlink(&dir.path().join("link")));

        // Once the preview removes it, the merged view has nothing there to
        // be a link — and the disk still does.
        preview.remove(&dir.path().join("link")).unwrap();
        assert!(!preview.is_symlink(&dir.path().join("link")));
        assert!(NativeVfs.is_symlink(&dir.path().join("link")));
    }

    #[test]
    fn the_default_canonicalize_folds_segments_and_asks_nothing() {
        // What a host with no link resolution answers: the lexical form, for a
        // path that need not exist.
        let vfs = MemVfs::new();
        assert_eq!(
            vfs.canonicalize(Path::new("/w/./notes/../notes/a.md"))
                .unwrap(),
            PathBuf::from("/w/notes/a.md")
        );
        assert_eq!(
            vfs.canonicalize(Path::new("/never/made")).unwrap(),
            PathBuf::from("/never/made")
        );
    }

    #[cfg(unix)]
    #[test]
    fn native_canonicalize_resolves_a_symlink_and_refuses_what_is_not_there() {
        let dir = tempfile::tempdir().unwrap();
        let vfs = NativeVfs;
        vfs.create_dir_all(&dir.path().join("real/inner")).unwrap();
        std::os::unix::fs::symlink(dir.path().join("real"), dir.path().join("link")).unwrap();

        // The whole point: two spellings, one location.
        assert_eq!(
            vfs.canonicalize(&dir.path().join("link/inner")).unwrap(),
            vfs.canonicalize(&dir.path().join("real/inner")).unwrap()
        );
        // Nothing to follow is an error, not a guess.
        assert!(vfs.canonicalize(&dir.path().join("real/absent")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn preview_canonicalize_answers_from_the_tree_underneath() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("real")).unwrap();
        std::os::unix::fs::symlink(dir.path().join("real"), dir.path().join("link")).unwrap();

        let preview = PreviewVfs::over(&NativeVfs);
        assert_eq!(
            preview.canonicalize(&dir.path().join("link")).unwrap(),
            NativeVfs.canonicalize(&dir.path().join("real")).unwrap()
        );

        // A directory the preview invented is not on disk to resolve, so it
        // answers the same way it would before the preview ran. A containment
        // check reading this walks up to an ancestor that is really there.
        preview
            .create_dir_all(&dir.path().join("invented"))
            .unwrap();
        assert!(preview.exists(&dir.path().join("invented")));
        assert!(preview.canonicalize(&dir.path().join("invented")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn native_read_dir_does_not_follow_a_symlinked_directory() {
        // `is_dir: false` is what stops the walk descending into it.
        let dir = tempfile::tempdir().unwrap();
        let vfs = NativeVfs;
        vfs.create_dir_all(&dir.path().join("real")).unwrap();
        std::os::unix::fs::symlink(dir.path().join("real"), dir.path().join("link")).unwrap();

        let listing = vfs.read_dir(dir.path()).unwrap();
        let link = listing.iter().find(|e| e.name == "link").unwrap();
        assert!(!link.is_dir);
    }

    /// `a/link/../peer` is `real/peer` on disk, where `link` points at
    /// `real/deep`. A preview must answer for that path as the tree underneath
    /// does, not for the textual fold `a/peer`.
    #[cfg(unix)]
    #[test]
    fn preview_asks_the_tree_underneath_about_a_parent_segment_behind_a_link() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        std::fs::create_dir_all(root.join("real/deep")).unwrap();
        std::fs::create_dir_all(root.join("real/peer")).unwrap();
        std::fs::create_dir_all(root.join("a/peer")).unwrap();
        std::fs::create_dir_all(root.join("elsewhere")).unwrap();
        std::os::unix::fs::symlink(root.join("real/deep"), root.join("a/link")).unwrap();
        std::os::unix::fs::symlink(root.join("elsewhere"), root.join("real/linked")).unwrap();
        std::fs::create_dir_all(root.join("a/linked")).unwrap();

        let native = NativeVfs;
        let preview = PreviewVfs::over(&native);

        let peer = root.join("a/link/../peer");
        assert_eq!(native.canonicalize(&peer).unwrap(), root.join("real/peer"));
        assert_eq!(preview.canonicalize(&peer).unwrap(), root.join("real/peer"));

        let linked = root.join("a/link/../linked");
        assert!(native.is_symlink(&linked));
        assert!(preview.is_symlink(&linked));
    }

    #[cfg(unix)]
    #[test]
    fn preview_forwards_read_link_to_the_tree_underneath() {
        let tmp = tempfile::tempdir().unwrap();
        let link = tmp.path().join("dangling");
        std::os::unix::fs::symlink(tmp.path().join("missing/target.md"), &link).unwrap();

        let native = NativeVfs;
        let preview = PreviewVfs::over(&native);
        assert_eq!(
            preview.read_link(&link).unwrap(),
            tmp.path().join("missing/target.md")
        );
        assert!(preview.read_link(tmp.path()).is_err(), "not a link");
        assert!(MemVfs::new().read_link(tmp.path()).is_err(), "no links");
    }

    #[test]
    fn mem_vfs_metadata_reports_size_and_a_time_each_write_moves() {
        let vfs = MemVfs::new();
        vfs.insert("/v/notes/a.md", "alpha").unwrap();
        let first = vfs.metadata(Path::new("/v/notes/a.md")).unwrap();
        assert_eq!(first.len, 5);
        assert!(!first.is_dir);
        // Same size, new bytes: the time still moves.
        vfs.write_file(Path::new("/v/notes/a.md"), b"omega")
            .unwrap();
        let second = vfs.metadata(Path::new("/v/notes/a.md")).unwrap();
        assert!(second.modified_ns > first.modified_ns);
        // Each write moves the whole milliseconds too.
        assert!(second.modified_ms() > first.modified_ms());

        vfs.set_modified_ns(Path::new("/v/notes/a.md"), Some(42_500_001))
            .unwrap();
        let set = vfs.metadata(Path::new("/v/notes/a.md")).unwrap();
        assert_eq!(set.modified_ns, Some(42_500_001));
        assert_eq!(set.modified_ms(), Some(42));
        assert_eq!(set.modified_ms_f64(), Some(42.500_001));
        assert!(vfs.metadata(Path::new("/v/notes")).unwrap().is_dir);
        assert!(
            vfs.metadata(Path::new("/v/gone.md"))
                .unwrap_err()
                .is_not_found()
        );
        assert!(vfs.set_modified_ns(Path::new("/v/gone.md"), None).is_err());
    }

    #[test]
    fn native_vfs_metadata_matches_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.md");
        std::fs::write(&file, "abc").unwrap();
        let meta = NativeVfs.metadata(&file).unwrap();
        assert_eq!(meta.len, 3);
        assert!(meta.modified_ns.is_some_and(|ns| ns > 0));
        // The same time node reports as `mtimeMs`, to the last bit.
        let std_meta = std::fs::metadata(&file).unwrap();
        let d = std_meta
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap();
        let node = d.as_secs() as f64 * 1000.0 + f64::from(d.subsec_nanos()) / 1_000_000.0;
        assert_eq!(
            meta.modified_ms_f64().map(f64::to_bits),
            Some(node.to_bits())
        );
        assert!(NativeVfs.metadata(dir.path()).unwrap().is_dir);
        assert!(
            NativeVfs
                .metadata(&dir.path().join("gone"))
                .unwrap_err()
                .is_not_found()
        );
    }

    #[test]
    fn preview_metadata_reads_through_and_reports_captured_writes() {
        let mem = MemVfs::new();
        mem.insert("/v/a.md", "alpha").unwrap();
        let preview = PreviewVfs::over(&mem);
        assert_eq!(preview.metadata(Path::new("/v/a.md")).unwrap().len, 5);
        preview.write_file(Path::new("/v/b.md"), b"bravo!").unwrap();
        let b = preview.metadata(Path::new("/v/b.md")).unwrap();
        assert_eq!((b.len, b.modified_ns), (6, None));
        preview.remove(Path::new("/v/a.md")).unwrap();
        assert!(preview.metadata(Path::new("/v/a.md")).is_err());
    }

    fn checked_edits_contract(vfs: &dyn Vfs, base: &Path) {
        let (a, b) = (base.join("a.md"), base.join("b.md"));
        let tag = etag(b"one");
        let conflict = |current: Option<&[u8]>| CheckedOutcome::Conflict {
            current: current.map(etag),
        };
        // Nothing there.
        assert_eq!(vfs.remove_if(&a, &tag).unwrap(), conflict(None));
        assert_eq!(vfs.rename_if(&a, &b, &tag).unwrap(), conflict(None));

        // Not the file that was read.
        vfs.write_file(&a, b"two").unwrap();
        assert_eq!(vfs.remove_if(&a, &tag).unwrap(), conflict(Some(b"two")));
        assert_eq!(vfs.rename_if(&a, &b, &tag).unwrap(), conflict(Some(b"two")));
        assert_eq!(vfs.read_file(&a).unwrap(), b"two");
        assert!(!vfs.exists(&b));

        // The one that was read, to a taken name, a missing folder, a free name.
        vfs.write_file(&a, b"one").unwrap();
        vfs.write_file(&b, b"theirs").unwrap();
        let err = vfs.rename_if(&a, &b, &tag).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(err.path(), b);
        let nowhere = base.join("no/b.md");
        assert!(
            vfs.rename_if(&a, &nowhere, &tag)
                .unwrap_err()
                .is_not_found()
        );
        assert_eq!(vfs.read_file(&a).unwrap(), b"one");
        assert_eq!(vfs.read_file(&b).unwrap(), b"theirs");
        vfs.remove(&b).unwrap();
        assert_eq!(vfs.rename_if(&a, &b, &tag).unwrap(), CheckedOutcome::Done);
        assert_eq!(names(vfs, base), ["b.md"]);
        assert_eq!(vfs.remove_if(&b, &tag).unwrap(), CheckedOutcome::Done);
        assert!(names(vfs, base).is_empty());

        // A folder is no file.
        vfs.create_dir_all(&a).unwrap();
        vfs.remove_if(&a, &tag).unwrap_err();
        vfs.rename_if(&a, &b, &tag).unwrap_err();
        assert!(vfs.metadata(&a).unwrap().is_dir);
    }

    #[test]
    fn checked_edits_on_every_backend() {
        let dir = tempfile::tempdir().unwrap();
        checked_edits_contract(&NativeVfs, dir.path());

        let mem = MemVfs::new();
        mem.create_dir_all(Path::new("/v")).unwrap();
        checked_edits_contract(&PreviewVfs::over(&mem), Path::new("/v"));
        assert!(names(&mem, Path::new("/v")).is_empty());
        checked_edits_contract(&mem, Path::new("/v"));
        assert_eq!(
            mem.write_if_guarantee_at(Path::new("/v")).unwrap(),
            WriteIfGuarantee::Atomic
        );
    }

    #[test]
    fn a_durable_write_replaces_what_is_there() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        NativeVfs.write_durable(&path, b"one", None).unwrap();
        NativeVfs.write_durable(&path, b"two", Some(0o600)).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"two");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        assert_eq!(names(&NativeVfs, dir.path()), ["a.md"]);
    }

    /// The compare-and-swap rules every backend owes callers.
    fn write_if_contract(vfs: &dyn Vfs, base: &Path) {
        let dir = base.join("cas");
        let note = dir.join("note.md");
        // No parent directory yet.
        assert!(vfs.write_if(&note, b"v1", Expect::Absent).is_err());
        vfs.create_dir_all(&dir).unwrap();

        // Expecting a file that is not there: it was removed since read.
        assert_eq!(
            vfs.write_if(&note, b"v1", Expect::Etag(&etag(b"v0")))
                .unwrap(),
            WriteOutcome::Conflict { current: None }
        );
        assert!(!vfs.exists(&note));

        let v1 = vfs.write_if(&note, b"v1", Expect::Absent).unwrap();
        assert_eq!(v1, WriteOutcome::Written { etag: etag(b"v1") });
        let v1 = v1.etag().unwrap().to_owned();

        // Create-only refuses what is there, and names it.
        assert_eq!(
            vfs.write_if(&note, b"other", Expect::Absent).unwrap(),
            WriteOutcome::Conflict {
                current: Some(v1.clone())
            }
        );

        let v2 = vfs.write_if(&note, b"v2", Expect::Etag(&v1)).unwrap();
        assert_eq!(v2.etag(), Some(etag(b"v2").as_str()));

        // The etag from before is stale now, and nothing is written.
        assert_eq!(
            vfs.write_if(&note, b"v3", Expect::Etag(&v1)).unwrap(),
            WriteOutcome::Conflict {
                current: Some(etag(b"v2"))
            }
        );
        assert_eq!(vfs.read_file(&note).unwrap(), b"v2");

        // The same bytes again touch nothing, not even the time.
        let before = vfs.metadata(&note).unwrap().modified_ns;
        assert_eq!(
            vfs.write_if(&note, b"v2", Expect::Etag(&etag(b"v2")))
                .unwrap(),
            WriteOutcome::Unchanged { etag: etag(b"v2") }
        );
        assert_eq!(
            vfs.write_if(&note, b"v2", Expect::Any).unwrap(),
            WriteOutcome::Unchanged { etag: etag(b"v2") }
        );
        assert_eq!(vfs.metadata(&note).unwrap().modified_ns, before);

        // A blind write goes through whatever is there.
        assert!(matches!(
            vfs.write_if(&note, b"v4", Expect::Any).unwrap(),
            WriteOutcome::Written { .. }
        ));
        assert_eq!(vfs.read_file(&note).unwrap(), b"v4");

        // A directory is never written over.
        assert!(vfs.write_if(&dir, b"x", Expect::Any).is_err());
    }

    #[test]
    fn write_if_on_disk() {
        let tmp = tempfile::tempdir().unwrap();
        write_if_contract(&NativeVfs, tmp.path());
        assert_eq!(
            NativeVfs.write_if_guarantee(),
            WriteIfGuarantee::CheckThenReplace
        );
        // Every temp file was renamed away.
        let names: Vec<String> = NativeVfs
            .read_dir(&tmp.path().join("cas"))
            .unwrap()
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert_eq!(names, vec!["note.md".to_owned()]);
    }

    #[test]
    fn write_if_in_memory() {
        let mem = MemVfs::new();
        write_if_contract(&mem, Path::new("/v"));
        assert_eq!(mem.write_if_guarantee(), WriteIfGuarantee::Atomic);
    }

    #[test]
    fn write_if_in_a_preview_captures_and_checks_against_the_merged_view() {
        let mem = MemVfs::new();
        mem.insert("/v/kept.md", "kept").unwrap();
        let preview = PreviewVfs::over(&mem);
        write_if_contract(&preview, Path::new("/v"));
        assert_eq!(
            preview.write_if_guarantee(),
            WriteIfGuarantee::CheckThenWrite
        );
        // Checked against what is underneath, and nothing reached it.
        assert!(matches!(
            preview
                .write_if(Path::new("/v/kept.md"), b"new", Expect::Absent)
                .unwrap(),
            WriteOutcome::Conflict { .. }
        ));
        assert!(!mem.exists(Path::new("/v/cas")));
        assert!(
            preview
                .into_writes()
                .contains_key(Path::new("/v/cas/note.md"))
        );
    }

    #[test]
    fn a_shared_mem_vfs_lets_exactly_one_stale_writer_win() {
        fn shareable<T: Send + Sync>() {}
        shareable::<MemVfs>();
        shareable::<NativeVfs>();

        let mem = std::sync::Arc::new(MemVfs::new());
        mem.insert("/v/n.md", "base").unwrap();
        let base = etag(b"base");
        let handles: Vec<_> = (0..8)
            .map(|i| {
                let mem = std::sync::Arc::clone(&mem);
                let base = base.clone();
                std::thread::spawn(move || {
                    let bytes = format!("writer {i}");
                    mem.write_if(Path::new("/v/n.md"), bytes.as_bytes(), Expect::Etag(&base))
                        .unwrap()
                })
            })
            .collect();
        let written = handles
            .into_iter()
            .map(|h| h.join().unwrap())
            .filter(|o| matches!(o, WriteOutcome::Written { .. }))
            .count();
        assert_eq!(written, 1);
    }

    #[cfg(unix)]
    #[test]
    fn native_write_file_replaces_whole_and_keeps_the_mode() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("run.sh");
        std::fs::write(&file, b"old").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o750)).unwrap();

        NativeVfs.write_file(&file, b"new").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"new");
        let mode = std::fs::metadata(&file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o750);
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 1);

        // A link at the target is replaced, not written through.
        let target = tmp.path().join("target.md");
        let link = tmp.path().join("link.md");
        std::fs::write(&target, b"target").unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();
        NativeVfs.write_file(&link, b"replaced").unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"target");
        assert!(!NativeVfs.is_symlink(&link));
        assert_eq!(std::fs::read(&link).unwrap(), b"replaced");
    }

    #[test]
    fn a_bare_name_is_a_file_in_the_current_directory() {
        // As on a disk, where `.` is always there to write into.
        let mem = MemVfs::new();
        mem.insert("a.md", "alpha").unwrap();
        mem.write_file(Path::new("./b.md"), b"bravo").unwrap();
        mem.rename(Path::new("b.md"), Path::new("c.md")).unwrap();
        assert!(mem.exists(Path::new(".")));
        assert!(mem.metadata(Path::new(".")).unwrap().is_dir);
        assert_eq!(names(&mem, Path::new(".")), ["a.md", "c.md"]);
        // So is the root.
        mem.write_file(Path::new("/r.md"), b"r").unwrap();
        assert_eq!(names(&mem, Path::new("/")), ["r.md"]);
        // Anything else has to be created first.
        assert!(mem.write_file(Path::new("d/x.md"), b"x").is_err());

        let preview = PreviewVfs::over(&mem);
        preview.write_file(Path::new("d.md"), b"delta").unwrap();
        assert_eq!(names(&preview, Path::new(".")), ["a.md", "c.md", "d.md"]);
    }

    #[test]
    fn the_root_and_the_current_directory_are_not_moved_or_removed() {
        fn check(vfs: &dyn Vfs) {
            for path in [".", "a/..", "..", "/"].map(Path::new) {
                let e = vfs.remove(path).unwrap_err();
                assert_eq!(e.kind(), io::ErrorKind::InvalidInput, "{e}");
                let e = vfs.rename(path, Path::new("/new")).unwrap_err();
                assert_eq!(e.kind(), io::ErrorKind::InvalidInput, "{e}");
            }
            // Nothing went with them.
            assert!(vfs.exists(Path::new("/v/a.md")) && vfs.exists(Path::new("b.md")));
        }
        let mem = MemVfs::new();
        mem.insert("/v/a.md", "a").unwrap();
        mem.insert("b.md", "b").unwrap();
        check(&mem);
        let preview = PreviewVfs::over(&mem);
        preview.write_file(Path::new("/v/c.md"), b"c").unwrap();
        check(&preview);
        assert!(preview.operations().is_empty());
        assert_eq!(preview.into_writes().len(), 1);

        // On disk with paths that are harmless if this ever breaks: a rename
        // of `.` fails, and a directory that is not there has no `..`.
        #[cfg(unix)]
        {
            let tmp = tempfile::tempdir().unwrap();
            let e = NativeVfs.rename(Path::new("."), &tmp.path().join("x"));
            assert_eq!(e.unwrap_err().kind(), io::ErrorKind::InvalidInput);
            let e = NativeVfs.remove(Path::new("no-such-directory/.."));
            assert_eq!(e.unwrap_err().kind(), io::ErrorKind::InvalidInput);
        }
    }

    #[test]
    fn a_preview_of_the_real_current_directory_takes_a_bare_name() {
        // `cargo test` runs in the crate's directory.
        let preview = PreviewVfs::over(&NativeVfs);
        assert!(preview.exists(Path::new(".")));
        assert!(names(&preview, Path::new(".")).contains(&"Cargo.toml".to_owned()));
        let new = Path::new("no-such-file-here.md");
        preview.write_file(new, b"x").unwrap();
        assert_eq!(preview.read_file(new).unwrap(), b"x");
        assert!(!new.exists());
    }

    #[test]
    fn normalize_keeps_a_parent_segment_that_has_nothing_to_take() {
        for (path, want) in [
            ("../a", "../a"),
            ("../../a", "../../a"),
            ("a/../../b", "../b"),
            ("./../a/..", ".."),
            ("a/..", ""),
            ("/../a", "/a"),
            ("/a/../../b", "/b"),
        ] {
            assert_eq!(normalize(Path::new(path)), Path::new(want), "{path}");
        }

        // So a preview reads the file that was asked for, not its namesake in
        // the current directory.
        let mem = MemVfs::new();
        mem.insert("a.md", "here").unwrap();
        mem.insert("../a.md", "above").unwrap();
        let preview = PreviewVfs::over(&mem);
        assert_eq!(preview.read_file(Path::new("../a.md")).unwrap(), b"above");
        assert_eq!(names(&mem, Path::new(".")), ["a.md"]);
    }

    #[test]
    fn a_file_where_a_directory_belongs_is_not_a_missing_path() {
        // The kinds `std::fs` gives on every Unix, from all three.
        fn check(vfs: &dyn Vfs, base: &Path) {
            let (dir, file) = (base.join("dir"), base.join("dir/file"));
            vfs.create_dir_all(&dir).unwrap();
            vfs.write_file(&file, b"x").unwrap();
            let kind = |r: Result<(), VfsError>| r.unwrap_err().kind();
            assert_eq!(
                kind(vfs.read_dir(&file).map(drop)),
                io::ErrorKind::NotADirectory
            );
            assert_eq!(
                kind(vfs.read_file(&dir).map(drop)),
                io::ErrorKind::IsADirectory
            );
            assert_eq!(
                kind(vfs.write_file(&dir, b"x")),
                io::ErrorKind::IsADirectory
            );
            for expect in [Expect::Any, Expect::Absent, Expect::Etag("stale")] {
                assert_eq!(
                    kind(vfs.write_if(&dir, b"x", expect).map(drop)),
                    io::ErrorKind::IsADirectory
                );
            }
        }
        check(&MemVfs::new(), Path::new("/w"));
        check(&PreviewVfs::over(&MemVfs::new()), Path::new("/w"));
        #[cfg(unix)]
        check(&NativeVfs, tempfile::tempdir().unwrap().path());
    }

    #[test]
    fn a_mem_vfs_rewrite_moves_a_time_that_was_set_by_hand() {
        let vfs = MemVfs::new();
        let note = Path::new("/v/a.md");
        vfs.insert(note, "alpha").unwrap();
        // Where the next write's tick would land.
        vfs.set_modified_ns(note, Some(2_000_001)).unwrap();
        let before = vfs.metadata(note).unwrap();
        vfs.write_file(note, b"omega").unwrap();
        let after = vfs.metadata(note).unwrap();
        assert_ne!(after.modified_ms(), before.modified_ms());
    }

    #[test]
    fn native_rename_names_the_path_that_is_missing() {
        let tmp = tempfile::tempdir().unwrap();
        let (a, gone) = (tmp.path().join("a.md"), tmp.path().join("gone.md"));
        NativeVfs.write_file(&a, b"a").unwrap();
        let no_parent = tmp.path().join("absent/a.md");
        let e = NativeVfs.rename(&a, &no_parent).unwrap_err();
        assert!(e.is_not_found());
        assert_eq!(e.path(), no_parent);
        let e = NativeVfs.rename(&gone, &a).unwrap_err();
        assert!(e.is_not_found());
        assert_eq!(e.path(), gone);
    }

    /// A process that ended and was not waited for has a `/proc/<pid>/net`
    /// that opens and then fails to list.
    #[cfg(target_os = "linux")]
    #[test]
    fn native_read_dir_reports_a_listing_that_breaks_off() {
        let mut child = std::process::Command::new("true").spawn().unwrap();
        let proc = PathBuf::from(format!("/proc/{}", child.id()));
        // `Z` in the third field: ended, not waited for.
        let ended = || std::fs::read_to_string(proc.join("stat")).is_ok_and(|s| s.contains(") Z "));
        for _ in 0..1_000 {
            if ended() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        let net = proc.join("net");
        // Without `/proc`, or where ended children are cleaned up at once,
        // there is nothing to list. Not every kernel fails this way either.
        if ended()
            && let Ok(mut entries) = std::fs::read_dir(&net)
            && entries.any(|e| e.is_err())
        {
            assert_eq!(NativeVfs.read_dir(&net).unwrap_err().path(), net);
        }
        let _ = child.wait();
    }

    #[test]
    fn preview_create_dir_all_leaves_what_is_already_there_as_it_is() {
        let mem = MemVfs::new();
        mem.insert("/v/a.md", "a").unwrap();
        let preview = PreviewVfs::over(&mem);
        preview.create_dir_all(Path::new("/v/new/deep")).unwrap();
        assert_eq!(names(&preview, Path::new("/v")), ["a.md", "new"]);

        #[cfg(unix)]
        {
            let tmp = tempfile::tempdir().unwrap();
            let link = tmp.path().join("link");
            std::fs::create_dir(tmp.path().join("real")).unwrap();
            std::os::unix::fs::symlink(tmp.path().join("real"), &link).unwrap();
            let before = NativeVfs.metadata(tmp.path()).unwrap();

            let preview = PreviewVfs::over(&NativeVfs);
            preview.create_dir_all(&link.join("new")).unwrap();
            // Still a link, so a walk still does not descend into it.
            assert!(preview.is_symlink(&link));
            assert!(preview.metadata(&link).unwrap().is_symlink);
            let listing = preview.read_dir(tmp.path()).unwrap();
            assert!(listing.iter().any(|e| e.name == "link" && !e.is_dir));
            assert_eq!(names(&preview, &link), ["new"]);
            // And a directory that was there keeps its time.
            assert_eq!(preview.metadata(tmp.path()).unwrap(), before);
        }
    }

    #[test]
    fn a_preview_rename_keeps_the_time_and_what_the_run_did_below() {
        let mem = MemVfs::new();
        for name in ["a", "b", "c"] {
            mem.insert(format!("/v/old/{name}.md"), name).unwrap();
        }
        mem.insert("/v/new/stale.md", "stale").unwrap();
        let time = mem.metadata(Path::new("/v/old/a.md")).unwrap();

        let preview = PreviewVfs::over(&mem);
        preview.remove(Path::new("/v/new/stale.md")).unwrap();
        preview.remove(Path::new("/v/new")).unwrap();
        preview.remove(Path::new("/v/old/b.md")).unwrap();
        preview
            .write_file(Path::new("/v/old/c.md"), b"changed")
            .unwrap();
        preview
            .set_executable(Path::new("/v/old/a.md"), true)
            .unwrap();
        preview
            .rename(Path::new("/v/old"), Path::new("/v/new"))
            .unwrap();

        assert_eq!(names(&preview, Path::new("/v")), ["new"]);
        assert_eq!(names(&preview, Path::new("/v/new")), ["a.md", "c.md"]);
        let a = Path::new("/v/new/a.md");
        assert_eq!(preview.metadata(a).unwrap(), time);
        assert!(preview.is_executable(a));
        assert_eq!(
            preview.read_file(Path::new("/v/new/c.md")).unwrap(),
            b"changed"
        );
        // Out of the moved tree again, and back to the first name.
        preview.rename(a, Path::new("/v/old")).unwrap();
        assert_eq!(preview.read_file(Path::new("/v/old")).unwrap(), b"a");
        assert_eq!(names(&preview, Path::new("/v/new")), ["c.md"]);
        // An error names the path asked for, not the one underneath.
        let gone = Path::new("/v/new/gone.md");
        assert_eq!(preview.read_file(gone).unwrap_err().path(), gone);
        assert!(preview.into_writes().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_preview_treats_a_link_as_the_real_run_does() {
        use std::os::unix::fs::symlink;
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        std::fs::create_dir_all(root.join("tree")).unwrap();
        std::fs::create_dir_all(root.join("real")).unwrap();
        std::fs::write(root.join("real/a.md"), "a").unwrap();
        symlink(root.join("real"), root.join("tree/dir")).unwrap();
        symlink("missing.md", root.join("tree/dangling")).unwrap();

        // A tree with links moves whole, links and all.
        let preview = PreviewVfs::over(&NativeVfs);
        let moved = root.join("moved");
        preview.rename(&root.join("tree"), &moved).unwrap();
        assert_eq!(names(&preview, &moved), ["dangling", "dir"]);
        assert!(preview.is_symlink(&moved.join("dir")));
        assert!(preview.is_symlink(&moved.join("dangling")));
        assert_eq!(
            preview.read_link(&moved.join("dangling")).unwrap(),
            Path::new("missing.md")
        );
        assert_eq!(preview.read_file(&moved.join("dir/a.md")).unwrap(), b"a");

        // A dangling link is in the way of a rename, and can be removed.
        let preview = PreviewVfs::over(&NativeVfs);
        let dangling = root.join("tree/dangling");
        let e = preview.rename(&root.join("real"), &dangling).unwrap_err();
        assert_eq!(e.kind(), io::ErrorKind::AlreadyExists);
        assert!(preview.create_dir_all(&dangling).is_err());
        preview.remove(&dangling).unwrap();
        assert_eq!(names(&preview, &root.join("tree")), ["dir"]);
        assert!(preview.read_link(&dangling).unwrap_err().is_not_found());

        // A link renamed by itself is read at its new path only, also where
        // another link was before.
        let dir = root.join("tree/dir");
        preview.rename(&dir, &dangling).unwrap();
        assert!(preview.read_link(&dir).unwrap_err().is_not_found());
        assert_eq!(preview.read_link(&dangling).unwrap(), root.join("real"));

        // A write replaces a link to a directory, with a plain file's mode.
        let preview = PreviewVfs::over(&NativeVfs);
        preview.write_file(&dir, b"file").unwrap();
        assert_eq!(preview.read_file(&dir).unwrap(), b"file");
        assert!(!preview.is_symlink(&dir));
        assert!(!preview.is_executable(&dir));
        let e = preview.read_link(&dir).unwrap_err();
        assert_eq!(e.kind(), io::ErrorKind::InvalidInput);
        assert!(!preview.exists(&dir.join("a.md")));
        assert_eq!(std::fs::read(root.join("real/a.md")).unwrap(), b"a");
    }

    /// A tree with one directory that may be entered and not listed, and one
    /// file that may not be read. Not made with `chmod`, which a test run as
    /// root would not notice.
    #[test]
    fn a_preview_needs_no_more_access_than_the_real_run() {
        struct Closed(MemVfs);
        impl Closed {
            fn open(&self, path: &Path) -> Result<(), VfsError> {
                if path.ends_with("closed") || path.ends_with("closed.md") {
                    let denied = io::ErrorKind::PermissionDenied;
                    return Err(VfsError::new(path, denied, "denied"));
                }
                Ok(())
            }
        }
        impl Vfs for Closed {
            fn read_file(&self, path: &Path) -> Result<Vec<u8>, VfsError> {
                self.open(path)?;
                self.0.read_file(path)
            }
            fn read_dir(&self, path: &Path) -> Result<Vec<DirEntry>, VfsError> {
                self.open(path)?;
                self.0.read_dir(path)
            }
            fn write_file(&self, path: &Path, bytes: &[u8]) -> Result<(), VfsError> {
                self.0.write_file(path, bytes)
            }
            fn create_dir_all(&self, path: &Path) -> Result<(), VfsError> {
                self.0.create_dir_all(path)
            }
            fn exists(&self, path: &Path) -> bool {
                self.0.exists(path)
            }
            fn metadata(&self, path: &Path) -> Result<Metadata, VfsError> {
                self.0.metadata(path)
            }
            fn is_executable(&self, path: &Path) -> bool {
                self.0.is_executable(path)
            }
            fn set_executable(&self, path: &Path, yes: bool) -> Result<(), VfsError> {
                self.0.set_executable(path, yes)
            }
            fn rename(&self, from: &Path, to: &Path) -> Result<(), VfsError> {
                self.0.rename(from, to)
            }
            fn remove(&self, path: &Path) -> Result<(), VfsError> {
                self.0.remove(path)
            }
            fn write_if(
                &self,
                path: &Path,
                bytes: &[u8],
                expect: Expect<'_>,
            ) -> Result<WriteOutcome, VfsError> {
                write_if_by_check(self, path, bytes, expect)
            }
            fn write_if_guarantee(&self) -> WriteIfGuarantee {
                WriteIfGuarantee::CheckThenWrite
            }
        }

        let tree = Closed(MemVfs::new());
        tree.0.insert("/v/closed/a.md", "a").unwrap();
        tree.0.insert("/v/b/closed.md", "secret").unwrap();
        let preview = PreviewVfs::over(&tree);
        // A directory that cannot be listed is still a directory.
        preview.create_dir_all(Path::new("/v/closed/new")).unwrap();
        preview
            .write_file(Path::new("/v/closed/new/c.md"), b"c")
            .unwrap();
        // Moving a file reads none of it.
        preview
            .rename(Path::new("/v/b"), Path::new("/v/d"))
            .unwrap();
        assert_eq!(names(&preview, Path::new("/v/d")), ["closed.md"]);
        assert_eq!(
            preview
                .read_file(Path::new("/v/d/closed.md"))
                .unwrap_err()
                .kind(),
            io::ErrorKind::PermissionDenied
        );
    }

    /// What a caller can see of the tree at `root`: every path three deep.
    fn seen(vfs: &dyn Vfs, root: &Path) -> Vec<String> {
        let mut paths = vec![root.to_path_buf()];
        let mut level = paths.clone();
        for _ in 0..3 {
            level = level
                .iter()
                .flat_map(|dir| ["a", "b", "c"].map(|name| dir.join(name)))
                .collect();
            paths.extend(level.iter().cloned());
        }
        paths
            .iter()
            .map(|path| {
                let listing = vfs.read_dir(path).ok().map(|mut entries| {
                    entries.sort_by(|x, y| x.name.cmp(&y.name));
                    entries
                });
                let meta = vfs.metadata(path).ok().map(|m| (m.len, m.is_dir));
                format!(
                    "{} {} {:?} {:?} {listing:?} {meta:?}",
                    path.display(),
                    vfs.exists(path),
                    vfs.read_file(path).ok(),
                    listing.is_none() && vfs.is_executable(path),
                )
            })
            .collect()
    }

    /// Random runs, each against a tree and against a preview of its twin:
    /// every call answers alike, the two look the same after it, and the tree
    /// under the preview never changes.
    #[test]
    fn a_preview_answers_as_the_real_run_does() {
        // A fixed xorshift sequence.
        let mut x: u64 = 0x9e37_79b9_7f4a_7c15;
        let mut next = move |n: usize| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            (x >> 20) as usize % n
        };
        let root = Path::new("/t");
        for round in 0..200 {
            let (real, under) = (MemVfs::new(), MemVfs::new());
            let preview = PreviewVfs::over(&under);
            let mut before = Vec::new();
            for step in 0..14 {
                let mut path = || {
                    (0..=next(3)).fold(root.to_path_buf(), |p, _| p.join(["a", "b", "c"][next(3)]))
                };
                let (one, two) = (path(), path());
                let bytes = vec![b'x'; next(9)];
                let call = next(10);
                let run = |vfs: &dyn Vfs| -> Result<Option<WriteOutcome>, io::ErrorKind> {
                    let done = match call {
                        0..=2 => vfs.write_file(&one, &bytes),
                        3 | 4 => vfs.create_dir_all(&one),
                        5 | 6 => vfs.rename(&one, &two),
                        7 => vfs.remove(&one),
                        // Of a file: the two differ on a directory's bits.
                        8 if vfs.read_file(&one).is_err() => Ok(()),
                        8 => vfs.set_executable(&one, bytes.len() % 2 == 0),
                        _ => {
                            return vfs
                                .write_if(&one, &bytes, Expect::Absent)
                                .map(Some)
                                .map_err(|e| e.kind());
                        }
                    };
                    done.map(|()| None).map_err(|e| e.kind())
                };
                if step < 6 {
                    // The tree both runs start from.
                    let _ = (run(&real), run(&under));
                    before = seen(&under, root);
                    continue;
                }
                let at = format!("round {round}, step {step}: {call} {one:?} {two:?}");
                assert_eq!(run(&preview), run(&real), "{at}");
                assert_eq!(seen(&preview, root), seen(&real, root), "{at}");
            }
            assert_eq!(seen(&under, root), before);
        }
    }
}
