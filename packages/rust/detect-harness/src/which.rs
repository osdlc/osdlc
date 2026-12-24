//! Find a binary on `PATH` without running anything, with the environment
//! passed in.

use std::ffi::OsStr;
use std::path::Path;

use crate::locations::Env;
use crate::path;
use crate::platform::Platform;

/// Whether the `PATH` entry `dir` is absolute under `platform`'s rules. On
/// `win32` that takes a drive (`C:\bin`) or a UNC prefix: `\bin` depends on
/// the current drive.
fn absolute_entry(platform: &Platform, dir: &str) -> bool {
    if platform.is_windows() {
        let b = dir.as_bytes();
        (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && matches!(b[2], b'\\' | b'/'))
            || dir.starts_with("\\\\")
            || dir.starts_with("//")
    } else {
        dir.starts_with('/')
    }
}

/// Whether `path` is absolute under `platform`'s rules.
fn absolute_on(platform: &Platform, path: &str) -> bool {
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
/// without its quotes, `Path` is read in any case, and an entry needs a drive
/// or a UNC prefix to be absolute.
///
/// A name with a path separator is checked as a path, and only when it is
/// absolute. A Windows path, such as `C:\bin`, finds nothing on a Unix host.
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
    // On Unix `.` and `..` are folded first, as the TypeScript package does.
    // A Windows path has no root on a Unix host, and resolving it would look
    // in the current folder.
    let found = |path: &Path| {
        if !path.has_root() {
            return None;
        }
        let path = path::resolve(&path.to_string_lossy());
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
        if !absolute_entry(platform, entry) {
            return None;
        }
        found(&Path::new(entry).join(OsStr::new(binary)))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_windows_path_entry_needs_a_drive_or_a_unc_prefix() {
        let on = |dir: &str| absolute_entry(&Platform::Win32, dir);
        assert!(on(r"C:\bin") && on("c:/bin") && on(r"\\host\share") && on("//host/share"));
        assert!(!on(r"\bin") && !on("/bin") && !on("C:bin") && !on("C:") && !on("bin") && !on(""));
        assert!(absolute_entry(&Platform::Linux, "/bin"));
        assert!(!absolute_entry(&Platform::Linux, r"C:\bin"));
    }

    #[cfg(unix)]
    #[test]
    fn a_windows_path_on_unix_is_not_looked_up_in_the_current_folder() {
        use std::os::unix::fs::PermissionsExt;

        // Tests run in the package folder; the file name is a whole Windows path.
        let name = format!(r"C:\detect-harness-{}\tool", std::process::id());
        std::fs::write(&name, "").unwrap();
        std::fs::set_permissions(&name, std::fs::Permissions::from_mode(0o755)).unwrap();
        let named = which(&name, &Env::new(), &Platform::Win32);

        let dir = format!(r"C:\detect-harness-{}", std::process::id());
        std::fs::create_dir(&dir).unwrap();
        std::fs::copy(&name, format!("{dir}/tool")).unwrap();
        let env = Env::from([("PATH".to_owned(), dir.clone())]);
        let on_path = which("tool", &env, &Platform::Win32);

        std::fs::remove_file(&name).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!((named, on_path), (None, None));
    }
}
