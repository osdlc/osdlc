//! [`crate::NativeVfs`]'s checked write, delete and rename.
//!
//! A disk has no "replace this file if it is still that one". It has a swap,
//! which puts the new file at the path and hands back the old one in one step.
//! So the write checks, swaps, and then looks at what came out. Another
//! program's save that came in between is what comes out, and is swapped back.
//!
//! One rule keeps every text: **a file that came out is deleted only when its
//! bytes are known**, which means they are the ones the caller had read, or
//! the ones this write brought. Anything else is put back, or stays where it
//! is and is named in the error ([`crate::VfsError::kept`]).

use std::fs::{self, TryLockError};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use crate::atomic::{discard, parent_dir, replace, sync_dir, temp_beside, temp_name};
use crate::disk::{self, RenameNew, Swap};
use crate::error::VfsError;
use crate::write_if::{CheckedOutcome, Expect, Step, WriteIfGuarantee, WriteOutcome, check, etag};

/// The disk, and the moments in between at which another program can act.
/// Tests put a writer there, and take the swap away.
pub(crate) trait Steps {
    fn swap(&self, new: &Path, target: &Path) -> io::Result<Swap> {
        disk::swap(new, target)
    }
    fn rename_new(&self, from: &Path, to: &Path) -> io::Result<RenameNew> {
        disk::rename_new(from, to)
    }
    fn reached(&self, _moment: Moment) {}
}

/// A moment at which another program can act.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Moment {
    /// The file passed the check, and nothing has changed yet.
    Checked,
    /// The new file is at the path (or, for a delete, the old one is out of
    /// it), and what came out has not been looked at.
    Moved,
    /// What came out was right, and is about to be looked at once more and
    /// deleted.
    BeforeDelete,
}

/// The real disk.
pub(crate) struct Disk;
impl Steps for Disk {}

/// Two writers that swap the same file at once would each find the other's
/// text, so those that use this crate take turns: within this process by this
/// lock, and between processes by one on the directory. The slow part, the
/// flush to the drive, is outside it.
static SWAPPING: Mutex<()> = Mutex::new(());

/// How long a turn waits for another process. A turn takes well under a
/// millisecond, so only a program that locks the folder for its own reasons, or
/// one that was stopped in its turn, takes longer. A save does not wait for that.
const LONGEST_WAIT: Duration = Duration::from_secs(1);

/// A turn, for as long as it lives.
struct Turn {
    _process: MutexGuard<'static, ()>,
    /// Closing the directory gives its lock back.
    _folder: Option<fs::File>,
}

/// Waits for a turn at the files in `path`'s directory. Where the directory
/// cannot be locked (Windows, some network drives), only this process takes
/// turns.
fn take_turns(path: &Path) -> Turn {
    let mut folder = fs::File::open(parent_dir(path)).ok();
    let start = Instant::now();
    loop {
        let process = SWAPPING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        match folder.as_ref().map(fs::File::try_lock) {
            Some(Err(TryLockError::WouldBlock)) if start.elapsed() < LONGEST_WAIT => {
                // Without the process's lock, so that writers in other folders
                // go on.
                drop(process);
                std::thread::sleep(Duration::from_micros(200));
                continue;
            }
            Some(Err(_)) => folder = None,
            Some(Ok(())) | None => {}
        }
        return Turn {
            _process: process,
            _folder: folder,
        };
    }
}

/// The bytes at `path`, or `None` when nothing is there.
fn read(path: &Path) -> io::Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn conflict(current: Option<&[u8]>) -> WriteOutcome {
    WriteOutcome::Conflict {
        current: current.map(etag),
    }
}

/// [`crate::Vfs::write_if`] on a disk.
pub(crate) fn write_if(
    steps: &dyn Steps,
    path: &Path,
    bytes: &[u8],
    expect: Expect<'_>,
) -> Result<WriteOutcome, VfsError> {
    let io = |e| VfsError::io(path, e);
    let mut seen = read(path).map_err(io)?;
    if seen.is_none() {
        // On Windows a swap leaves the name empty for a moment.
        let _turn = take_turns(path);
        seen = read(path).map_err(io)?;
    }
    if let Step::Done(outcome) = check(seen.as_deref(), bytes, expect) {
        return Ok(outcome);
    }
    let written = || WriteOutcome::Written { etag: etag(bytes) };
    if expect == Expect::Any {
        replace(path, bytes, true, None).map_err(io)?;
        return Ok(written());
    }

    let mut new = temp_beside(path, bytes, true, None).map_err(io)?;
    steps.reached(Moment::Checked);

    if seen.is_none() {
        match steps.rename_new(new.path(), path) {
            Ok(RenameNew::Done) => {
                new.disarm();
                sync_dir(path);
                return Ok(written());
            }
            // A hard link refuses a taken name too, and more disks have it.
            // The temp name goes when `new` is dropped.
            Ok(RenameNew::Unsupported) => match fs::hard_link(new.path(), path) {
                Ok(()) => {
                    sync_dir(path);
                    return Ok(written());
                }
                Err(_) => {
                    // Taken, or no hard links here. The swap below answers
                    // the first, and its own fallback the second.
                }
            },
            // Taken. By a file, which is a conflict, or by a dangling link,
            // which counts as nothing there and is swapped out below.
            Err(e) if is_taken(&e) => {}
            Err(e) => return Err(io(e)),
        }
        if let Some(found) = read(path).map_err(io)? {
            return Ok(conflict(Some(&found)));
        }
    }

    let turn = take_turns(path);
    let swapped = match steps.swap(new.path(), path) {
        // Whatever had the name is gone again, so nothing is there to swap.
        Err(e) if e.kind() == io::ErrorKind::NotFound && seen.is_none() => Swap::Unsupported,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(conflict(None)),
        other => other.map_err(io)?,
    };
    let old = match swapped {
        Swap::Done(old) => {
            // The temp name is now the old file, or nothing.
            new.disarm();
            old
        }
        Swap::Unsupported => {
            // As close to the rename as it gets.
            let now = read(path).map_err(io)?;
            if now != seen {
                return Ok(conflict(now.as_deref()));
            }
            fs::rename(new.path(), path).map_err(io)?;
            new.disarm();
            sync_dir(path);
            return Ok(written());
        }
        Swap::Stranded(old) => return Err(VfsError::text_kept(path, old)),
    };
    // Replaced, but not swapped: a driver that ignores the flag. The old file
    // is gone, as after a plain rename.
    if matches!(fs::symlink_metadata(&old), Err(e) if e.kind() == io::ErrorKind::NotFound) {
        sync_dir(path);
        return Ok(written());
    }
    steps.reached(Moment::Moved);
    let found = read(&old);
    if !matches!(&found, Ok(found) if *found == seen) {
        return put_back(steps, path, bytes, old, found);
    }
    drop(turn);

    sync_dir(path);
    // A program that had the old file open can have written to it since. The
    // flush gave it time to finish.
    steps.reached(Moment::BeforeDelete);
    let turn = take_turns(path);
    let found = read(&old);
    if !matches!(&found, Ok(found) if *found == seen) {
        return put_back(steps, path, bytes, old, found);
    }
    discard(&old);
    drop(turn);
    Ok(written())
}

/// The write lost: `path` has our `bytes`, and `old` has a text that nobody
/// but its writer knows. Swaps them back.
fn put_back(
    steps: &dyn Steps,
    path: &Path,
    bytes: &[u8],
    old: PathBuf,
    found: io::Result<Option<Vec<u8>>>,
) -> Result<WriteOutcome, VfsError> {
    let outcome = |found: io::Result<Option<Vec<u8>>>| match found {
        Ok(found) => Ok(conflict(found.as_deref())),
        Err(e) => Err(VfsError::io(path, e)),
    };
    match steps.swap(&old, path) {
        Ok(Swap::Done(ours)) => {
            if matches!(read(&ours), Ok(Some(b)) if b == bytes) {
                discard(&ours);
                sync_dir(path);
                return outcome(found);
            }
            // Someone saved over our text too. That text is the newest, so it
            // belongs at the path, and the one we put there stays beside it.
            let kept = match steps.swap(&ours, path) {
                Ok(Swap::Done(older) | Swap::Stranded(older)) => older,
                _ => ours,
            };
            sync_dir(path);
            Err(VfsError::text_kept(path, kept))
        }
        // Half way: ours is out of the path, and a new file is at it.
        Ok(Swap::Stranded(ours)) => {
            if matches!(read(&ours), Ok(Some(b)) if b == bytes) {
                discard(&ours);
            }
            Err(VfsError::text_kept(path, old))
        }
        // Someone removed our text. The other one has not been removed by
        // anyone, so it goes back.
        Err(e) if e.kind() == io::ErrorKind::NotFound => match move_new(steps, &old, path) {
            Ok(()) => {
                sync_dir(path);
                outcome(found)
            }
            Err(_) => Err(VfsError::text_kept(path, old)),
        },
        _ => Err(VfsError::text_kept(path, old)),
    }
}

/// Is this the error of a rename onto a taken name?
fn is_taken(e: &io::Error) -> bool {
    e.kind() == io::ErrorKind::AlreadyExists
}

/// Renames `from` to `to`, which must be free. Where the disk cannot refuse a
/// taken name itself, by looking first.
pub(crate) fn move_new(steps: &dyn Steps, from: &Path, to: &Path) -> io::Result<()> {
    match steps.rename_new(from, to)? {
        RenameNew::Done => Ok(()),
        RenameNew::Unsupported if fs::symlink_metadata(to).is_ok() => {
            Err(io::ErrorKind::AlreadyExists.into())
        }
        RenameNew::Unsupported => fs::rename(from, to),
    }
}

/// [`crate::Vfs::remove_if`] on a disk: moves the file out of the way, looks
/// at it, and deletes it only then.
pub(crate) fn remove_if(
    steps: &dyn Steps,
    path: &Path,
    expected: &str,
) -> Result<CheckedOutcome, VfsError> {
    let io = |e| VfsError::io(path, e);
    let is_expected =
        |found: &io::Result<Option<Vec<u8>>>| matches!(found, Ok(Some(b)) if etag(b) == expected);
    let conflict = |found: io::Result<Option<Vec<u8>>>| {
        found
            .map(|found| CheckedOutcome::Conflict {
                current: found.as_deref().map(etag),
            })
            .map_err(io)
    };

    let found = read(path);
    if !is_expected(&found) {
        return conflict(found);
    }
    steps.reached(Moment::Checked);
    let aside = temp_name(path);
    let turn = take_turns(path);
    match move_new(steps, path, &aside) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::NotFound => return conflict(Ok(None)),
        Err(e) => return Err(io(e)),
    }
    steps.reached(Moment::Moved);
    let put_back = |found| match move_new(steps, &aside, path) {
        Ok(()) => {
            sync_dir(path);
            conflict(found)
        }
        // A new file has the name.
        Err(_) => Err(VfsError::text_kept(path, aside.clone())),
    };
    let found = read(&aside);
    if !is_expected(&found) {
        return put_back(found);
    }
    drop(turn);

    sync_dir(path);
    steps.reached(Moment::BeforeDelete);
    let found = read(&aside);
    if !is_expected(&found) {
        return put_back(found);
    }
    #[cfg(windows)]
    crate::atomic::clear_readonly(&aside);
    if let Err(e) = fs::remove_file(&aside) {
        // Not deleted, so it must not look deleted.
        return match move_new(steps, &aside, path) {
            Ok(()) => Err(io(e)),
            Err(_) => Err(VfsError::text_kept(path, aside)),
        };
    }
    sync_dir(path);
    Ok(CheckedOutcome::Done)
}

/// [`crate::Vfs::rename_if`] on a disk: renames, looks at what it renamed, and
/// renames it back if that is not the file the caller read. `occupied` is the
/// error for a taken destination.
pub(crate) fn rename_if(
    steps: &dyn Steps,
    from: &Path,
    to: &Path,
    expected: &str,
    occupied: impl Fn() -> VfsError,
) -> Result<CheckedOutcome, VfsError> {
    let conflict = |found: Option<Vec<u8>>| CheckedOutcome::Conflict {
        current: found.as_deref().map(etag),
    };
    let seen = read(from).map_err(|e| VfsError::io(from, e))?;
    if seen.as_deref().map(etag).as_deref() != Some(expected) {
        return Ok(conflict(seen));
    }
    steps.reached(Moment::Checked);
    let _turn = take_turns(from);
    match move_new(steps, from, to) {
        Ok(()) => {}
        Err(e) if is_taken(&e) => return Err(occupied()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            // The file, or the directory it was to go to.
            return if fs::symlink_metadata(from).is_ok() {
                Err(VfsError::io(to, e))
            } else {
                Ok(conflict(None))
            };
        }
        Err(e) => return Err(VfsError::io(from, e)),
    }
    steps.reached(Moment::Moved);
    let found = match read(to) {
        // Moved on by another program: it was the right file when it got here.
        Ok(None) => return Ok(CheckedOutcome::Done),
        Ok(Some(b)) if etag(&b) == expected => {
            sync_dir(to);
            if parent_dir(from) != parent_dir(to) {
                sync_dir(from);
            }
            return Ok(CheckedOutcome::Done);
        }
        other => other,
    };
    match move_new(steps, to, from) {
        Ok(()) => found.map(conflict).map_err(|e| VfsError::io(from, e)),
        // A new file has the old name.
        Err(_) => Err(VfsError::text_kept(from, to.to_path_buf())),
    }
}

/// Tries a swap in `dir`, with two files of its own.
pub(crate) fn guarantee_at(steps: &dyn Steps, dir: &Path) -> Result<WriteIfGuarantee, VfsError> {
    let io = |e| VfsError::io(dir, e);
    let name = dir.join("probe");
    let new = temp_beside(&name, b"new", false, None).map_err(io)?;
    let target = temp_beside(&name, b"old", false, None).map_err(io)?;
    match steps.swap(new.path(), target.path()).map_err(io)? {
        // The old file must have come out: a driver can ignore the flag.
        Swap::Done(old) if read(&old).map_err(io)?.is_some() => {
            discard(&old);
            Ok(WriteIfGuarantee::SwapThenCheck)
        }
        Swap::Done(_) | Swap::Unsupported | Swap::Stranded(_) => {
            Ok(WriteIfGuarantee::CheckThenReplace)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::io::{Seek, Write};

    type Act = Box<dyn FnOnce()>;

    /// A disk with other programs on it: each one acts once, when the
    /// operation reaches its moment, or after the swap with its number.
    #[derive(Default)]
    struct Shared {
        at: RefCell<Vec<(Moment, Act)>>,
        after_swap: RefCell<Vec<(u32, Act)>>,
        swaps: RefCell<u32>,
        cannot_swap: bool,
        cannot_rename_new: bool,
    }

    impl Shared {
        fn at(moment: Moment, act: impl FnOnce() + 'static) -> Self {
            Self::default().and_at(moment, act)
        }
        fn and_at(self, moment: Moment, act: impl FnOnce() + 'static) -> Self {
            self.at.borrow_mut().push((moment, Box::new(act)));
            self
        }
        fn and_after_swap(self, n: u32, act: impl FnOnce() + 'static) -> Self {
            self.after_swap.borrow_mut().push((n, Box::new(act)));
            self
        }
        fn plain() -> Self {
            Self {
                cannot_swap: true,
                cannot_rename_new: true,
                ..Self::default()
            }
        }
    }

    fn take<K: PartialEq>(acts: &RefCell<Vec<(K, Act)>>, key: &K) -> Option<Act> {
        let mut acts = acts.borrow_mut();
        let i = acts.iter().position(|(k, _)| k == key)?;
        Some(acts.remove(i).1)
    }

    impl Steps for Shared {
        fn swap(&self, new: &Path, target: &Path) -> io::Result<Swap> {
            if self.cannot_swap {
                return Ok(Swap::Unsupported);
            }
            let done = disk::swap(new, target)?;
            *self.swaps.borrow_mut() += 1;
            let n = *self.swaps.borrow();
            if let Some(act) = take(&self.after_swap, &n) {
                act();
            }
            Ok(done)
        }
        fn rename_new(&self, from: &Path, to: &Path) -> io::Result<RenameNew> {
            if self.cannot_rename_new {
                return Ok(RenameNew::Unsupported);
            }
            disk::rename_new(from, to)
        }
        fn reached(&self, moment: Moment) {
            if let Some(act) = take(&self.at, &moment) {
                act();
            }
        }
    }

    /// How another program saves.
    #[derive(Clone, Copy, Debug)]
    enum Saves {
        /// Over the same file.
        InPlace,
        /// By a new file renamed over it.
        ByRename,
    }
    const BOTH: [Saves; 2] = [Saves::InPlace, Saves::ByRename];

    fn save(how: Saves, path: &Path, text: &'static str) -> impl FnOnce() + 'static {
        let path = path.to_path_buf();
        move || match how {
            Saves::InPlace => fs::write(&path, text).unwrap(),
            Saves::ByRename => {
                let other = path.with_extension("other");
                fs::write(&other, text).unwrap();
                fs::rename(&other, &path).unwrap();
            }
        }
    }

    fn note(text: &str) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.md");
        fs::write(&path, text).unwrap();
        (dir, path)
    }

    fn names(dir: &tempfile::TempDir) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    fn text(path: &Path) -> String {
        fs::read_to_string(path).unwrap()
    }

    fn conflict_with(text: &str) -> WriteOutcome {
        conflict(Some(text.as_bytes()))
    }

    fn written(text: &str) -> WriteOutcome {
        WriteOutcome::Written {
            etag: etag(text.as_bytes()),
        }
    }

    #[test]
    fn a_save_between_the_check_and_the_swap_stays_and_is_a_conflict() {
        for how in BOTH {
            let (dir, path) = note("read");
            let disk = Shared::at(Moment::Checked, save(how, &path, "theirs"));
            let out = write_if(&disk, &path, b"ours", Expect::Etag(&etag(b"read"))).unwrap();
            assert_eq!(out, conflict_with("theirs"), "{how:?}");
            assert_eq!(text(&path), "theirs", "{how:?}");
            assert_eq!(names(&dir), ["note.md"], "{how:?}");
        }
    }

    #[test]
    fn a_disk_that_cannot_swap_still_writes_and_checks_right_before_the_rename() {
        let (dir, path) = note("read");
        let tag = etag(b"read");
        let out = write_if(&Shared::plain(), &path, b"ours", Expect::Etag(&tag)).unwrap();
        assert_eq!(out, written("ours"));
        assert_eq!(text(&path), "ours");

        let disk = Shared::plain().and_at(Moment::Checked, save(BOTH[1], &path, "theirs"));
        let out = write_if(&disk, &path, b"again", Expect::Etag(&etag(b"ours"))).unwrap();
        assert_eq!(out, conflict_with("theirs"));
        assert_eq!(text(&path), "theirs");
        assert_eq!(names(&dir), ["note.md"]);
    }

    #[test]
    fn a_program_that_still_has_the_old_file_open_keeps_what_it_writes() {
        // Windows lets nobody move a file that is open without its consent,
        // which std gives.
        let (dir, path) = note("read");
        let mut open = fs::OpenOptions::new().write(true).open(&path).unwrap();
        let disk = Shared::at(Moment::BeforeDelete, move || {
            open.rewind().unwrap();
            open.write_all(b"theirs").unwrap();
        });
        let out = write_if(&disk, &path, b"ours", Expect::Etag(&etag(b"read"))).unwrap();
        assert_eq!(out, conflict_with("theirs"));
        assert_eq!(text(&path), "theirs");
        assert_eq!(names(&dir), ["note.md"]);
    }

    #[test]
    fn a_second_save_over_our_text_leaves_the_newest_and_names_the_other() {
        for how in BOTH {
            let (dir, path) = note("read");
            let disk = Shared::at(Moment::Checked, save(how, &path, "first"))
                .and_after_swap(1, save(how, &path, "second"));
            let err = write_if(&disk, &path, b"ours", Expect::Etag(&etag(b"read"))).unwrap_err();
            let kept = err.kept().expect("the other text is named");
            assert_eq!(text(&path), "second", "{how:?}");
            assert_eq!(text(kept), "first", "{how:?}");
            assert_eq!(names(&dir).len(), 2, "{how:?}");
            assert!(err.to_string().contains(&*kept.to_string_lossy()));
        }
    }

    #[test]
    fn a_text_that_was_displaced_goes_back_when_ours_was_removed_meanwhile() {
        let (dir, path) = note("read");
        let gone = path.clone();
        let disk = Shared::at(Moment::Checked, save(BOTH[1], &path, "theirs"))
            .and_after_swap(1, move || fs::remove_file(gone).unwrap());
        let out = write_if(&disk, &path, b"ours", Expect::Etag(&etag(b"read"))).unwrap();
        assert_eq!(out, conflict_with("theirs"));
        assert_eq!(text(&path), "theirs");
        assert_eq!(names(&dir), ["note.md"]);
    }

    #[test]
    fn a_file_removed_after_the_check_is_a_conflict_and_is_not_made_again() {
        let (dir, path) = note("read");
        let gone = path.clone();
        let disk = Shared::at(Moment::Checked, move || fs::remove_file(gone).unwrap());
        let out = write_if(&disk, &path, b"ours", Expect::Etag(&etag(b"read"))).unwrap();
        assert_eq!(out, conflict(None));
        assert!(names(&dir).is_empty());
    }

    #[test]
    fn a_file_that_appears_after_the_check_is_not_replaced() {
        for plain in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("note.md");
            let mut disk = Shared::at(Moment::Checked, save(BOTH[0], &path, "theirs"));
            disk.cannot_swap = plain;
            disk.cannot_rename_new = plain;
            let out = write_if(&disk, &path, b"ours", Expect::Absent).unwrap();
            assert_eq!(out, conflict_with("theirs"), "{plain}");
            assert_eq!(text(&path), "theirs", "{plain}");
            assert_eq!(names(&dir), ["note.md"], "{plain}");
        }
    }

    #[test]
    fn a_new_file_is_created_with_and_without_the_disks_help() {
        for disk in [Shared::default(), Shared::plain()] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("note.md");
            let out = write_if(&disk, &path, b"ours", Expect::Absent).unwrap();
            assert_eq!(out, written("ours"));
            assert_eq!(text(&path), "ours");
            assert_eq!(names(&dir), ["note.md"]);
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_dangling_link_counts_as_absent_and_is_replaced() {
        for disk in [Shared::default(), Shared::plain()] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("note.md");
            std::os::unix::fs::symlink("nowhere", &path).unwrap();
            let out = write_if(&disk, &path, b"ours", Expect::Absent).unwrap();
            assert_eq!(out, written("ours"));
            assert!(!fs::symlink_metadata(&path).unwrap().is_symlink());
            assert_eq!(names(&dir), ["note.md"]);
        }
    }

    #[test]
    fn a_folder_put_in_the_files_place_is_put_back() {
        let (dir, path) = note("read");
        let there = path.clone();
        let disk = Shared::at(Moment::Checked, move || {
            fs::remove_file(&there).unwrap();
            fs::create_dir(&there).unwrap();
        });
        write_if(&disk, &path, b"ours", Expect::Etag(&etag(b"read"))).unwrap_err();
        assert!(path.is_dir());
        assert_eq!(names(&dir), ["note.md"]);
    }

    #[test]
    fn writers_of_one_process_never_find_each_others_text() {
        let (dir, path) = note("0");
        // Each adds one, and tries again after a conflict.
        std::thread::scope(|s| {
            for _ in 0..4 {
                s.spawn(|| {
                    for _ in 0..10 {
                        loop {
                            // Windows has a moment without a file.
                            let seen = match fs::read(&path) {
                                Ok(seen) => seen,
                                Err(_) if cfg!(windows) => continue,
                                Err(e) => panic!("{e}"),
                            };
                            let n: u32 = std::str::from_utf8(&seen).unwrap().parse().unwrap();
                            let next = (n + 1).to_string();
                            let out =
                                write_if(&Disk, &path, next.as_bytes(), Expect::Etag(&etag(&seen)));
                            match out {
                                Ok(WriteOutcome::Conflict { .. }) => {}
                                Ok(_) => break,
                                // Windows refuses to touch a file while
                                // another thread is moving it.
                                Err(_) if cfg!(windows) => {}
                                Err(e) => panic!("{e}"),
                            }
                        }
                    }
                });
            }
        });
        assert_eq!(text(&path), "40");
        assert_eq!(names(&dir), ["note.md"]);
    }

    /// Set for the processes that the next test starts.
    #[cfg(unix)]
    const COUNT_IN: &str = "VFS_SEAM_TEST_COUNT_IN";

    /// Not a test of its own: the next test runs this binary four times with
    /// only this in it. Adds one, twenty times, and tries again after each
    /// conflict.
    #[cfg(unix)]
    #[test]
    fn one_of_the_writing_processes() {
        let Some(path) = std::env::var_os(COUNT_IN).map(PathBuf::from) else {
            return;
        };
        for _ in 0..20 {
            loop {
                let seen = fs::read(&path).unwrap();
                let n: u32 = std::str::from_utf8(&seen).unwrap().parse().unwrap();
                let next = (n + 1).to_string();
                let expect = etag(&seen);
                let out = write_if(&Disk, &path, next.as_bytes(), Expect::Etag(&expect));
                if !matches!(out.unwrap(), WriteOutcome::Conflict { .. }) {
                    break;
                }
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn writers_of_several_processes_never_find_each_others_text() {
        let (dir, path) = note("0");
        let writers: Vec<_> = (0..4)
            .map(|_| {
                std::process::Command::new(std::env::current_exe().unwrap())
                    .args(["--exact", "native::tests::one_of_the_writing_processes"])
                    .env(COUNT_IN, &path)
                    .stdout(std::process::Stdio::piped())
                    .spawn()
                    .unwrap()
            })
            .collect();
        for writer in writers {
            let out = writer.wait_with_output().unwrap();
            assert!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stdout)
            );
        }
        assert_eq!(text(&path), "80");
        assert_eq!(names(&dir), ["note.md"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_that_someone_else_keeps_locked_does_not_stop_a_save() {
        let (dir, path) = note("read");
        let theirs = fs::File::open(dir.path()).unwrap();
        theirs.lock().unwrap();
        let out = write_if(&Disk, &path, b"ours", Expect::Etag(&etag(b"read"))).unwrap();
        assert_eq!(out, written("ours"));
    }

    #[test]
    fn a_checked_delete_leaves_a_file_that_was_saved_meanwhile() {
        for how in BOTH {
            for plain in [false, true] {
                let (dir, path) = note("read");
                let mut disk = Shared::at(Moment::Checked, save(how, &path, "theirs"));
                disk.cannot_rename_new = plain;
                let out = remove_if(&disk, &path, &etag(b"read")).unwrap();
                let theirs = Some(etag(b"theirs"));
                assert_eq!(out, CheckedOutcome::Conflict { current: theirs });
                assert_eq!(text(&path), "theirs", "{how:?}");
                assert_eq!(names(&dir), ["note.md"], "{how:?}");
            }
        }
    }

    #[test]
    fn a_checked_delete_keeps_what_an_open_program_writes() {
        let (dir, path) = note("read");
        let mut open = fs::OpenOptions::new().write(true).open(&path).unwrap();
        let disk = Shared::at(Moment::BeforeDelete, move || {
            open.write_all(b"theirs").unwrap();
        });
        let out = remove_if(&disk, &path, &etag(b"read")).unwrap();
        assert!(matches!(out, CheckedOutcome::Conflict { .. }));
        assert_eq!(text(&path), "theirs");
        assert_eq!(names(&dir), ["note.md"]);
    }

    #[test]
    fn a_checked_delete_names_a_saved_file_whose_place_is_taken() {
        let (_dir, path) = note("read");
        let disk = Shared::at(Moment::Checked, save(BOTH[1], &path, "first"))
            .and_at(Moment::Moved, save(BOTH[0], &path, "second"));
        let err = remove_if(&disk, &path, &etag(b"read")).unwrap_err();
        assert_eq!(text(&path), "second");
        assert_eq!(text(err.kept().unwrap()), "first");
    }

    #[test]
    fn a_checked_delete_of_a_file_removed_meanwhile_is_a_conflict() {
        let (_dir, path) = note("read");
        let gone = path.clone();
        let disk = Shared::at(Moment::Checked, move || fs::remove_file(gone).unwrap());
        let out = remove_if(&disk, &path, &etag(b"read")).unwrap();
        assert_eq!(out, CheckedOutcome::Conflict { current: None });
    }

    fn taken() -> VfsError {
        VfsError::new("to", io::ErrorKind::AlreadyExists, "taken")
    }

    #[test]
    fn a_checked_rename_leaves_a_file_that_was_saved_meanwhile() {
        for how in BOTH {
            let (dir, path) = note("read");
            let to = dir.path().join("moved.md");
            let disk = Shared::at(Moment::Checked, save(how, &path, "theirs"));
            let out = rename_if(&disk, &path, &to, &etag(b"read"), taken).unwrap();
            let theirs = Some(etag(b"theirs"));
            assert_eq!(out, CheckedOutcome::Conflict { current: theirs });
            assert_eq!(text(&path), "theirs", "{how:?}");
            assert_eq!(names(&dir), ["note.md"], "{how:?}");
        }
    }

    #[test]
    fn a_checked_rename_never_replaces_a_file_that_appeared() {
        for plain in [false, true] {
            let (dir, path) = note("read");
            let to = dir.path().join("moved.md");
            let mut disk = Shared::at(Moment::Checked, save(BOTH[0], &to, "theirs"));
            disk.cannot_rename_new = plain;
            let err = rename_if(&disk, &path, &to, &etag(b"read"), taken).unwrap_err();
            assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
            assert_eq!(text(&path), "read");
            assert_eq!(text(&to), "theirs");
        }
    }

    #[test]
    fn a_checked_rename_names_a_saved_file_whose_old_name_is_taken() {
        let (dir, path) = note("read");
        let to = dir.path().join("moved.md");
        let disk = Shared::at(Moment::Checked, save(BOTH[1], &path, "first"))
            .and_at(Moment::Moved, save(BOTH[0], &path, "second"));
        let err = rename_if(&disk, &path, &to, &etag(b"read"), taken).unwrap_err();
        assert_eq!(err.kept(), Some(to.as_path()));
        assert_eq!(text(&to), "first");
        assert_eq!(text(&path), "second");
    }

    #[test]
    fn the_guarantee_depends_on_the_disk_and_asking_leaves_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let weak = guarantee_at(&Shared::plain(), dir.path()).unwrap();
        assert_eq!(weak, WriteIfGuarantee::CheckThenReplace);
        // The disks CI runs on can swap.
        let here = guarantee_at(&Disk, dir.path()).unwrap();
        assert_eq!(here, WriteIfGuarantee::SwapThenCheck);
        assert!(names(&dir).is_empty());
        guarantee_at(&Disk, &dir.path().join("missing")).unwrap_err();
    }

    #[test]
    fn a_right_check_does_each_operation() {
        let (dir, path) = note("read");
        let to = dir.path().join("moved.md");
        let tag = etag(b"read");
        let out = rename_if(&Disk, &path, &to, &tag, taken).unwrap();
        assert_eq!(out, CheckedOutcome::Done);
        assert_eq!(names(&dir), ["moved.md"]);
        assert_eq!(remove_if(&Disk, &to, &tag).unwrap(), CheckedOutcome::Done);
        assert!(names(&dir).is_empty());
    }

    #[test]
    fn a_plain_write_swaps_once() {
        let (_dir, path) = note("read");
        let disk = Shared::default();
        write_if(&disk, &path, b"ours", Expect::Etag(&etag(b"read"))).unwrap();
        assert_eq!(*disk.swaps.borrow(), 1);
    }
}
