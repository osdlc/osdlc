//! The held lock: a file whose existence means "taken", whose content names the
//! holder, and which carries a random token so only the claim that wrote it
//! can touch, rewrite or release it.
//!
//! - Claim: the whole content, token included, is written to a temp file and
//!   hard-linked to the lock path. `link()` fails with `EEXIST` just as
//!   `O_EXCL` does, so one of several racing claimants wins, and the lock
//!   never exists empty or half written.
//! - Reading a held lock: only a regular file is a lock, and that is checked
//!   before the path is opened. For anything else a claim returns an error, and
//!   the token calls answer false.
//! - Takeover of a stale lock: the caller's rule judges a held lock. One it
//!   judges stale gets a marker, an empty file named from a hash of its
//!   content and created exclusively, so one reaper wins. The winner removes
//!   the lock only if it still reads as it did when it was judged, removes the
//!   marker, and claims again. A loser claims again too. A marker is its own
//!   file, so its mtime is when its reaper began: one older than
//!   [`MARKER_STALE`] is a dead reaper's, and the next claimant removes it.
//! - Release, touch and rewrite act only while the lock still holds this
//!   claim's token, so an owner whose lock was taken over never disturbs the
//!   taker's.
//!
//! Every file name and every comparison here is part of the protocol that
//! `@osdlc/file-lock` follows too: `packages/conformance/file-lock/SPEC.md`.

use std::ffi::OsString;
use std::fs::{self, File, FileTimes, Metadata};
use std::io::{self, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::Serialize;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

/// What a lock file holds: the fields its owner recorded, and the claim's
/// `token`. The fields are read back from disk unchecked.
pub type LockContent = Map<String, Value>;

/// A lock as found on disk.
#[derive(Debug, Clone, PartialEq)]
pub struct HeldLock {
    /// The parsed content, or `None` when the file is not a JSON object, or
    /// its `token` is not a string.
    pub content: Option<LockContent>,
    /// When the lock was last written or touched.
    pub modified: SystemTime,
    /// The file's text, with each byte sequence that is not UTF-8 read as
    /// U+FFFD. A takeover removes the lock only while it still reads exactly
    /// this, and was not touched since.
    pub raw: String,
}

impl HeldLock {
    /// The holder's token, when the content has one.
    pub fn token(&self) -> Option<&str> {
        self.content.as_ref()?.get("token")?.as_str()
    }
}

/// Judges a held lock: true when its holder is gone and the lock may be taken over.
pub trait StaleRule: Fn(&HeldLock) -> bool {}
impl<F: Fn(&HeldLock) -> bool> StaleRule for F {}

/// The outcome of [`claim_lock`].
#[derive(Debug, Clone, PartialEq)]
pub enum LockClaim {
    /// The lock is ours. The token touches, rewrites and releases it.
    Claimed {
        /// This claim's token, also written into the lock.
        token: String,
    },
    /// Someone else holds the lock. `holder` is the live holder, or `None`
    /// when the lock could not be settled: it kept changing, or it is stale
    /// and another claimant's takeover is still in progress. Try again
    /// shortly.
    Held {
        /// The live holder, when one was seen.
        holder: Option<HeldLock>,
    },
}

impl LockClaim {
    /// The token, when the lock was claimed.
    pub fn token(&self) -> Option<&str> {
        match self {
            LockClaim::Claimed { token } => Some(token),
            LockClaim::Held { .. } => None,
        }
    }
}

/// A takeover marker older than this belongs to a reaper that died
/// mid-takeover: a live one holds its marker for microseconds. Its age is its
/// mtime, the way a lock's is. The marker is a file of its own, created empty,
/// so its mtime is when its reaper began and never the lock's.
pub const MARKER_STALE: Duration = Duration::from_secs(10);

/// Claim attempts before giving up: enough for a few reapers racing over one
/// stale lock.
const CLAIM_ATTEMPTS: usize = 6;

/// `path` with `suffix` appended to its last component.
pub(crate) fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let mut name = OsString::from(path.as_os_str());
    name.push(suffix);
    PathBuf::from(name)
}

fn is_gone(err: &io::Error) -> bool {
    err.kind() == ErrorKind::NotFound
}

/// On Windows, a file that another process has open or is deleting: it cannot
/// be opened, created or deleted until that is done. Never true elsewhere.
fn is_busy(err: &io::Error) -> bool {
    // ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION,
    // ERROR_BUSY and ERROR_DELETE_PENDING.
    cfg!(windows) && matches!(err.raw_os_error(), Some(5 | 32 | 33 | 170 | 303))
}

/// Something other than a regular file is where a lock or a marker should be.
/// It is the inner error of an [`io::Error`] of the kind `InvalidInput`.
#[derive(Debug, thiserror::Error)]
#[error("not a lock file: {} is {what}", path.display())]
struct NotALock {
    path: PathBuf,
    what: &'static str,
}

/// True for an error that means "this is not your lock": it is gone, or what
/// is there is not a lock file at all.
fn is_not_ours(err: &io::Error) -> bool {
    is_gone(err) || err.get_ref().is_some_and(|inner| inner.is::<NotALock>())
}

/// `found`, the metadata of what is at `path`, when that is a regular file.
fn regular(path: &Path, found: Metadata) -> io::Result<Metadata> {
    let kind = found.file_type();
    if kind.is_file() {
        return Ok(found);
    }
    let what = if kind.is_symlink() {
        "a symlink"
    } else if kind.is_dir() {
        "a directory"
    } else {
        "not a regular file"
    };
    let path = path.to_path_buf();
    Err(io::Error::new(
        ErrorKind::InvalidInput,
        NotALock { path, what },
    ))
}

/// Parse a lock's text: a JSON object whose `token`, when present, is a string.
fn parse(raw: &str) -> Option<LockContent> {
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(raw) else {
        return None;
    };
    match map.get("token") {
        None | Some(Value::String(_)) => Some(map),
        Some(_) => None,
    }
}

/// A lock's file, open, with what it held when it was opened.
struct Opened {
    file: File,
    meta: Metadata,
    raw: String,
}

/// Opens the lock at `path` and reads it. Everything is from one open, so it
/// describes one file. What is at the path is checked before it is opened, so
/// a symlink is not followed and a FIFO, which would block, is not opened. One
/// that takes the lock's place between the check and the open is.
fn open_lock(path: &Path) -> io::Result<Opened> {
    regular(path, fs::symlink_metadata(path)?)?;
    let mut file = File::open(path)?;
    let meta = regular(path, file.metadata()?)?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    let raw = String::from_utf8_lossy(&bytes).into_owned();
    Ok(Opened { file, meta, raw })
}

fn read_text(path: &Path) -> io::Result<String> {
    Ok(open_lock(path)?.raw)
}

/// Whether the lock's text `raw` holds `token`.
fn holds(raw: &str, token: &str) -> bool {
    parse(raw).is_some_and(|c| c.get("token").and_then(Value::as_str) == Some(token))
}

fn read_held(path: &Path) -> io::Result<HeldLock> {
    let Opened { meta, raw, .. } = open_lock(path)?;
    Ok(HeldLock {
        content: parse(&raw),
        modified: meta.modified()?,
        raw,
    })
}

/// The JSON object `content` serialises to, or an `InvalidInput` error.
fn to_object(content: &impl Serialize) -> io::Result<LockContent> {
    match serde_json::to_value(content) {
        Ok(Value::Object(map)) => Ok(map),
        Ok(_) => Err(io::Error::new(
            ErrorKind::InvalidInput,
            "lock content must serialise to a JSON object",
        )),
        Err(e) => Err(io::Error::new(ErrorKind::InvalidInput, e)),
    }
}

fn serialize(mut content: LockContent, token: &str) -> String {
    content.insert("token".to_owned(), Value::String(token.to_owned()));
    let mut text = serde_json::to_string_pretty(&Value::Object(content))
        .expect("a JSON map always serialises");
    text.push('\n');
    text
}

/// Creates the file at `path` and writes `text` to it. On any failure the file
/// is removed. With `like`, a lock's metadata, the file gets that lock's
/// permission bits on Unix, and is open to its owner only until it has them.
fn create_lock_file(path: &Path, text: &str, like: Option<&Metadata>) -> io::Result<()> {
    let mut options = File::options();
    options.write(true).create_new(true);
    #[cfg(unix)]
    if like.is_some() {
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    }
    let mut file = options.open(path)?;
    let written = file
        .write_all(text.as_bytes())
        .and_then(|()| copy_mode(&file, like));
    drop(file);
    if written.is_err() {
        let _ = fs::remove_file(path);
    }
    written
}

/// Gives `file` the permission bits of `like`. After the write, since a write
/// can clear the setuid and setgid bits.
#[cfg(unix)]
fn copy_mode(file: &File, like: Option<&Metadata>) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let Some(like) = like else { return Ok(()) };
    let mode = like.permissions().mode() & 0o7777;
    file.set_permissions(fs::Permissions::from_mode(mode))
}

#[cfg(not(unix))]
fn copy_mode(_: &File, _: Option<&Metadata>) -> io::Result<()> {
    Ok(())
}

/// The takeover marker's path for a lock at `path` whose text is `raw`:
/// `<path>.stale-<the first 24 hex digits of sha256(raw)>`. Named from a hash
/// because the content can be longer than a file name may be.
pub fn marker_for(path: &Path, raw: &str) -> PathBuf {
    let digest = Sha256::digest(raw.as_bytes());
    let hex: String = digest.iter().take(12).map(|b| format!("{b:02x}")).collect();
    sibling(path, &format!(".stale-{hex}"))
}

/// Claim the lock at `path`, recording `content` in it as JSON with a fresh
/// token added (a `token` field in `content` is replaced). `content` must
/// serialise to a JSON object. A held lock that `is_stale` answers true for
/// is taken over, and one of several takers wins; one it answers false for is
/// live, and the result names it. The directory must exist.
///
/// Errors other than "already held" are returned, also when a held lock cannot
/// be read, or when a takeover cannot create its marker or delete the stale
/// lock: another user's in a sticky directory such as `/tmp` gives
/// `PermissionDenied`. On Windows such an error can mean a file in use, so the
/// result is `Held { holder: None }` instead.
///
/// Something other than a regular file at `path`, or at the takeover marker's
/// name, is an error of the kind `InvalidInput` that says what is there. That is
/// checked before the path is opened, and `is_stale` never sees it.
pub fn claim_lock(
    path: &Path,
    content: &impl Serialize,
    is_stale: impl StaleRule,
) -> io::Result<LockClaim> {
    let claim = PreparedClaim::new(path, content)?;
    claim.attempt(&is_stale)
}

/// A claim whose temp file is written once and attempted as often as needed,
/// so `with_lock` creates no new file on each retry. The temp file is removed
/// on drop.
pub(crate) struct PreparedClaim {
    path: PathBuf,
    tmp: PathBuf,
    token: String,
}

impl PreparedClaim {
    pub(crate) fn new(path: &Path, content: &impl Serialize) -> io::Result<Self> {
        let content = to_object(content)?;
        let token = uuid::Uuid::new_v4().to_string();
        let tmp = sibling(path, &format!(".new-{token}"));
        create_lock_file(&tmp, &serialize(content, &token), None)?;
        Ok(Self {
            path: path.to_path_buf(),
            tmp,
            token,
        })
    }

    pub(crate) fn attempt(&self, is_stale: &dyn Fn(&HeldLock) -> bool) -> io::Result<LockClaim> {
        for _ in 0..CLAIM_ATTEMPTS {
            match fs::hard_link(&self.tmp, &self.path) {
                Ok(()) => {
                    return Ok(LockClaim::Claimed {
                        token: self.token.clone(),
                    });
                }
                Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e),
            }
            let held = match read_held(&self.path) {
                Ok(held) => held,
                // Released between the link and the read: claim again.
                Err(e) if is_gone(&e) || is_busy(&e) => continue,
                // Not a lock file, or not to be read.
                Err(e) => return Err(e),
            };
            if !is_stale(&held) {
                return Ok(LockClaim::Held { holder: Some(held) });
            }
            take_over(&self.path, &held)?;
        }
        // Every holder seen was stale and mid-takeover, or the lock kept
        // changing: no live holder to name.
        Ok(LockClaim::Held { holder: None })
    }
}

impl Drop for PreparedClaim {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.tmp);
    }
}

/// Remove the stale lock so one of several takers can claim a new one. A
/// loser just claims again. An error when the marker cannot be created, or a
/// file cannot be removed: a retry would most likely be refused too, and the
/// caller would never learn why.
fn take_over(path: &Path, seen: &HeldLock) -> io::Result<()> {
    match read_text(path) {
        Ok(raw) if raw == seen.raw => {}
        // Replaced since it was judged, or gone. The next attempt reports what
        // cannot be read.
        _ => return Ok(()),
    }
    let marker = marker_for(path, &seen.raw);
    // Created exclusively and empty: its mtime is the start of this takeover.
    if let Err(e) = File::options().write(true).create_new(true).open(&marker) {
        // Another reaper holds the marker, or one died holding it. A marker
        // that old is cleared, and the caller's next attempt takes over.
        return match e.kind() {
            ErrorKind::AlreadyExists => clear_dead_marker_at(&marker, SystemTime::now()),
            _ if is_busy(&e) => Ok(()),
            _ => Err(e),
        };
    }
    #[cfg(test)]
    tests::reached(tests::Step::MarkerCreated);
    // Still the very lock that was judged: the same bytes, and not touched since.
    let same =
        read_held(path).is_ok_and(|now| now.raw == seen.raw && now.modified == seen.modified);
    let removed = if same { remove(path) } else { Ok(()) };
    end_takeover(removed, &marker)
}

/// Remove the marker, also when the lock could not be removed: this process
/// may be the only one that may delete it. The error, if any, is the lock's
/// first.
fn end_takeover(removed: io::Result<()>, marker: &Path) -> io::Result<()> {
    removed.and(remove(marker))
}

/// Remove the file at `path`. One that is gone already, or that Windows cannot
/// delete yet, is left to the next attempt.
fn remove(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if !is_gone(&e) && !is_busy(&e) => Err(e),
        _ => Ok(()),
    }
}

/// Remove the marker of a reaper that died, judged at `now`. Something other
/// than a file at the marker's name would block every takeover of this lock,
/// so it is an error.
fn clear_dead_marker_at(marker: &Path, now: SystemTime) -> io::Result<()> {
    let started = match fs::symlink_metadata(marker) {
        Ok(found) => regular(marker, found)?.modified()?,
        Err(e) if is_gone(&e) || is_busy(&e) => return Ok(()), // gone meanwhile
        Err(e) => return Err(e),
    };
    match now.duration_since(started) {
        Ok(age) if age >= MARKER_STALE => remove(marker),
        _ => Ok(()),
    }
}

/// Refresh the lock's mtime while it still holds `token`: the holder's sign
/// of life, for a rule such as [`untouched_for`](crate::untouched_for). The
/// time is set on the open file the token was read from, so a lock that takes
/// its place meanwhile is not touched. Windows sets no times through a handle
/// that is only for reading, so there the lock is opened again. Returns false
/// when the lock is gone, holds another token or is not a regular file. Any
/// other error is returned.
pub fn touch_lock(path: &Path, token: &str) -> io::Result<bool> {
    let lock = match open_lock(path) {
        Ok(lock) => lock,
        Err(e) if is_not_ours(&e) => return Ok(false), // finishing, or taken over
        Err(e) => return Err(e),
    };
    if !holds(&lock.raw, token) {
        return Ok(false);
    }
    #[cfg(test)]
    tests::reached(tests::Step::TokenRead);
    let file = if cfg!(windows) {
        match File::options().write(true).open(path) {
            Ok(file) => file,
            Err(e) if is_gone(&e) => return Ok(false),
            Err(e) => return Err(e),
        }
    } else {
        lock.file
    };
    let now = SystemTime::now();
    file.set_times(FileTimes::new().set_accessed(now).set_modified(now))?;
    Ok(true)
}

/// Replace the content of the lock while it still holds `token`. `update`
/// gets the current content and returns the new fields; the token is kept.
/// The new content is written to a temp file, on Unix with the lock's
/// permission bits, and renamed over the lock, so a reader never sees it half
/// written. Returns false when the lock is gone, holds another token or is not
/// a regular file, and leaves it as it was. Any other error is returned.
///
/// The token check and the rename are two steps: a takeover that lands
/// between them is overwritten. A rule that never judges a live holder stale
/// closes that window.
pub fn update_lock(
    path: &Path,
    token: &str,
    update: impl FnOnce(&LockContent) -> LockContent,
) -> io::Result<bool> {
    let lock = match open_lock(path) {
        Ok(lock) => lock,
        Err(e) if is_not_ours(&e) => return Ok(false), // released or taken over
        Err(e) => return Err(e),
    };
    let Some(content) = parse(&lock.raw) else {
        return Ok(false);
    };
    if content.get("token").and_then(Value::as_str) != Some(token) {
        return Ok(false);
    }
    let next = serialize(update(&content), token);
    let tmp = sibling(path, &format!(".new-{}", uuid::Uuid::new_v4()));
    let written = create_lock_file(&tmp, &next, Some(&lock.meta));
    drop(lock.file);
    match written.and_then(|()| fs::rename(&tmp, path)) {
        Ok(()) => Ok(true),
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            if is_gone(&e) { Ok(false) } else { Err(e) }
        }
    }
}

/// Remove the lock only while it holds `token`: an owner whose lock was taken
/// over must not delete the taker's. Returns whether it removed it: false
/// when the lock is gone, holds another token or is not a regular file. Any
/// other error is returned.
///
/// The lock is renamed aside, which is atomic, and its token checked there,
/// so the file removed is exactly the file checked. If it was taken over in
/// the instant between the first check and the rename, it is put back, unless
/// a new claim also landed in that instant. One the system will not hard-link,
/// such as another user's, is renamed back, which can replace such a claim.
pub fn release_lock(path: &Path, token: &str) -> io::Result<bool> {
    match read_text(path) {
        Ok(raw) if holds(&raw, token) => {}
        Ok(_) => return Ok(false),
        Err(e) if is_not_ours(&e) => return Ok(false), // already released
        Err(e) => return Err(e),
    }
    #[cfg(test)]
    tests::reached(tests::Step::TokenRead);
    let aside = sibling(path, &format!(".release-{}", uuid::Uuid::new_v4()));
    match fs::rename(path, &aside) {
        Ok(()) => {}
        Err(e) if is_gone(&e) => return Ok(false), // taken over and released
        Err(e) => return Err(e),
    }
    match read_text(&aside) {
        Ok(raw) if holds(&raw, token) => {
            let _ = fs::remove_file(&aside);
            Ok(true)
        }
        Err(e) if !is_not_ours(&e) => {
            // Not to be read, so not known to be ours.
            put_back(&aside, path)?;
            Err(e)
        }
        _ => {
            put_back(&aside, path)?;
            Ok(false)
        }
    }
}

/// Put what was renamed aside back at the lock's path. A hard link never
/// replaces a claim that landed meanwhile: that claimant holds the lock now,
/// and the one aside is dropped. When the link is refused it is renamed back:
/// the system links no directory and, where Linux sets
/// `fs.protected_hardlinks`, no file of another user's that this process may
/// not write. A claim that lands between the refused link and that rename is
/// replaced, but dropping what is aside would lose a held lock every time.
fn put_back(aside: &Path, path: &Path) -> io::Result<()> {
    match fs::hard_link(aside, path) {
        Err(e) if e.kind() != ErrorKind::AlreadyExists => fs::rename(aside, path),
        _ => {
            let _ = fs::remove_file(aside);
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;

    /// A moment at which a test changes what is on disk.
    #[derive(Debug, Clone, Copy, PartialEq)]
    pub(super) enum Step {
        /// A takeover has created its marker, and has not looked again.
        MarkerCreated,
        /// `touch_lock` or `release_lock` has read its token in the lock, and
        /// has done nothing yet.
        TokenRead,
    }

    type Act = Box<dyn FnOnce()>;

    thread_local! {
        /// The step a test waits for on its thread, and what it does then.
        static AT: RefCell<Option<(Step, Act)>> = const { RefCell::new(None) };
    }

    /// Called by the code under test at each step.
    pub(super) fn reached(step: Step) {
        let act = AT.with_borrow_mut(|at| at.take_if(|(waited, _)| *waited == step));
        if let Some((_, act)) = act {
            act();
        }
    }

    /// Runs `act` the next time this thread reaches `step`.
    fn at(step: Step, act: impl FnOnce() + 'static) {
        AT.set(Some((step, Box::new(act))));
    }

    /// Whether what [`at`] was given has run.
    fn acted() -> bool {
        AT.with_borrow(Option::is_none)
    }

    fn lock_in(dir: &tempfile::TempDir) -> PathBuf {
        dir.path().join("x.lock")
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    /// Puts a lock with the token `theirs` where `path`'s lock is, as a
    /// takeover does: another file, not a rewrite.
    fn take(path: &Path) {
        fs::remove_file(path).unwrap();
        fs::write(path, r#"{"token": "theirs"}"#).unwrap();
    }

    #[test]
    fn a_lock_taken_over_as_it_is_released_is_put_back() {
        let dir = tempfile::tempdir().unwrap();
        let path = lock_in(&dir);
        fs::write(&path, r#"{"token": "ours"}"#).unwrap();
        let lock = path.clone();
        at(Step::TokenRead, move || take(&lock));

        assert!(!release_lock(&path, "ours").unwrap());

        assert!(acted());
        assert_eq!(fs::read_to_string(&path).unwrap(), r#"{"token": "theirs"}"#);
        assert_eq!(names(dir.path()), ["x.lock"]);
    }

    /// The system hard-links no directory, so the way back is a rename, as it
    /// is for another user's lock under Linux's `fs.protected_hardlinks`.
    #[cfg(unix)]
    #[test]
    fn what_the_system_will_not_hard_link_is_renamed_back() {
        let dir = tempfile::tempdir().unwrap();
        let path = lock_in(&dir);
        fs::write(&path, r#"{"token": "ours"}"#).unwrap();
        let lock = path.clone();
        at(Step::TokenRead, move || {
            fs::remove_file(&lock).unwrap();
            fs::create_dir(&lock).unwrap();
            fs::write(lock.join("inside"), "").unwrap();
        });

        assert!(!release_lock(&path, "ours").unwrap());

        assert!(acted());
        assert!(path.join("inside").exists());
        assert_eq!(names(dir.path()), ["x.lock"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_lock_that_cannot_be_read_once_aside_is_put_back_and_the_error_returned() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = lock_in(&dir);
        fs::write(&path, r#"{"token": "ours"}"#).unwrap();
        let lock = path.clone();
        at(Step::TokenRead, move || {
            take(&lock);
            fs::set_permissions(&lock, fs::Permissions::from_mode(0o000)).unwrap();
        });

        let released = release_lock(&path, "ours");

        assert!(acted());
        assert_eq!(names(dir.path()), ["x.lock"]);
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), r#"{"token": "theirs"}"#);
        // Root reads through any mode, and then sees that the lock is not ours.
        match released {
            Err(e) => assert_eq!(e.kind(), ErrorKind::PermissionDenied),
            Ok(released) => assert!(!released),
        }
    }

    // Not on Windows, where a rename over an open file can be refused.
    #[cfg(unix)]
    #[test]
    fn a_lock_taken_over_as_it_is_touched_keeps_its_time() {
        let dir = tempfile::tempdir().unwrap();
        let path = lock_in(&dir);
        fs::write(&path, r#"{"token": "ours"}"#).unwrap();
        let old = SystemTime::now() - Duration::from_secs(60);
        let lock = path.clone();
        at(Step::TokenRead, move || {
            let theirs = lock.with_extension("theirs");
            fs::write(&theirs, r#"{"token": "theirs"}"#).unwrap();
            let file = File::options().write(true).open(&theirs).unwrap();
            file.set_modified(old).unwrap();
            drop(file);
            fs::rename(&theirs, &lock).unwrap();
        });

        touch_lock(&path, "ours").unwrap();

        assert!(acted());
        let age = fs::metadata(&path).unwrap().modified().unwrap().elapsed();
        assert!(age.unwrap() >= Duration::from_secs(59));
    }

    /// The folder loses its write permission once the marker is there, which
    /// refuses a delete as a sticky folder refuses it for another user's file.
    /// First the marker or the lock goes, so that one refusal is left to see.
    #[cfg(unix)]
    #[test]
    fn a_stale_lock_or_a_marker_that_cannot_be_deleted_is_an_error() {
        use std::os::unix::fs::PermissionsExt;
        for left in ["lock", "marker"] {
            let dir = tempfile::tempdir().unwrap();
            let path = lock_in(&dir);
            fs::write(&path, r#"{"token": "dead"}"#).unwrap();
            let held = read_held(&path).unwrap();
            let marker = marker_for(&path, &held.raw);
            let gone = if left == "lock" { marker } else { path.clone() };
            let folder = dir.path().to_path_buf();
            at(Step::MarkerCreated, move || {
                fs::remove_file(gone).unwrap();
                fs::set_permissions(&folder, fs::Permissions::from_mode(0o500)).unwrap();
            });

            let taken = take_over(&path, &held);

            assert!(acted());
            fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700)).unwrap();
            // Root deletes in any folder.
            match taken {
                Err(e) => assert_eq!(e.kind(), ErrorKind::PermissionDenied, "{left}"),
                Ok(()) => assert!(names(dir.path()).is_empty(), "{left}"),
            }
        }
    }

    #[test]
    fn a_takeover_that_could_not_delete_the_lock_leaves_no_marker() {
        let dir = tempfile::tempdir().unwrap();
        let marker = dir.path().join("x.lock.stale-0");
        fs::write(&marker, "").unwrap();
        let ended = end_takeover(Err(io::Error::other("the lock's")), &marker);
        assert_eq!(ended.unwrap_err().to_string(), "the lock's");
        assert!(!marker.exists());
    }

    #[test]
    fn parse_takes_an_object_whose_token_is_a_string_or_absent() {
        assert!(parse(r#"{"pid": 1}"#).is_some());
        assert!(parse(r#"{"token": "t"}"#).is_some());
        assert!(parse(r#"{"token": 5}"#).is_none());
        assert!(parse("[1]").is_none());
        assert!(parse("null").is_none());
        assert!(parse("5f0c3c8e-6a3e-4d34-9c39-2a1b7f1d0c11").is_none());
    }

    #[test]
    fn a_marker_from_a_dead_reaper_is_cleared_and_a_live_one_kept() {
        let dir = tempfile::tempdir().unwrap();
        let marker = dir.path().join("x.lock.stale-0");
        fs::write(&marker, "").unwrap();
        clear_dead_marker_at(&marker, SystemTime::now()).unwrap();
        assert!(marker.exists(), "a fresh marker is a live reaper's");
        clear_dead_marker_at(
            &marker,
            SystemTime::now() + MARKER_STALE + Duration::from_secs(1),
        )
        .unwrap();
        assert!(!marker.exists(), "an old marker is a dead reaper's");
    }

    #[test]
    fn serialize_replaces_a_token_in_the_content() {
        let mut content = LockContent::new();
        content.insert("token".into(), Value::String("mine".into()));
        let text = serialize(content, "claim");
        assert_eq!(parse(&text).unwrap()["token"], "claim");
        assert!(text.ends_with('\n'));
    }
}
