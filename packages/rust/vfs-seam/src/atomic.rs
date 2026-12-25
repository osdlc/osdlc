//! Replacing a file whole on disk: a temp file in the same directory, then a
//! rename over the target, so no reader ever sees a torn file.
//!
//! The same procedure as `etag-write`'s `write_atomic`, which has its own copy
//! and also creates the parent directories. [`replace`] with `durable` also
//! flushes the temp file before the rename and the directory after it, so the
//! new bytes and the new name both survive a power cut. On macOS that flush is
//! `F_FULLFSYNC`, a full flush of the drive's cache, and costs milliseconds,
//! which is why [`crate::Vfs::write_file`] does without it.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// Numbers the temp files of this process, so two threads writing the same
/// target start from different names.
static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

/// How many taken temp names a write steps past before it gives up.
const TEMP_ATTEMPTS: u32 = 64;

/// Writes `bytes` to `path` through a temp file and a rename. `path`'s
/// directory must exist.
///
/// Overwriting a file keeps its `0o777` mode bits on Unix, or its read-only
/// flag on Windows; a new file gets the platform default. A symlink at `path`
/// is replaced by a regular file, not written through. Every failure removes
/// the temp file.
pub(crate) fn replace(path: &Path, bytes: &[u8], durable: bool) -> io::Result<()> {
    let dir = parent_dir(path);
    let keep = fs::metadata(path)
        .ok()
        .filter(fs::Metadata::is_file)
        .map(|m| kept_permissions(&m));
    let mut attempt = 0;
    let mut tmp = loop {
        let n = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
        // Short and independent of the target's name, so a target whose name
        // is near the filesystem's limit still has room for its temp file.
        let candidate = dir.join(format!(".vfs-seam-{}-{n}.tmp", std::process::id()));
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
                if let Some(perms) = keep.clone() {
                    file.set_permissions(perms)?;
                }
                if durable {
                    // Before the rename, or a crash can leave the name
                    // pointing at bytes that never reached the disk.
                    file.sync_all()?;
                }
                break guard;
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists && attempt < TEMP_ATTEMPTS => {
                attempt += 1;
            }
            Err(e) => return Err(e),
        }
    };

    fs::rename(tmp.path(), path)?;
    tmp.disarm();

    // Best effort: Windows cannot open a directory, and a failure here costs
    // the rename's durability, not the file's contents.
    if durable && let Ok(d) = fs::File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(())
}

/// The directory that holds `path`. A bare name has the empty path as its
/// parent, which cannot be opened, so it maps to `.`.
fn parent_dir(path: &Path) -> &Path {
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

/// Removes the temp file when dropped, unless disarmed, so no early return
/// can leave one behind.
struct TempGuard {
    path: PathBuf,
    armed: bool,
}

impl TempGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn path(&self) -> &Path {
        &self.path
    }

    /// Once the rename has succeeded, the temp path names nothing.
    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempGuard {
    fn drop(&mut self) {
        if self.armed {
            // The temp file may carry the target's read-only flag, and
            // Windows refuses to delete a read-only file.
            #[cfg(windows)]
            clear_readonly(&self.path);
            let _ = fs::remove_file(&self.path);
        }
    }
}

#[cfg(windows)]
fn clear_readonly(path: &Path) {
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
