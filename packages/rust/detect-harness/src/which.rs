//! Find a binary on `PATH` without running anything, with the environment
//! passed in.

use std::ffi::OsStr;
use std::path::Path;

use crate::locations::Env;
use crate::platform::Platform;

/// Whether `path` is absolute under `platform`'s rules.
pub(crate) fn absolute_on(platform: &Platform, path: &str) -> bool {
    if platform.is_windows() {
        let b = path.as_bytes();
        (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && matches!(b[2], b'\\' | b'/'))
            || path.starts_with('\\')
            || path.starts_with('/')
    } else {
        path.starts_with('/')
    }
}

/// The resolved path of `binary` on `env`'s `PATH`, or `None`.
///
/// Only absolute `PATH` entries are searched. Detection runs inside a project
/// that may not be trusted, and a relative or empty entry would find a file
/// the project ships. Only `env` is read, never this process's environment,
/// and a missing `PATH` finds nothing. On `win32` a quoted entry counts
/// without its quotes and `Path` is read in any case.
///
/// A name with a path separator is checked as a path, and only when it is
/// absolute.
///
/// Each lookup goes through `command_seam::which`, so what counts as an
/// executable is that crate's rule. On Windows it tries the `PATHEXT`
/// suffixes of this process's environment, not of `env`: the one place
/// `env` is not the whole story (the TypeScript package passes `env`'s).
pub fn which(binary: &str, env: &Env, platform: &Platform) -> Option<String> {
    let read = |name: &str| -> Option<&String> {
        if platform.is_windows() {
            env.iter()
                .find(|(k, _)| k.to_uppercase() == name)
                .map(|(_, v)| v)
        } else {
            env.get(name)
        }
    };
    let found = |path: &Path| {
        command_seam::which(path, None, None).map(|p| p.to_string_lossy().into_owned())
    };
    if binary.contains('/') || binary.contains('\\') {
        return if absolute_on(platform, binary) {
            found(Path::new(binary))
        } else {
            None
        };
    }
    if binary.is_empty() {
        return None;
    }
    let path = read("PATH")?;
    let delimiter = if platform.is_windows() { ';' } else { ':' };
    path.split(delimiter).find_map(|entry| {
        let entry = if platform.is_windows() {
            entry
                .strip_prefix('"')
                .and_then(|e| e.strip_suffix('"'))
                .unwrap_or(entry)
        } else {
            entry
        };
        if !absolute_on(platform, entry) {
            return None;
        }
        found(&Path::new(entry).join(OsStr::new(binary)))
    })
}
