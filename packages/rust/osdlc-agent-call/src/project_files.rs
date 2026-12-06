//! Project files held for the length of a call: a JSON key set, the
//! original bytes kept in a lock file and put back afterwards.

use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::js;
use crate::plan::ProjectFileEdit;

const LOCK_SUFFIX: &str = ".agent-call.lock";

/// An unreadable lock is stale only once it is this old.
const UNREADABLE_LOCK_AGE: Duration = Duration::from_secs(10);

/// The lock file's record. The TypeScript twin writes the same fields, so a
/// run of one can take over a stale lock of the other.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LockRecord {
    pid: Value,
    /// Original bytes (base64), `null` when the file did not exist.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    original: Option<Value>,
    /// The first directory this call created, removed again if still empty.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    created_dir: Option<Value>,
    /// True once the original is captured; absent means nothing was modified
    /// yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    captured: Option<bool>,
}

/// Whether a process with this pid is running (on unix; elsewhere every pid
/// counts as alive, so a stale lock is left for a person).
fn pid_alive(pid: f64) -> bool {
    if pid.fract() != 0.0 || pid <= 0.0 || pid > f64::from(i32::MAX) {
        return false;
    }
    #[cfg(unix)]
    {
        #[allow(clippy::cast_possible_truncation, reason = "checked to fit")]
        let Some(pid) = rustix::process::Pid::from_raw(pid as i32) else {
            return false;
        };
        match rustix::process::test_kill_process(pid) {
            Ok(()) => true,
            Err(e) => e == rustix::io::Errno::PERM,
        }
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn restore_from(file: &Path, record: &LockRecord) -> io::Result<()> {
    if record.captured != Some(true) {
        return Ok(());
    }
    match record.original.as_ref().and_then(Value::as_str) {
        None => match fs::remove_file(file) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        },
        Some(original) => {
            let bytes = STANDARD
                .decode(original)
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
            fs::write(file, bytes)
        }
    }
}

fn remove_dir_if_empty(dir: Option<&Path>) {
    if let Some(dir) = dir {
        let _ = fs::remove_dir(dir);
    }
}

fn read_record(path: &Path) -> Option<LockRecord> {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
}

/// `mkdir -p` that reports the first directory it created.
fn make_dirs(dir: &Path) -> io::Result<Option<PathBuf>> {
    let mut first_missing = None;
    let mut probe = Some(dir);
    while let Some(p) = probe {
        if p.as_os_str().is_empty() || p.exists() {
            break;
        }
        first_missing = Some(p.to_path_buf());
        probe = p.parent();
    }
    fs::create_dir_all(dir)?;
    Ok(first_missing)
}

/// Puts a project file back when the call ends.
pub(crate) struct Restore {
    file: PathBuf,
    lock: PathBuf,
    record: LockRecord,
    dir_to_remove: Option<PathBuf>,
}

impl Restore {
    /// Puts the original bytes back (or deletes what was created), then
    /// drops the lock. When the restore fails the lock stays: it holds the
    /// original bytes for a stale takeover or a person.
    pub(crate) fn release(self) {
        if restore_from(&self.file, &self.record).is_err() {
            return;
        }
        let owner = read_record(&self.lock).map(|r| r.pid);
        if owner == Some(Value::from(std::process::id())) {
            let _ = fs::remove_file(&self.lock);
        }
        remove_dir_if_empty(self.dir_to_remove.as_deref());
    }
}

/// Applies one edit: sets `edit.key` in the JSON file `edit.path` (relative
/// to `cwd`), keeping other keys, for as long as the call runs. Returns what
/// puts the original bytes back.
///
/// The lock file `<path>.agent-call.lock` is created exclusively and holds
/// the owner pid and the original bytes. A hard kill leaves both files
/// behind; the next call finds a lock whose pid is dead, restores the
/// original from it and takes the lock over.
///
/// # Errors
/// A message when another live call holds the lock, the existing file is not
/// a JSON object, or a file operation failed.
#[allow(clippy::too_many_lines, reason = "the lock protocol, step by step")]
pub(crate) fn apply_project_file(cwd: &Path, edit: &ProjectFileEdit) -> Result<Restore, String> {
    if !cwd.is_dir() {
        return Err(format!(
            "working directory {} does not exist",
            cwd.display()
        ));
    }
    let file = cwd.join(&edit.path);
    let mut lock_name = file.clone().into_os_string();
    lock_name.push(LOCK_SUFFIX);
    let lock = PathBuf::from(lock_name);
    let parent = file.parent().unwrap_or(cwd);
    let created_dir = make_dirs(parent).map_err(|e| e.to_string())?;
    let fail = |message: String| {
        remove_dir_if_empty(created_dir.as_deref());
        message
    };

    let mut inherited_dir: Option<PathBuf> = None;
    let mut attempt = 0;
    let mut handle = loop {
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock)
        {
            Ok(handle) => break handle,
            Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(fail(e.to_string())),
            Err(_) => {}
        }
        let record = read_record(&lock);
        // An empty or garbled lock is a creator that died (or is still
        // writing) between create and write; it is stale only once it has
        // aged.
        let pid = record.as_ref().and_then(|r| r.pid.as_f64());
        let unreadable = pid.is_none();
        let aged = unreadable
            && fs::metadata(&lock)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| SystemTime::now().duration_since(t).ok())
                .is_some_and(|age| age > UNREADABLE_LOCK_AGE);
        let held = if unreadable {
            !aged
        } else {
            pid.is_some_and(pid_alive)
        };
        if held {
            let owner = match record.as_ref().map(|r| &r.pid) {
                None | Some(Value::Null) => String::new(),
                Some(pid) => format!(" (pid {})", js::js_string(Some(pid))),
            };
            let lock_base = lock
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            return Err(fail(format!(
                "{} is in use by another agent-call run in {}{owner}. If no run is active, check {} and delete {lock_base}.",
                edit.path,
                cwd.display(),
                edit.path
            )));
        }
        if attempt > 0 {
            return Err(fail(format!(
                "could not take over the stale lock {}",
                lock.display()
            )));
        }
        // Stale: the owner died. Rename the lock away: only one racer wins
        // the rename, and only the winner restores. A loser gets NotFound
        // and retries the exclusive create.
        let mut stale_name = lock.clone().into_os_string();
        stale_name.push(format!(".{}.stale", std::process::id()));
        let stale = PathBuf::from(stale_name);
        match fs::rename(&lock, &stale) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(fail(e.to_string())),
        }
        attempt += 1;
        let taken = read_record(&stale);
        // Same dead record we judged (an unreadable one stays unreadable),
        // else the lock was replaced between our read and the rename: put it
        // back.
        let put_back = |stale: &Path| {
            let _ = fs::hard_link(stale, &lock);
            let _ = fs::remove_file(stale);
        };
        if taken.as_ref().map(|r| &r.pid) != record.as_ref().map(|r| &r.pid) {
            put_back(&stale);
            return Err(fail(format!(
                "could not take over the stale lock {}",
                lock.display()
            )));
        }
        if let Some(taken) = taken {
            if let Err(e) = restore_from(&file, &taken) {
                // Keep the record: it holds the original bytes.
                put_back(&stale);
                return Err(fail(e.to_string()));
            }
            inherited_dir = taken
                .created_dir
                .as_ref()
                .and_then(Value::as_str)
                .map(PathBuf::from);
        }
        let _ = fs::remove_file(&stale);
    };

    let dir_to_remove = created_dir.clone().or(inherited_dir);
    let mut restore = Restore {
        file: file.clone(),
        lock: lock.clone(),
        record: LockRecord {
            pid: Value::from(std::process::id()),
            ..LockRecord::default()
        },
        dir_to_remove: dir_to_remove.clone(),
    };
    let result = (|| -> Result<(), String> {
        handle
            .write_all(js::stringify_ser(&restore.record).as_bytes())
            .map_err(|e| e.to_string())?;
        drop(handle);

        let original = match fs::read(&file) {
            Ok(bytes) => Some(bytes),
            Err(e) if e.kind() == io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.to_string()),
        };
        let text = original
            .as_ref()
            .map(|b| String::from_utf8_lossy(b).into_owned());
        let content = edit.edited(text.as_deref()).map_err(|e| e.to_string())?;
        restore.record.original = Some(
            original
                .as_ref()
                .map_or(Value::Null, |b| Value::String(STANDARD.encode(b))),
        );
        restore.record.created_dir = Some(dir_to_remove.as_ref().map_or(Value::Null, |d| {
            Value::String(d.to_string_lossy().into_owned())
        }));
        restore.record.captured = Some(true);
        fs::write(&lock, js::stringify_ser(&restore.record)).map_err(|e| e.to_string())?;
        fs::write(&file, content).map_err(|e| e.to_string())?;
        Ok(())
    })();
    match result {
        Ok(()) => Ok(restore),
        Err(message) => {
            restore.release();
            Err(message)
        }
    }
}
