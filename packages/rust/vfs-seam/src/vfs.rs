//! The [`Vfs`] trait and its three implementations.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

use crate::error::VfsError;
use crate::write_if::{
    Expect, Step, WriteIfGuarantee, WriteOutcome, check, etag, write_if_by_check,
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
    /// Whether the path exists.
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
    /// must exist, `to` must **not**, and `to`'s parent directory must. POSIX
    /// rename silently replaces an existing file where Windows refuses to, so
    /// a seam that passed the platform's answer through would make the same
    /// swap succeed on one host and fail on another. Refusing an occupied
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

    /// How this backend keeps [`Vfs::write_if`]'s promise.
    fn write_if_guarantee(&self) -> WriteIfGuarantee;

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
        for entry in entries.flatten() {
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
        crate::atomic::replace(path, bytes, false).map_err(|e| VfsError::io(path, e))
    }

    /// Read, check, then [`NativeVfs::write_file`]'s temp file and rename,
    /// with the temp file and the directory flushed to the drive, so the new
    /// bytes survive a power cut.
    fn write_if(
        &self,
        path: &Path,
        bytes: &[u8],
        expect: Expect<'_>,
    ) -> Result<WriteOutcome, VfsError> {
        let current = crate::write_if::read_current(self, path)?;
        match check(current.as_deref(), bytes, expect) {
            Step::Done(outcome) => Ok(outcome),
            Step::Write => {
                crate::atomic::replace(path, bytes, true).map_err(|e| VfsError::io(path, e))?;
                Ok(WriteOutcome::Written { etag: etag(bytes) })
            }
        }
    }

    /// Another process can write between the check and the rename; the
    /// rename itself is atomic.
    fn write_if_guarantee(&self) -> WriteIfGuarantee {
        WriteIfGuarantee::CheckThenReplace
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
        // The occupied-destination refusal is the contract's, not the
        // platform's: POSIX would replace a file here and Windows would error,
        // and the seam has to give one answer on both. `symlink_metadata`, so
        // a destination that is a link counts as occupied — the link, not its
        // target, is what a rename onto it would clobber.
        if let Ok(meta) = std::fs::symlink_metadata(to) {
            let what = if meta.is_dir() {
                "a directory"
            } else {
                "a file"
            };
            return Err(in_the_way(to, what));
        }
        std::fs::rename(from, to).map_err(|e| VfsError::io(from, e))
    }

    fn remove(&self, path: &Path) -> Result<(), VfsError> {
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
///
/// It has no symlinks, so it keeps the trait's lexical [`Vfs::canonicalize`]:
/// there is nothing here for a resolver to see through, and inventing one would
/// let a test pass on a filesystem property no real tree has.
///
/// # Modification times
///
/// Every write stamps the file with the next tick of a counter that starts at
/// 1 ms and goes up by 1 ms per write, so a rewrite always reads as changed,
/// even at the same size, and in whole milliseconds too.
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
        if inner.dirs.contains(&path) {
            return Err(in_the_way(&path, "a directory"));
        }
        match path.parent() {
            Some(parent) if inner.dirs.contains(parent) => {}
            _ => return Err(missing(&path)),
        }
        // Rewriting a file keeps its mode, as an `fs::write` over an existing
        // file does.
        let executable = inner.files.get(&path).is_some_and(|f| f.executable);
        let modified_ns = Some(self.next_tick());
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
            None if inner.dirs.contains(&path) => Ok(Metadata::dir_ns(None)),
            None => Err(missing(&path)),
        }
    }

    fn read_file(&self, path: &Path) -> Result<Vec<u8>, VfsError> {
        let path = normalize(path);
        let inner = self.tree();
        match inner.files.get(&path) {
            Some(file) => Ok(file.bytes.clone()),
            None if inner.dirs.contains(&path) => Err(in_the_way(&path, "a directory")),
            None => Err(missing(&path)),
        }
    }

    fn read_dir(&self, path: &Path) -> Result<Vec<DirEntry>, VfsError> {
        let dir = normalize(path);
        let inner = self.tree();
        if !inner.dirs.contains(&dir) {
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
        if inner.dirs.contains(&path) {
            return Err(in_the_way(&path, "a directory"));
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
            if ancestor.as_os_str().is_empty() {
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
        inner.dirs.contains(&path) || inner.files.contains_key(&path)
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
        let from = normalize(from);
        let to = normalize(to);
        let mut inner = self.tree();

        let moving_file = inner.files.contains_key(&from);
        if !moving_file && !inner.dirs.contains(&from) {
            return Err(missing(&from));
        }
        if inner.files.contains_key(&to) {
            return Err(in_the_way(&to, "a file"));
        }
        if inner.dirs.contains(&to) {
            return Err(in_the_way(&to, "a directory"));
        }
        match to.parent() {
            Some(parent) if inner.dirs.contains(parent) => {}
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

    fn remove(&self, path: &Path) -> Result<(), VfsError> {
        let path = normalize(path);
        let mut inner = self.tree();
        if inner.files.remove(&path).is_some() {
            return Ok(());
        }
        if !inner.dirs.contains(&path) {
            return Err(missing(&path));
        }
        inner.dirs.retain(|d| !d.starts_with(&path));
        inner.files.retain(|f, _| !f.starts_with(&path));
        Ok(())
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
/// # The captured bytes
///
/// [`PreviewVfs::into_writes`] hands back exactly what would have landed, per
/// path. Nothing in the publish path consumes it today — a
/// a caller may only want the plan.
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
    dirs: BTreeSet<PathBuf>,
    files: BTreeMap<PathBuf, PreviewWrite>,
    /// Bytes a rename relocated, at their post-rename paths. A separate map
    /// from `files` so [`PreviewVfs::into_writes`] stays what its name says:
    /// a renamed file was moved by the run, not written by it, and reporting
    /// it as a write would double-count what `ops` already carries.
    moved: BTreeMap<PathBuf, PreviewWrite>,
    /// Execute-bit changes to files this overlay did *not* write. The
    /// chmod-only path is a real publish outcome, and a later read has to see
    /// it without the file underneath being touched.
    modes: BTreeMap<PathBuf, bool>,
    /// Roots a remove — or the outbound half of a rename — took away.
    /// Tombstones over the tree underneath: a path at or below one is gone
    /// from the merged view unless an overlay map re-created it afterwards,
    /// which is why every consultation checks the maps before this set.
    removed: BTreeSet<PathBuf>,
    /// Every rename and remove, in call order — the half of the plan that is
    /// operations rather than bytes.
    ops: Vec<PlannedOp>,
}

impl Overlay {
    /// Is this path at or below a tombstoned root? `true` means "gone
    /// *underneath*", not "gone" — the overlay maps outrank it, and callers
    /// consult them first.
    fn suppressed(&self, path: &Path) -> bool {
        path.ancestors().any(|a| self.removed.contains(a))
    }

    /// Drops every overlay entry at or under `root` — what both mutations do
    /// to the space they vacate, so a stale capture cannot shadow the
    /// tombstone that replaces it.
    fn vacate(&mut self, root: &Path) {
        self.files.retain(|p, _| !p.starts_with(root));
        self.moved.retain(|p, _| !p.starts_with(root));
        self.modes.retain(|p, _| !p.starts_with(root));
        self.dirs.retain(|p| !p.starts_with(root));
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
    /// renames and removals are [`PreviewVfs::operations`]' to report, and a
    /// write the run itself later renamed away or removed reports where the
    /// merged view says it ended up, not where it briefly was.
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

    /// Is this a directory in the merged view?
    ///
    /// [`Vfs`] has no `is_dir`, so a successful listing stands in for one —
    /// which is exactly the question a write has to answer about its parent.
    fn is_dir(&self, path: &Path) -> bool {
        {
            let overlay = self.overlay.borrow();
            if overlay.dirs.contains(path) {
                return true;
            }
            if overlay.suppressed(path) {
                return false;
            }
        }
        self.under.read_dir(path).is_ok()
    }

    /// Is this a file in the merged view? A path that exists and cannot be
    /// listed.
    fn is_file(&self, path: &Path) -> bool {
        {
            let overlay = self.overlay.borrow();
            if overlay.files.contains_key(path) || overlay.moved.contains_key(path) {
                return true;
            }
            if overlay.suppressed(path) {
                return false;
            }
        }
        self.under.exists(path) && self.under.read_dir(path).is_err()
    }

    /// Reads a subtree out of the merged view — every directory, and every
    /// file's bytes and bit, relative to `root`. What a rename has to take
    /// with it, gathered *before* the tombstone lands and makes these paths
    /// unreadable.
    fn collect(
        &self,
        root: &Path,
        relative: &Path,
        dirs: &mut Vec<PathBuf>,
        files: &mut Vec<(PathBuf, PreviewWrite)>,
    ) -> Result<(), VfsError> {
        for entry in self.read_dir(&root.join(relative))? {
            let rel = relative.join(&entry.name);
            if entry.is_dir {
                dirs.push(rel.clone());
                self.collect(root, &rel, dirs, files)?;
            } else {
                let path = root.join(&rel);
                files.push((
                    rel,
                    PreviewWrite {
                        bytes: self.read_file(&path)?,
                        executable: self.is_executable(&path),
                    },
                ));
            }
        }
        Ok(())
    }
}

impl Vfs for PreviewVfs<'_> {
    /// What the overlay wrote or moved reports its captured size and no
    /// time: it was never written anywhere that keeps one.
    fn metadata(&self, path: &Path) -> Result<Metadata, VfsError> {
        let path = normalize(path);
        {
            let overlay = self.overlay.borrow();
            if let Some(file) = overlay
                .files
                .get(&path)
                .or_else(|| overlay.moved.get(&path))
            {
                return Ok(Metadata::file_ns(file.bytes.len() as u64, None));
            }
            if overlay.dirs.contains(&path) {
                return Ok(Metadata::dir_ns(None));
            }
            if overlay.suppressed(&path) {
                return Err(missing(&path));
            }
        }
        self.under.metadata(&path)
    }

    fn read_file(&self, path: &Path) -> Result<Vec<u8>, VfsError> {
        let path = normalize(path);
        {
            let overlay = self.overlay.borrow();
            if let Some(file) = overlay
                .files
                .get(&path)
                .or_else(|| overlay.moved.get(&path))
            {
                return Ok(file.bytes.clone());
            }
            if overlay.suppressed(&path) {
                return Err(missing(&path));
            }
        }
        self.under.read_file(&path)
    }

    fn read_dir(&self, path: &Path) -> Result<Vec<DirEntry>, VfsError> {
        let dir = normalize(path);
        let overlay = self.overlay.borrow();
        // A name written here shadows the same name underneath, which is what
        // makes the merged listing agree with the merged reads.
        let mut names: BTreeMap<String, bool> = BTreeMap::new();
        if overlay.suppressed(&dir) {
            // Gone underneath: it lists only if the overlay re-created it,
            // and then it lists only what the overlay holds.
            if !overlay.dirs.contains(&dir) {
                return Err(missing(&dir));
            }
        } else {
            match self.under.read_dir(&dir) {
                Ok(entries) => {
                    for entry in entries {
                        // A tombstoned child is out of the merged view; one
                        // the run re-created comes back in the overlay passes.
                        if !overlay.suppressed(&dir.join(&entry.name)) {
                            names.insert(entry.name, entry.is_dir);
                        }
                    }
                }
                // Unreadable underneath is only an error if this overlay has
                // not created the directory itself.
                Err(e) if !overlay.dirs.contains(&dir) => return Err(e),
                Err(_) => {}
            }
        }
        let child_of = |p: &&PathBuf| p.parent() == Some(dir.as_path());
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
        if self.is_dir(&path) {
            return Err(in_the_way(&path, "a directory"));
        }
        match path.parent() {
            Some(parent) if self.is_dir(parent) => {}
            _ => return Err(missing(&path)),
        }
        // A rewrite preserves the mode, as `fs::write` over an existing file
        // does — including when the file it is rewriting is underneath.
        let executable = self.is_executable(&path);
        self.overlay.borrow_mut().files.insert(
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
            if ancestor.as_os_str().is_empty() {
                continue;
            }
            if self.is_file(ancestor) {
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
        {
            let overlay = self.overlay.borrow();
            if overlay.files.contains_key(&path)
                || overlay.moved.contains_key(&path)
                || overlay.dirs.contains(&path)
            {
                return true;
            }
            if overlay.suppressed(&path) {
                return false;
            }
        }
        self.under.exists(&path)
    }

    fn is_executable(&self, path: &Path) -> bool {
        let path = normalize(path);
        let here = {
            let overlay = self.overlay.borrow();
            match overlay
                .files
                .get(&path)
                .or_else(|| overlay.moved.get(&path))
            {
                Some(file) => Some(file.executable),
                // Gone is not executable — asking underneath would answer for
                // a file the merged view no longer has.
                None if overlay.suppressed(&path) => Some(false),
                None => overlay.modes.get(&path).copied(),
            }
        };
        here.unwrap_or_else(|| self.under.is_executable(&path))
    }

    fn set_executable(&self, path: &Path, yes: bool) -> Result<(), VfsError> {
        let path = normalize(path);
        // Asked before the mutable borrow, because the filesystem underneath
        // must not be consulted while this overlay is held open.
        let exists_underneath = self.under.exists(&path);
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
        if overlay.suppressed(&path) || !exists_underneath {
            return Err(missing(&path));
        }
        overlay.modes.insert(path, yes);
        Ok(())
    }

    /// Captured, not performed: the merged view moves, the plan records it,
    /// and the tree underneath never learns. The preconditions are the same
    /// ones the real implementations enforce, asked of the merged view, so a
    /// dry run refuses exactly where a real run would.
    fn rename(&self, from: &Path, to: &Path) -> Result<(), VfsError> {
        let from = normalize(from);
        let to = normalize(to);
        if !self.exists(&from) {
            return Err(missing(&from));
        }
        if self.exists(&to) {
            let what = if self.is_dir(&to) {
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

        if self.is_dir(&from) {
            if to.starts_with(&from) {
                return Err(into_itself(&from));
            }
            // Materialised out of the merged view before the overlay changes:
            // once the tombstone lands, these paths read as gone.
            let mut dirs = Vec::new();
            let mut files = Vec::new();
            self.collect(&from, Path::new(""), &mut dirs, &mut files)?;
            let mut overlay = self.overlay.borrow_mut();
            overlay.vacate(&from);
            overlay.removed.insert(from.clone());
            overlay.dirs.insert(to.clone());
            for rel in dirs {
                overlay.dirs.insert(to.join(rel));
            }
            for (rel, write) in files {
                overlay.moved.insert(to.join(rel), write);
            }
            overlay.ops.push(PlannedOp::Rename { from, to });
        } else {
            let write = PreviewWrite {
                bytes: self.read_file(&from)?,
                executable: self.is_executable(&from),
            };
            let mut overlay = self.overlay.borrow_mut();
            overlay.vacate(&from);
            overlay.removed.insert(from.clone());
            overlay.moved.insert(to.clone(), write);
            overlay.ops.push(PlannedOp::Rename { from, to });
        }
        Ok(())
    }

    /// Captured, not performed — a tombstone over the merged view and a line
    /// in the plan.
    fn remove(&self, path: &Path) -> Result<(), VfsError> {
        let path = normalize(path);
        if !self.exists(&path) {
            return Err(missing(&path));
        }
        let mut overlay = self.overlay.borrow_mut();
        overlay.vacate(&path);
        overlay.removed.insert(path.clone());
        overlay.ops.push(PlannedOp::Remove { path });
        Ok(())
    }

    /// Answered like [`PreviewVfs::canonicalize`] — from the tree underneath,
    /// with the path as written — except where the overlay has spoken: what a
    /// preview writes or moves is bytes, never a link, and what it tombstoned
    /// has nothing left to be one. The overlay is keyed by normalised spelling.
    fn is_symlink(&self, path: &Path) -> bool {
        {
            let key = normalize(path);
            let overlay = self.overlay.borrow();
            if overlay.files.contains_key(&key)
                || overlay.moved.contains_key(&key)
                || overlay.dirs.contains(&key)
                || overlay.suppressed(&key)
            {
                return false;
            }
        }
        self.under.is_symlink(path)
    }

    /// Asked of the tree underneath, always.
    ///
    /// The overlay holds bytes, not links, and nothing it invents is on disk to
    /// resolve — so a directory this preview created answers "not there", and
    /// the caller walks up to an ancestor that is. That is what makes a dry
    /// run's containment check the same check a real run performs: both are
    /// asking the one filesystem that has links in it.
    fn canonicalize(&self, path: &Path) -> Result<PathBuf, VfsError> {
        self.under.canonicalize(path)
    }

    /// The links are underneath, so whether they can be seen is decided there.
    fn sees_links(&self) -> bool {
        self.under.sees_links()
    }

    /// Asked of the tree underneath, like [`PreviewVfs::canonicalize`].
    fn read_link(&self, path: &Path) -> Result<PathBuf, VfsError> {
        self.under.read_link(path)
    }
}

/// Resolves `.` and `..` lexically so two spellings of one path are one key.
///
/// Purely lexical: it folds the segments and asks the filesystem nothing, which
/// is also why it is the default [`Vfs::canonicalize`] rather than an answer a
/// host can rely on to see through a link. Public so a host that overrides
/// `canonicalize` only some of the time can fall back to the same answer.
pub fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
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

fn in_the_way(path: &Path, what: &str) -> VfsError {
    VfsError::io(
        path,
        io::Error::new(
            io::ErrorKind::AlreadyExists,
            format!("{what} is already there"),
        ),
    )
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
}
