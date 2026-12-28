//! The two renames `std::fs` does not have: one that swaps two files, and one
//! that never replaces. Each says when this disk or system cannot do it.

use std::io;
use std::path::{Path, PathBuf};

/// What [`swap`] did.
#[derive(Debug)]
pub(crate) enum Swap {
    /// The new file is at the target. The file it replaced is at this path,
    /// in the same directory.
    Done(PathBuf),
    /// This disk cannot swap. Nothing changed.
    Unsupported,
    /// It went wrong half way: the new file is where it was, and the file it
    /// was to replace is at this path. Another file may be at the target.
    #[cfg_attr(not(windows), allow(dead_code))]
    Stranded(PathBuf),
}

/// What [`rename_new`] did.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum RenameNew {
    /// The file has its new name.
    Done,
    /// This disk cannot rename without replacing. Nothing changed.
    Unsupported,
}

// Not on Android: the filter that older releases put around an app can end the
// process for a call it does not know.
#[cfg(any(target_os = "linux", target_vendor = "apple"))]
mod imp {
    use super::{Path, RenameNew, Swap, io};
    use rustix::fs::{CWD, RenameFlags, renameat_with};
    use rustix::io::Errno;

    /// `EINVAL` is Linux's answer for a filesystem without the flag, such as
    /// NFS. The others are macOS's, a kernel without the call, and a sandbox
    /// that forbids it. The plain rename that follows works, or gives the error
    /// that says why not.
    fn unsupported(e: Errno) -> bool {
        [
            Errno::INVAL,
            Errno::NOSYS,
            Errno::NOTSUP,
            Errno::OPNOTSUPP,
            Errno::PERM,
        ]
        .contains(&e)
    }

    pub(crate) fn swap(new: &Path, target: &Path) -> io::Result<Swap> {
        match renameat_with(CWD, new, CWD, target, RenameFlags::EXCHANGE) {
            Ok(()) => Ok(Swap::Done(new.to_path_buf())),
            Err(e) if unsupported(e) => Ok(Swap::Unsupported),
            Err(e) => Err(e.into()),
        }
    }

    pub(crate) fn rename_new(from: &Path, to: &Path) -> io::Result<RenameNew> {
        match renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE) {
            Ok(()) => Ok(RenameNew::Done),
            Err(e) if unsupported(e) => Ok(RenameNew::Unsupported),
            Err(e) => Err(e.into()),
        }
    }
}

#[cfg(windows)]
mod imp {
    use super::{Path, RenameNew, Swap, io};
    use crate::atomic::temp_name;

    /// These calls take no path longer than `MAX_PATH`, which is 260 with the
    /// drive and the final NUL.
    const LONGEST: usize = 259;

    /// `path` as these calls take it, or `None` when they cannot.
    fn text(path: &Path) -> Option<String> {
        let full = std::path::absolute(path).ok()?;
        let text = full.to_str()?;
        (text.encode_utf16().count() <= LONGEST).then(|| text.to_owned())
    }

    fn io_error(e: winsafe::co::ERROR) -> io::Error {
        io::Error::from_raw_os_error(e.raw() as i32)
    }

    /// Not one step, unlike the others: the old file goes to its backup name
    /// first, so for a moment nothing is at the target.
    pub(crate) fn swap(new: &Path, target: &Path) -> io::Result<Swap> {
        // Not known to act on the link itself, so a link keeps the plain
        // rename, which does.
        if std::fs::symlink_metadata(target)?.file_type().is_symlink() {
            return Ok(Swap::Unsupported);
        }
        let old = temp_name(target);
        let (Some(t), Some(n), Some(o)) = (text(target), text(new), text(&old)) else {
            return Ok(Swap::Unsupported);
        };
        let flags = winsafe::co::REPLACEFILE::IGNORE_MERGE_ERRORS
            | winsafe::co::REPLACEFILE::IGNORE_ACL_ERRORS;
        match winsafe::ReplaceFile(&t, &n, Some(&o), flags) {
            Ok(()) => Ok(Swap::Done(old)),
            Err(e) => {
                // One of its failures leaves the old file under the backup
                // name and nothing at the target. Put back without replacing:
                // a new file can have taken the name by now.
                if std::fs::symlink_metadata(&old).is_ok() && rename_new(&old, target).is_err() {
                    return Ok(Swap::Stranded(old));
                }
                let e = io_error(e);
                if e.kind() == io::ErrorKind::NotFound {
                    return Err(e);
                }
                // FAT, a network share, a read-only file: the plain rename
                // that follows works, or gives the error that says why not.
                Ok(Swap::Unsupported)
            }
        }
    }

    pub(crate) fn rename_new(from: &Path, to: &Path) -> io::Result<RenameNew> {
        let (Some(f), Some(t)) = (text(from), text(to)) else {
            return Ok(RenameNew::Unsupported);
        };
        // Without the flags for replacing and for copying to another drive.
        winsafe::MoveFileEx(&f, Some(&t), winsafe::co::MOVEFILE::WRITE_THROUGH)
            .map(|()| RenameNew::Done)
            .map_err(io_error)
    }
}

#[cfg(not(any(target_os = "linux", target_vendor = "apple", windows)))]
mod imp {
    use super::{Path, RenameNew, Swap, io};

    pub(crate) fn swap(_new: &Path, _target: &Path) -> io::Result<Swap> {
        Ok(Swap::Unsupported)
    }

    pub(crate) fn rename_new(_from: &Path, _to: &Path) -> io::Result<RenameNew> {
        Ok(RenameNew::Unsupported)
    }
}

pub(crate) use imp::{rename_new, swap};
