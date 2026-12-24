//! Where a stateful host keeps its files, and the shared reader for an IDE
//! companion's registry: `<runtime>/hosts/<name>/*.json`, one file per
//! running IDE or window, written by the extension or plugin that owns it.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::Value;

use crate::util::{is_within, js_len, parse_json, real_resolve};

/// Where host `name` keeps its state under `runtime_dir`:
/// `<runtime_dir>/hosts/<name>`.
pub fn host_registry_dir(runtime_dir: &Path, name: &str) -> PathBuf {
    runtime_dir.join("hosts").join(name)
}

/// Where a stateful host keeps its files: `registry_dir` as is, else
/// `<runtime_dir>/hosts/<name>`. Give one of the two.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HostStateOptions {
    /// The caller's runtime directory.
    pub runtime_dir: Option<PathBuf>,
    /// The host's own directory; wins over `runtime_dir`.
    pub registry_dir: Option<PathBuf>,
}

impl HostStateOptions {
    /// State under `<runtime_dir>/hosts/<name>`.
    pub fn runtime(runtime_dir: impl Into<PathBuf>) -> Self {
        Self {
            runtime_dir: Some(runtime_dir.into()),
            registry_dir: None,
        }
    }

    /// State in `registry_dir` itself.
    pub fn registry(registry_dir: impl Into<PathBuf>) -> Self {
        Self {
            runtime_dir: None,
            registry_dir: Some(registry_dir.into()),
        }
    }
}

/// Host `name`'s state directory under `opts`. With neither directory set,
/// `hosts/<name>` relative to the current directory.
pub fn registry_dir_of(name: &str, opts: &HostStateOptions) -> PathBuf {
    match (&opts.registry_dir, &opts.runtime_dir) {
        (Some(dir), _) => dir.clone(),
        (None, Some(runtime)) => host_registry_dir(runtime, name),
        (None, None) => host_registry_dir(Path::new(""), name),
    }
}

/// Told why an entry or a whole registry directory was skipped as untrusted.
pub type SkipReporter = Arc<dyn Fn(&str) + Send + Sync>;

/// How [`read_host_registry`] decides whom to trust.
#[derive(Clone, Default)]
pub struct RegistryTrustOptions {
    /// The uid entries must belong to: `None` is this process's (none on
    /// Windows), `Some(None)` skips the check.
    pub uid: Option<Option<u32>>,
    /// Told why something was skipped.
    pub on_skip: Option<SkipReporter>,
}

impl std::fmt::Debug for RegistryTrustOptions {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RegistryTrustOptions")
            .field("uid", &self.uid)
            .finish_non_exhaustive()
    }
}

/// Why `meta` cannot be trusted under `uid`: owned by another user, or
/// writable by group or others.
#[cfg(unix)]
fn untrusted(meta: &fs::Metadata, uid: u32) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    if meta.uid() != uid {
        return Some(format!("is owned by uid {}, not {uid}", meta.uid()));
    }
    (meta.mode() & 0o022 != 0).then(|| "is writable by group or others".to_string())
}

#[cfg(not(unix))]
fn untrusted(_meta: &fs::Metadata, _uid: u32) -> Option<String> {
    None
}

/// Entries in `dir` that `parse` accepts and whose process `alive` says
/// runs. A missing directory, an unreadable or malformed file, and a dead
/// pid are skipped.
///
/// An entry carries an endpoint and a token, so a planted one would receive
/// every session's argv and sent text. On POSIX the whole directory is
/// skipped unless it belongs to the uid and is not group- or world-writable,
/// and so is each file (checked on the open file); `on_skip` hears why.
pub fn read_host_registry<T>(
    dir: &Path,
    parse: impl Fn(&Value) -> Option<T>,
    pid: impl Fn(&T) -> i64,
    alive: impl Fn(i64) -> bool,
    opts: &RegistryTrustOptions,
) -> Vec<T> {
    let uid = match opts.uid {
        Some(uid) => uid,
        None => crate::util::current_uid(),
    };
    let skip = |reason: String| {
        if let Some(f) = &opts.on_skip {
            f(&reason);
        }
    };
    if let Some(uid) = uid {
        let Ok(meta) = fs::metadata(dir) else {
            return Vec::new();
        };
        if let Some(why) = untrusted(&meta, uid) {
            skip(format!("registry directory {} {why}", dir.display()));
            return Vec::new();
        }
    }
    let Ok(read) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = read
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".json"))
        .collect();
    names.sort();
    let mut entries = Vec::new();
    for name in names {
        let path = dir.join(&name);
        let Ok(mut file) = fs::File::open(&path) else {
            continue;
        };
        if let Some(uid) = uid {
            let Ok(meta) = file.metadata() else {
                continue;
            };
            if let Some(why) = untrusted(&meta, uid) {
                skip(format!("registry file {} {why}", path.display()));
                continue;
            }
        }
        let mut bytes = Vec::new();
        if file.read_to_end(&mut bytes).is_err() {
            continue;
        }
        let Some(entry) = parse_json(&String::from_utf8_lossy(&bytes))
            .as_ref()
            .and_then(&parse)
        else {
            continue;
        };
        if alive(pid(&entry)) {
            entries.push(entry);
        }
    }
    entries
}

/// The candidate with the deepest folder containing `cwd` (depth: the
/// length of the folder's real path), the newest `started_at` winning a tie,
/// then the earliest in list order. `None` when no folder contains `cwd`.
pub fn deepest_containing<'a, T>(
    cwd: &str,
    candidates: &'a [T],
    folders: impl Fn(&T) -> &[String],
    started_at: impl Fn(&T) -> &str,
) -> Option<&'a T> {
    let mut best: Option<(&T, usize)> = None;
    for c in candidates {
        for folder in folders(c) {
            if !is_within(cwd, folder) {
                continue;
            }
            let depth = js_len(&real_resolve(folder));
            let better = match best {
                None => true,
                Some((b, d)) => depth > d || (depth == d && started_at(c) > started_at(b)),
            };
            if better {
                best = Some((c, depth));
            }
        }
    }
    best.map(|(c, _)| c)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_entry_with_bytes_that_are_not_utf8_is_read() {
        let dir = tempfile::tempdir().expect("tempdir");
        fs::write(dir.path().join("1.json"), b"{\"pid\":1,\"app\":\"a\xffb\"}").expect("write");
        // Without the owner check a umask cannot change the answer.
        let opts = RegistryTrustOptions {
            uid: Some(None),
            ..Default::default()
        };
        let read = read_host_registry(
            dir.path(),
            |raw| raw.get("app")?.as_str().map(String::from),
            |_| 1,
            |_| true,
            &opts,
        );
        assert_eq!(read, ["a\u{fffd}b"]);
    }
}
