//! Atomic write, sha256 etag, and compare-and-swap.
//!
//! A plain `fs::write` has two problems that this crate fixes.
//!
//! **Torn files.** `fs::write` truncates and then writes. A reader (an
//! editor, a file watcher, another process) that opens the file in between
//! sees a truncated file. A crash in between leaves a truncated file on disk.
//! The fix is the standard one. Write a temp file in the same directory,
//! because `rename` is only atomic within a filesystem. Fsync it, so the bytes
//! are on disk before the name points at them. Rename it. Then fsync the
//! directory, best effort, so the rename itself survives a power cut. Windows
//! cannot open a directory as a file, so it skips the directory fsync.
//!
//! **Lost updates.** When a person and a program edit the same file, a
//! program that writes without checking discards whatever the person typed
//! since the program read it. [`write_cas`] takes the etag the caller read
//! and refuses the write if the file changed:
//!
//! | on disk | etag supplied | result |
//! |---|---|---|
//! | exists | matches | write |
//! | exists | differs | `Conflict` |
//! | exists | none | `ExistsWithoutEtag` — "send its etag to overwrite" |
//! | absent | none | create |
//! | absent | some | create (the file was deleted since it was read) |
//! | unreadable | any | `Io` — never treated as absent |
//!
//! The third row matters most. No etag on an existing file is a blind write,
//! and blind writes lose edits.
//!
//! The writes themselves are [`vfs_seam::NativeVfs`]'s. Temp files are named
//! `.vfs-seam-<12 hex>.tmp` in the target's directory. A failed write
//! removes its temp file. One that cannot be removed stays, and the error is
//! still the one that failed the write.
//!
//! **Stability.** Each public item's docs say "stable in 0.x": it is not
//! expected to change. The crate stays on 0.x for now, so a breaking change,
//! if one is ever needed, ships as a new 0.x minor release, not 1.0.

#![forbid(unsafe_code)]
#![warn(missing_docs, clippy::missing_errors_doc, clippy::missing_panics_doc)]

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use vfs_seam::{Expect, NativeVfs, Vfs, VfsError, WriteOutcome};

/// Runs the README's code blocks as doc-tests.
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
struct ReadmeDoctests;

/// Why a write did not happen.
///
/// New variants may be added in a minor release, so a `match` needs a
/// wildcard arm.
///
/// Each `path` field is the exact path given. The `Display` text shows it
/// with [`Path::display`], which is lossy for a path that is not UTF-8.
///
/// **Stability:** stable in 0.x. The three variants and their fields are
/// not expected to change; new variants may be added.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum WriteError {
    /// The file's current etag differs from the one the caller sent: it
    /// changed on disk since it was read. Nothing was written.
    #[error("{} changed on disk since it was read", path.display())]
    Conflict {
        /// The target path, as given.
        path: PathBuf,
    },
    /// The file exists but the caller sent no etag, so the write would be a
    /// blind overwrite. Nothing was written.
    #[error("{} exists — send its etag to overwrite", path.display())]
    ExistsWithoutEtag {
        /// The target path, as given.
        path: PathBuf,
    },
    /// Other programs changed the file more than once during the write, and one
    /// of the texts could not be put back. It is in `kept`, and nothing deletes
    /// it there: show it to the person, or merge it. Read `path` again to see
    /// which text it has.
    #[error(
        "{} was changed by other programs during the write, and one of the texts is now in {}",
        path.display(),
        kept.display()
    )]
    Kept {
        /// The target path, as given.
        path: PathBuf,
        /// The file that holds the text.
        kept: PathBuf,
    },
    /// A filesystem call failed: reading the existing file, creating the
    /// parent directory, creating the temp file (including when all 65 temp
    /// names are taken), writing it, setting its permissions, syncing it, or
    /// the rename.
    #[error("io error writing {}: {source}", path.display())]
    Io {
        /// The target path, as given.
        path: PathBuf,
        /// The underlying error.
        #[source]
        source: std::io::Error,
    },
}

/// Why a read did not happen.
///
/// The `Display` text shows the path with [`Path::display`], which is lossy
/// for a path that is not UTF-8.
///
/// **Stability:** stable in 0.x. The field is not expected to change.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
#[error("io error reading {}: {source}", path.display())]
pub struct ReadError {
    /// The path that was read, as given.
    pub path: PathBuf,
    /// The underlying error.
    #[source]
    pub source: io::Error,
}

/// The etag of some bytes: lowercase hex sha256.
///
/// **Stability:** stable in 0.x. The etag format will not change.
///
/// ```
/// assert_eq!(
///     etag_write::etag(b"abc"),
///     "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
/// );
/// ```
#[must_use]
pub fn etag(bytes: &[u8]) -> String {
    vfs_seam::etag(bytes)
}

/// The etag of a file, or `None` when it does not exist.
///
/// **Stability:** stable in 0.x.
///
/// # Errors
///
/// [`ReadError`] for any read error other than `NotFound`, such as
/// permission denied. It carries the path. An unreadable file is never
/// reported as absent.
///
/// # Examples
///
/// ```
/// use etag_write::{etag, etag_of_file};
///
/// let dir = tempfile::tempdir()?;
/// let path = dir.path().join("a.txt");
/// assert_eq!(etag_of_file(&path)?, None);
///
/// std::fs::write(&path, b"hello")?;
/// assert_eq!(etag_of_file(&path)?, Some(etag(b"hello")));
/// # Ok::<(), Box<dyn std::error::Error>>(())
/// ```
pub fn etag_of_file(path: &Path) -> Result<Option<String>, ReadError> {
    let bytes = read_or_none(path).map_err(|source| ReadError {
        path: path.to_path_buf(),
        source,
    })?;
    Ok(bytes.map(|b| etag(&b)))
}

/// The file's bytes, or `None` if it does not exist.
fn read_or_none(path: &Path) -> io::Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// Write `content` to `path` atomically. Creates parent directories.
///
/// **Stability:** stable in 0.x.
///
/// # Permissions
///
/// Overwriting a file keeps its permissions: the Unix `0o777` mode bits, or
/// the read-only flag on Windows. The setuid, setgid and sticky bits are
/// dropped. Owner and group are not copied: the new file belongs to the
/// writing process. A new file gets the platform default, which on Unix is
/// `0o666` less the process umask. On Unix an overwrite creates the temp file
/// with the kept mode, so the new content is never more widely readable than
/// the old file while it is written.
///
/// A symlink at `path` is replaced by a regular file, not written through.
/// The new file takes the permissions of the file the link pointed to.
///
/// A target that is not a regular file, or whose metadata cannot be read, has
/// no permissions to keep, so the write uses a new file's. A dangling symlink
/// is such a target.
///
/// # Errors
///
/// [`WriteError::Io`] when the parent directory cannot be created; the temp
/// file cannot be created (including when all 65 temp names are taken),
/// written, given the old file's permissions or synced; or the rename fails.
/// The temp file is removed on every failure, unless removing it fails too.
/// Parent directories created before the failure stay.
///
/// # Examples
///
/// ```
/// let dir = tempfile::tempdir()?;
/// let path = dir.path().join("config/settings.json");
///
/// etag_write::write_atomic(&path, br#"{"theme":"dark"}"#)?;
/// assert_eq!(std::fs::read(&path)?, br#"{"theme":"dark"}"#);
/// # Ok::<(), Box<dyn std::error::Error>>(())
/// ```
pub fn write_atomic(path: &Path, content: &[u8]) -> Result<(), WriteError> {
    write_atomic_opts(path, content, &AtomicWriteOptions::default())
}

/// How [`write_atomic_opts`] writes a file. The default is [`write_atomic`]'s
/// behaviour.
///
/// **Stability:** stable in 0.x. New fields may be added, so build it with
/// [`AtomicWriteOptions::default`] and the setters.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct AtomicWriteOptions {
    /// Exact Unix permission bits of the written file, applied whatever the
    /// umask and whatever the old file's mode. Only the `0o777` bits are used:
    /// setuid, setgid and sticky are dropped without an error, so `0o4755`
    /// gives `0o755`. `None` keeps the old file's bits, or gives a new file
    /// `0o666` less the umask. Ignored off Unix.
    pub mode: Option<u32>,
}

impl AtomicWriteOptions {
    /// Sets [`mode`](Self::mode).
    #[must_use]
    pub fn mode(mut self, mode: u32) -> Self {
        self.mode = Some(mode);
        self
    }
}

/// [`write_atomic`] with options: with [`AtomicWriteOptions::mode`] set, the
/// file gets exactly that mode's `0o777` bits. The TypeScript `atomicWrite`'s
/// `mode` option also sets setuid, setgid and sticky; this one drops them. The
/// temp file is created with that mode, so the new content is never more widely
/// readable than the mode allows.
///
/// **Stability:** stable in 0.x.
///
/// # Errors
///
/// As [`write_atomic`].
///
/// # Examples
///
/// ```
/// use etag_write::{AtomicWriteOptions, write_atomic_opts};
///
/// let dir = tempfile::tempdir()?;
/// let path = dir.path().join("record.json");
/// write_atomic_opts(&path, b"{}", &AtomicWriteOptions::default().mode(0o600))?;
/// # #[cfg(unix)]
/// # {
/// use std::os::unix::fs::PermissionsExt;
/// assert_eq!(std::fs::metadata(&path)?.permissions().mode() & 0o777, 0o600);
/// # }
/// # Ok::<(), Box<dyn std::error::Error>>(())
/// ```
pub fn write_atomic_opts(
    path: &Path,
    content: &[u8],
    opts: &AtomicWriteOptions,
) -> Result<(), WriteError> {
    create_parent(path)?;
    NativeVfs
        .write_durable(path, content, opts.mode)
        .map_err(|e| write_error(path, e))
}

/// Creates `path`'s directory, which `vfs-seam` expects to be there.
fn create_parent(path: &Path) -> Result<(), WriteError> {
    // A bare name has the empty path as its parent, which is fine here.
    fs::create_dir_all(path.parent().unwrap_or(Path::new(""))).map_err(|source| WriteError::Io {
        path: path.to_path_buf(),
        source,
    })
}

fn write_error(path: &Path, e: VfsError) -> WriteError {
    let path = path.to_path_buf();
    if let Some(kept) = e.kept() {
        let kept = kept.to_path_buf();
        return WriteError::Kept { path, kept };
    }
    WriteError::Io {
        path,
        source: e.into_io_error(),
    }
}

/// Writes only if what is at `path` matches `expect`, with the parent
/// directory created first.
fn write_if(path: &Path, content: &[u8], expect: Expect<'_>) -> Result<WriteOutcome, WriteError> {
    create_parent(path)?;
    NativeVfs
        .write_if(path, content, expect)
        .map_err(|e| write_error(path, e))
}

/// Atomic write behind a compare-and-swap. Returns the new etag.
///
/// **Stability:** stable in 0.x, including the rules in the crate docs.
///
/// Content that is already there is left alone, so its mtime does not change.
///
/// # A save by another program at the same moment
///
/// Where the disk can swap two files (the usual disks of Linux,
/// macOS and Windows), the new file is swapped in and what came out is checked
/// again. If another program saved in between, its text goes back to `path`
/// and the result is [`WriteError::Conflict`]. For that moment other programs
/// see the new content.
///
/// On a disk that cannot (a network drive, FAT), the file is checked right
/// before the rename, and a save between the two is lost.
/// `vfs_seam::Vfs::write_if_guarantee_at` tells which one a directory gets.
///
/// It is not a lock against other programs. When they save twice in that same
/// moment, one text can have no place to go back to. The result is then
/// [`WriteError::Kept`], which names the file that text is in.
///
/// # Errors
///
/// - [`WriteError::Conflict`] when the file exists and its etag is not
///   `expected_etag`.
/// - [`WriteError::ExistsWithoutEtag`] when the file exists and
///   `expected_etag` is `None`.
/// - [`WriteError::Kept`] when other programs changed the file more than once
///   during the write.
/// - [`WriteError::Io`] when the existing file cannot be read, or the write
///   fails as in [`write_atomic`].
///
/// # Examples
///
/// ```
/// use etag_write::{WriteError, write_cas};
///
/// let dir = tempfile::tempdir()?;
/// let path = dir.path().join("note.md");
///
/// // No etag and no file: create it.
/// let v1 = write_cas(&path, b"v1", None)?;
/// // The etag from the last read: the write goes through.
/// write_cas(&path, b"v2", Some(&v1))?;
///
/// // A stale etag is refused, and so is a blind overwrite.
/// let stale = write_cas(&path, b"v3", Some(&v1)).unwrap_err();
/// assert!(matches!(stale, WriteError::Conflict { .. }));
/// let blind = write_cas(&path, b"v3", None).unwrap_err();
/// assert!(matches!(blind, WriteError::ExistsWithoutEtag { .. }));
///
/// assert_eq!(std::fs::read(&path)?, b"v2");
/// # Ok::<(), Box<dyn std::error::Error>>(())
/// ```
pub fn write_cas(
    path: &Path,
    content: &[u8],
    expected_etag: Option<&str>,
) -> Result<String, WriteError> {
    let outcome = match expected_etag {
        None => match write_if(path, content, Expect::Absent)? {
            WriteOutcome::Conflict { .. } => {
                return Err(WriteError::ExistsWithoutEtag {
                    path: path.to_path_buf(),
                });
            }
            outcome => outcome,
        },
        Some(tag) => match write_if(path, content, Expect::Etag(tag))? {
            // Deleted since it was read: create it again.
            WriteOutcome::Conflict { current: None } => write_if(path, content, Expect::Absent)?,
            outcome => outcome,
        },
    };
    match outcome {
        WriteOutcome::Written { etag } | WriteOutcome::Unchanged { etag } => Ok(etag),
        WriteOutcome::Conflict { .. } => Err(WriteError::Conflict {
            path: path.to_path_buf(),
        }),
    }
}

/// Write only if the content differs. Returns whether it wrote.
///
/// **Stability:** stable in 0.x.
///
/// A no-op write still changes the mtime, which wakes every file watcher
/// and invalidates every mtime-keyed cache.
///
/// # Errors
///
/// [`WriteError::Io`] when the existing file cannot be read (it is never
/// treated as absent and replaced), or the write fails as in
/// [`write_atomic`].
///
/// # Examples
///
/// ```
/// use etag_write::write_if_changed;
///
/// let dir = tempfile::tempdir()?;
/// let path = dir.path().join("index.html");
///
/// assert!(write_if_changed(&path, b"<p>hi</p>")?); // created
/// assert!(!write_if_changed(&path, b"<p>hi</p>")?); // same bytes: untouched
/// assert!(write_if_changed(&path, b"<p>bye</p>")?); // changed
/// # Ok::<(), Box<dyn std::error::Error>>(())
/// ```
pub fn write_if_changed(path: &Path, content: &[u8]) -> Result<bool, WriteError> {
    let outcome = write_if(path, content, Expect::Any)?;
    Ok(matches!(outcome, WriteOutcome::Written { .. }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn etag_is_hex_sha256() {
        assert_eq!(
            etag(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn atomic_write_creates_parents_and_leaves_no_temp_files() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("a/b/c.md");
        write_atomic(&p, b"hello").unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"hello");
        assert_eq!(names_in(p.parent().unwrap()), vec!["c.md".to_string()]);
    }

    #[test]
    fn atomic_write_overwrites_in_place() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("x.md");
        write_atomic(&p, b"one").unwrap();
        write_atomic(&p, b"two").unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"two");
    }

    #[cfg(unix)]
    #[test]
    fn an_overwrite_keeps_the_old_file_mode() {
        let d = tempfile::tempdir().unwrap();
        for want in [0o600, 0o755, 0o640] {
            let p = d.path().join(format!("x-{want:o}"));
            fs::write(&p, b"old").unwrap();
            set_mode(&p, want);

            write_atomic(&p, b"new").unwrap();
            assert_eq!(mode_of(&p), want, "write_atomic");

            write_cas(&p, b"newer", Some(&etag(b"new"))).unwrap();
            assert_eq!(mode_of(&p), want, "write_cas");
            assert_eq!(fs::read(&p).unwrap(), b"newer");
        }
    }

    /// An explicit mode wins over the old file's and over the umask, on a
    /// new file and on an overwrite.
    #[cfg(unix)]
    #[test]
    fn a_given_mode_is_the_exact_mode_new_or_overwritten() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("owner-only");
        let opts = AtomicWriteOptions::default().mode(0o600);
        write_atomic_opts(&p, b"one", &opts).unwrap();
        assert_eq!(mode_of(&p), 0o600, "new file");
        set_mode(&p, 0o644);
        write_atomic_opts(&p, b"two", &opts).unwrap();
        assert_eq!(mode_of(&p), 0o600, "overwrite");
        assert_eq!(fs::read(&p).unwrap(), b"two");
        write_atomic_opts(&p, b"three", &AtomicWriteOptions::default()).unwrap();
        assert_eq!(mode_of(&p), 0o600, "no mode keeps the old one");
    }

    /// Only the `0o777` bits of a given mode are used, new or overwritten.
    #[cfg(unix)]
    #[test]
    fn a_given_mode_drops_setuid_setgid_and_sticky() {
        let d = tempfile::tempdir().unwrap();
        for given in [0o4755, 0o2755, 0o1755, 0o7755] {
            let p = d.path().join(format!("x-{given:o}"));
            let opts = AtomicWriteOptions::default().mode(given);
            write_atomic_opts(&p, b"one", &opts).unwrap();
            assert_eq!(mode_of(&p), 0o755, "new file, {given:o}");
            set_mode(&p, 0o600);
            write_atomic_opts(&p, b"two", &opts).unwrap();
            assert_eq!(mode_of(&p), 0o755, "overwrite, {given:o}");
        }
    }

    /// The new file has a new owner, so setuid must not carry over.
    #[cfg(unix)]
    #[test]
    fn an_overwrite_drops_the_setuid_bit() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("tool");
        fs::write(&p, b"old").unwrap();
        set_mode(&p, 0o4755);
        assert_eq!(mode_of(&p), 0o4755, "setup: setuid did not stick");

        write_atomic(&p, b"new").unwrap();

        assert_eq!(mode_of(&p), 0o755);
    }

    #[test]
    fn cas_creates_when_absent_and_no_etag_is_sent() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("new.md");
        let tag = write_cas(&p, b"body", None).unwrap();
        assert_eq!(tag, etag(b"body"));
    }

    #[test]
    fn cas_rejects_a_blind_overwrite() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("x.md");
        write_atomic(&p, b"original").unwrap();
        let err = write_cas(&p, b"clobber", None).unwrap_err();
        assert!(matches!(err, WriteError::ExistsWithoutEtag { .. }));
        // The original really is untouched.
        assert_eq!(fs::read(&p).unwrap(), b"original");
    }

    #[test]
    fn cas_rejects_a_stale_etag_and_accepts_a_fresh_one() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("x.md");
        write_atomic(&p, b"v1").unwrap();
        let tag_v1 = etag(b"v1");

        // Somebody else edits the file…
        write_atomic(&p, b"v2-from-someone-else").unwrap();

        let err = write_cas(&p, b"v2-from-us", Some(&tag_v1)).unwrap_err();
        assert!(matches!(err, WriteError::Conflict { .. }));
        assert_eq!(fs::read(&p).unwrap(), b"v2-from-someone-else");

        // Re-read, then write: accepted.
        let fresh = etag_of_file(&p).unwrap().unwrap();
        let tag = write_cas(&p, b"v3", Some(&fresh)).unwrap();
        assert_eq!(tag, etag(b"v3"));
    }

    #[test]
    fn cas_creates_when_the_file_was_deleted_under_us() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("x.md");
        write_cas(&p, b"body", Some("stale-etag-for-a-file-that-is-gone")).unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"body");
    }

    /// The file's mode, special bits included.
    #[cfg(unix)]
    fn mode_of(p: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        fs::metadata(p).unwrap().permissions().mode() & 0o7777
    }

    #[cfg(unix)]
    fn set_mode(p: &Path, mode: u32) {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(p, fs::Permissions::from_mode(mode)).unwrap();
    }

    /// The names in `dir`, sorted.
    fn names_in(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .filter_map(Result::ok)
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[cfg(unix)]
    #[test]
    fn a_new_file_gets_the_same_mode_as_fs_write() {
        let d = tempfile::tempdir().unwrap();
        let ours = d.path().join("ours");
        let theirs = d.path().join("theirs");
        write_atomic(&ours, b"x").unwrap();
        fs::write(&theirs, b"x").unwrap();
        assert_eq!(mode_of(&ours), mode_of(&theirs));
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_at_the_target_is_replaced_not_written_through() {
        let d = tempfile::tempdir().unwrap();
        let real = d.path().join("real");
        let link = d.path().join("link");
        fs::write(&real, b"real").unwrap();
        set_mode(&real, 0o600);
        std::os::unix::fs::symlink(&real, &link).unwrap();

        write_atomic(&link, b"new").unwrap();

        assert_eq!(mode_of(&link), 0o600, "takes the mode of the link's target");

        assert!(
            !fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert_eq!(fs::read(&link).unwrap(), b"new");
        assert_eq!(fs::read(&real).unwrap(), b"real");
    }

    /// A dangling link has no file whose mode the new one could take.
    #[cfg(unix)]
    #[test]
    fn a_dangling_symlink_is_replaced_and_gets_a_new_files_mode() {
        let d = tempfile::tempdir().unwrap();
        let link = d.path().join("link");
        let plain = d.path().join("plain");
        std::os::unix::fs::symlink("nowhere", &link).unwrap();
        fs::write(&plain, b"x").unwrap();

        write_atomic(&link, b"new").unwrap();

        assert!(fs::symlink_metadata(&link).unwrap().is_file());
        assert_eq!(fs::read(&link).unwrap(), b"new");
        assert_eq!(mode_of(&link), mode_of(&plain));
        assert_eq!(names_in(d.path()), ["link", "plain"]);
    }

    /// Held by every test that reads or changes the working directory,
    /// which is process-wide. All other tests use absolute paths.
    static CWD: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// Moves into a directory and moves back when dropped, even if the
    /// test panics first. Holds [`CWD`] for as long as it lives.
    struct InDir {
        before: PathBuf,
        _lock: std::sync::MutexGuard<'static, ()>,
    }

    impl InDir {
        fn new(dir: &Path) -> Self {
            let lock = CWD
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let before = std::env::current_dir().unwrap();
            std::env::set_current_dir(dir).unwrap();
            Self {
                before,
                _lock: lock,
            }
        }
    }

    impl Drop for InDir {
        fn drop(&mut self) {
            let _ = std::env::set_current_dir(&self.before);
        }
    }

    #[test]
    fn a_bare_name_is_written_in_the_current_directory() {
        let d = tempfile::tempdir().unwrap();
        let in_dir = InDir::new(d.path());
        let result = write_atomic(Path::new("x.md"), b"hello");
        drop(in_dir);

        result.unwrap();
        assert_eq!(fs::read(d.path().join("x.md")).unwrap(), b"hello");
        assert_eq!(names_in(d.path()), vec!["x.md".to_string()]);
    }

    #[cfg(unix)]
    #[test]
    fn a_save_by_another_program_during_a_checked_write_is_never_lost() {
        // The other program saves as soon as it sees the temp file, which is
        // after the check. Whoever comes last, its text must be there.
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("x.md");
        let mut conflicts = 0;
        for round in 0..200 {
            let theirs = format!("theirs {round}");
            // `done` is set after our write, for a round in which it saw no temp file.
            let ready = std::sync::atomic::AtomicBool::new(false);
            let done = std::sync::atomic::AtomicBool::new(false);
            let ordering = std::sync::atomic::Ordering::SeqCst;
            write_atomic(&p, b"read").unwrap();
            std::thread::scope(|s| {
                s.spawn(|| {
                    let new = d.path().join("other");
                    fs::write(&new, &theirs).unwrap();
                    ready.store(true, ordering);
                    while names_in(d.path()).len() == 2 && !done.load(ordering) {}
                    fs::rename(&new, &p).unwrap();
                });
                let start = std::time::Instant::now();
                while !ready.load(ordering) {
                    assert!(start.elapsed().as_secs() < 60, "the other program is stuck");
                }
                let result = write_cas(&p, b"ours", Some(&etag(b"read")));
                done.store(true, ordering);
                match result {
                    Ok(_) => {}
                    Err(WriteError::Conflict { .. }) => conflicts += 1,
                    Err(e) => panic!("{e}"),
                }
            });
            assert_eq!(fs::read_to_string(&p).unwrap(), theirs);
            assert_eq!(names_in(d.path()), ["x.md"]);
        }
        // With one processor the other program may never get its moment.
        let processors = std::thread::available_parallelism().map_or(1, usize::from);
        assert!(
            conflicts > 0 || processors == 1,
            "no save came between the check and the write"
        );
    }

    #[test]
    fn cas_leaves_content_that_is_already_there_alone() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("x.md");
        let tag = write_cas(&p, b"same", None).unwrap();
        let before = fs::metadata(&p).unwrap().modified().unwrap();
        assert_eq!(write_cas(&p, b"same", Some(&tag)).unwrap(), tag);
        assert_eq!(fs::metadata(&p).unwrap().modified().unwrap(), before);
    }

    // Windows' limit on the whole path is close to this name alone.
    #[cfg(unix)]
    #[test]
    fn a_file_name_of_255_bytes_is_written() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("a".repeat(255));

        write_atomic(&p, b"hello").unwrap();

        assert_eq!(fs::read(&p).unwrap(), b"hello");
        assert_eq!(names_in(d.path()), vec!["a".repeat(255)]);
    }

    #[test]
    fn a_parent_that_is_a_file_is_an_io_error() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join("file"), b"not a directory").unwrap();

        let err = write_atomic(&d.path().join("file/x.md"), b"hello").unwrap_err();

        assert!(matches!(err, WriteError::Io { .. }), "got {err:?}");
        assert_eq!(fs::read(d.path().join("file")).unwrap(), b"not a directory");
    }

    /// A rename failure that a caller can cause by argument: renaming onto a
    /// directory, which the kernel refuses, empty or not. Shows end to end
    /// that `write_atomic` uses the guard.
    #[test]
    fn a_failed_rename_removes_the_temp_file() {
        let d = tempfile::tempdir().unwrap();
        let target = d.path().join("occupied");
        fs::create_dir(&target).unwrap();
        fs::write(target.join("child"), b"in the way").unwrap();

        let err = write_atomic(&target, b"hello").unwrap_err();
        assert!(matches!(err, WriteError::Io { .. }), "got {err:?}");

        assert_eq!(
            names_in(d.path()),
            vec!["occupied".to_string()],
            "temp file left behind"
        );
    }

    /// A mode-000 file `x.md` holding `hidden` in `dir`, or `None` when
    /// running as root, which reads through mode 000.
    #[cfg(unix)]
    fn unreadable_file(dir: &Path) -> Option<PathBuf> {
        let p = dir.join("x.md");
        fs::write(&p, b"hidden").unwrap();
        set_mode(&p, 0o000);
        if fs::read(&p).is_ok() {
            eprintln!("skipped: running as root, which reads through mode 000");
            return None;
        }
        Some(p)
    }

    /// Runs `write` against an unreadable file, then checks it failed with
    /// `Io` and left the file alone.
    #[cfg(unix)]
    fn assert_unreadable_file_is_kept(write: impl FnOnce(&Path) -> Result<(), WriteError>) {
        let d = tempfile::tempdir().unwrap();
        let Some(p) = unreadable_file(d.path()) else {
            return;
        };

        let err = write(&p).unwrap_err();

        set_mode(&p, 0o600);
        assert!(matches!(err, WriteError::Io { .. }), "got {err:?}");
        assert_eq!(fs::read(&p).unwrap(), b"hidden");
    }

    #[cfg(unix)]
    #[test]
    fn cas_refuses_to_overwrite_an_unreadable_file() {
        assert_unreadable_file_is_kept(|p| write_cas(p, b"blind", None).map(drop));
        assert_unreadable_file_is_kept(|p| write_cas(p, b"blind", Some("any-etag")).map(drop));
    }

    #[test]
    fn etag_of_file_is_none_for_a_missing_file() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(etag_of_file(&d.path().join("absent.md")).unwrap(), None);
    }

    #[cfg(unix)]
    #[test]
    fn etag_of_file_is_an_error_for_an_unreadable_file() {
        let d = tempfile::tempdir().unwrap();
        let Some(p) = unreadable_file(d.path()) else {
            return;
        };
        let got = etag_of_file(&p);
        set_mode(&p, 0o600);
        let err = got.unwrap_err();
        assert_eq!(err.source.kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(err.path, p);
    }

    #[test]
    fn read_error_carries_the_path_and_names_it_in_the_message() {
        let d = tempfile::tempdir().unwrap();
        // A directory is not a readable file, on every platform.
        let err = etag_of_file(d.path()).unwrap_err();
        assert_eq!(err.path, d.path());
        let msg = err.to_string();
        assert!(
            msg.starts_with(&format!("io error reading {}: ", d.path().display())),
            "got {msg}"
        );
        assert!(std::error::Error::source(&err).is_some());
    }

    #[test]
    fn write_error_messages_match_the_typescript_twin() {
        // packages/ts/etag-write pins the same wording; keep the two in step.
        let conflict = WriteError::Conflict {
            path: "x.md".into(),
        };
        assert_eq!(
            conflict.to_string(),
            "x.md changed on disk since it was read"
        );
        let exists = WriteError::ExistsWithoutEtag {
            path: "x.md".into(),
        };
        assert_eq!(
            exists.to_string(),
            "x.md exists — send its etag to overwrite"
        );
        let io_err = WriteError::Io {
            path: "x.md".into(),
            source: io::Error::other("boom"),
        };
        assert_eq!(io_err.to_string(), "io error writing x.md: boom");
        assert!(std::error::Error::source(&io_err).is_some());
    }

    #[cfg(unix)]
    #[test]
    fn write_if_changed_refuses_to_overwrite_an_unreadable_file() {
        assert_unreadable_file_is_kept(|p| write_if_changed(p, b"blind").map(drop));
    }

    #[test]
    fn write_if_changed_skips_identical_content() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("x.md");
        assert!(write_if_changed(&p, b"same").unwrap());
        let before = fs::metadata(&p).unwrap().modified().unwrap();
        assert!(!write_if_changed(&p, b"same").unwrap());
        assert_eq!(fs::metadata(&p).unwrap().modified().unwrap(), before);
        assert!(write_if_changed(&p, b"different").unwrap());
    }
}
