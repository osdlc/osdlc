//! Shell profile detection: `$SHELL`, `/etc/shells` and `PATH`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// A launchable shell or command. Hosts add their own through
/// [`crate::HostConfig::extra_profiles`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    /// Short unique name, the file name for a detected shell (`zsh`).
    pub id: String,
    /// The name to show; the id for a detected shell.
    pub name: String,
    /// The executable.
    pub path: PathBuf,
    /// Arguments after the program; `["-l"]` for every detected shell.
    pub args: Vec<String>,
    /// Variables set for the child, over the host's and under the request's.
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    /// True for the login shell named by `$SHELL`.
    #[serde(default)]
    pub is_default: bool,
    /// When true, a spawn request's `args` follow [`Profile::args`]
    /// (`claude-resume` takes a session id this way); when false they are
    /// ignored. [`crate::SpawnPolicy`] sees the merged argv and validates them.
    #[serde(default)]
    pub takes_args: bool,
}

const KNOWN: &[&str] = &["zsh", "bash", "fish", "sh", "nu", "pwsh"];

/// Detects profiles from `$SHELL`, `/etc/shells` and `PATH`.
#[must_use]
pub fn detect_profiles() -> Vec<Profile> {
    detect_profiles_from(
        std::env::var("SHELL").ok().as_deref(),
        &std::fs::read_to_string("/etc/shells").unwrap_or_default(),
        std::env::var_os("PATH").as_deref().unwrap_or_default(),
    )
}

/// [`detect_profiles`] with its inputs passed in. `$SHELL` comes first and is
/// the default; a path whose id is taken, or that is not a file, is dropped.
#[must_use]
pub fn detect_profiles_from(
    shell_env: Option<&str>,
    etc_shells: &str,
    path_var: &std::ffi::OsStr,
) -> Vec<Profile> {
    let mut found: Vec<Profile> = Vec::new();
    let mut add = |path: PathBuf, is_default: bool| {
        let Some(id) = path.file_name().and_then(|n| n.to_str()).map(str::to_owned) else {
            return;
        };
        if !path.is_file() || found.iter().any(|p| p.id == id) {
            return;
        }
        found.push(Profile {
            name: id.clone(),
            id,
            path,
            args: vec!["-l".into()],
            env: BTreeMap::new(),
            is_default,
            takes_args: false,
        });
    };
    if let Some(s) = shell_env.filter(|s| !s.is_empty()) {
        add(PathBuf::from(s), true);
    }
    for line in etc_shells.lines().map(str::trim) {
        if line.starts_with('/') {
            add(PathBuf::from(line), false);
        }
    }
    for dir in std::env::split_paths(path_var) {
        for name in KNOWN {
            add(Path::new(&dir).join(name), false);
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn fake_shell(dir: &Path, name: &str) -> PathBuf {
        let p = dir.join(name);
        std::fs::write(&p, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        p
    }

    #[test]
    fn shell_env_first_then_etc_shells_then_path_without_duplicates() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let zsh = fake_shell(a.path(), "zsh");
        let bash = fake_shell(a.path(), "bash");
        fake_shell(b.path(), "fish");
        fake_shell(b.path(), "zsh"); // same id as $SHELL: dropped
        let etc = format!("# comment\n{}\n/no/such/shell\n", bash.display());
        let path = std::env::join_paths([b.path()]).unwrap();
        let got = detect_profiles_from(zsh.to_str(), &etc, &path);
        let ids: Vec<_> = got.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, ["zsh", "bash", "fish"]);
        assert!(got[0].is_default && !got[1].is_default);
        assert_eq!(got[0].path, zsh);
        assert_eq!(got[2].args, ["-l"]);
    }

    #[test]
    fn nothing_found_is_empty() {
        assert!(detect_profiles_from(None, "", "".as_ref()).is_empty());
    }
}
