//! Hooks a host uses to constrain what a session may spawn.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// What is about to be spawned, after profile and request are merged.
#[derive(Debug, Clone)]
pub struct ResolvedSpawn {
    /// The executable to run.
    pub program: PathBuf,
    /// Its arguments, the profile's first.
    pub args: Vec<String>,
    /// The directory it starts in.
    pub cwd: PathBuf,
}

/// Filters the environment a child starts with. Runs last, so it can also
/// remove what the host set.
pub trait EnvPolicy: Send + Sync {
    /// Edits `env`, the variables the child will start with.
    fn filter(&self, env: &mut BTreeMap<String, String>);
}

/// Allows or refuses a spawn.
pub trait SpawnPolicy: Send + Sync {
    /// `Err(reason)` refuses the spawn. The request's `env` is not visible
    /// here; a policy that must constrain it overrides [`check_env`](Self::check_env).
    /// A `program` without a `/` is looked up on the child's `PATH`, which that
    /// `env` can set. When the asked folder is not a directory, this is called a
    /// second time, after `check_env`, with the folder used instead. The last call
    /// describes the spawn.
    ///
    /// # Errors
    ///
    /// The reason the spawn is refused.
    fn check(&self, spawn: &ResolvedSpawn) -> Result<(), String>;

    /// Checks `SpawnRequest::env` alone (not the profile's or the host's), after
    /// the first [`check`](Self::check); `Err(reason)` refuses the spawn. The default allows all.
    ///
    /// # Errors
    ///
    /// The reason the spawn is refused.
    fn check_env(&self, _env: &BTreeMap<String, String>) -> Result<(), String> {
        Ok(())
    }
}

/// Passes the environment through unchanged.
#[derive(Debug, Default, Clone, Copy)]
pub struct InheritEnv;

impl EnvPolicy for InheritEnv {
    fn filter(&self, _env: &mut BTreeMap<String, String>) {}
}

/// Removes the named variables.
#[derive(Debug, Clone)]
pub struct StripEnv(pub Vec<String>);

impl EnvPolicy for StripEnv {
    fn filter(&self, env: &mut BTreeMap<String, String>) {
        for k in &self.0 {
            env.remove(k);
        }
    }
}

/// Allows every spawn.
#[derive(Debug, Default, Clone, Copy)]
pub struct AllowAll;

impl SpawnPolicy for AllowAll {
    fn check(&self, _: &ResolvedSpawn) -> Result<(), String> {
        Ok(())
    }
}

/// Allows a spawn only when its cwd is one of the given directories exactly (not
/// a subdirectory), compared after symlink resolution, so `/tmp/x` matches
/// `/private/tmp/x` on macOS. The set is fixed; for a changing one, such as
/// worktrees, implement [`SpawnPolicy`] over a live source.
#[derive(Debug, Clone)]
pub struct CwdAllowlist {
    dirs: Vec<PathBuf>,
}

impl CwdAllowlist {
    /// An allowlist of `dirs`, each resolved through symlinks now. One that cannot
    /// be resolved, by a permission say, is left out. One that does not exist is kept.
    #[must_use]
    pub fn new<I, P>(dirs: I) -> Self
    where
        I: IntoIterator<Item = P>,
        P: AsRef<Path>,
    {
        Self {
            dirs: dirs.into_iter().filter_map(|d| real(d.as_ref())).collect(),
        }
    }
}

impl SpawnPolicy for CwdAllowlist {
    fn check(&self, spawn: &ResolvedSpawn) -> Result<(), String> {
        if real(&spawn.cwd).is_some_and(|cwd| self.dirs.contains(&cwd)) {
            Ok(())
        } else {
            // As asked: the resolved path would tell where a link leads.
            Err(format!("cwd not permitted: {}", spawn.cwd.display()))
        }
    }
}

/// `p` with its symlinks resolved. Of a path that does not exist, the part that
/// does, so that a folder on the list is still found there once it is gone. `None`
/// when it cannot be told where `p` leads, as when the real path is too long to
/// name, or names nothing: the system still opens such a folder.
fn real(p: &Path) -> Option<PathBuf> {
    match p.canonicalize() {
        Ok(real) => return Some(real),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && !p.exists() => {}
        Err(_) => return None,
    }
    match (p.parent(), p.file_name()) {
        // A bare name is in the current folder.
        (Some(parent), Some(name)) if parent.as_os_str().is_empty() => {
            Some(real(Path::new("."))?.join(name))
        }
        (Some(parent), Some(name)) => Some(real(parent)?.join(name)),
        _ => Some(p.to_path_buf()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spawn_in(cwd: &Path) -> ResolvedSpawn {
        ResolvedSpawn {
            program: "/bin/sh".into(),
            args: vec![],
            cwd: cwd.into(),
        }
    }

    #[test]
    fn allowlist_matches_through_symlinks_and_refuses_others() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let policy = CwdAllowlist::new([a.path()]);
        assert!(policy.check(&spawn_in(a.path())).is_ok());
        assert!(policy.check(&spawn_in(b.path())).is_err());
    }

    #[test]
    fn a_folder_that_is_gone_is_still_the_one_on_the_list() {
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("link");
        let gone = dir.path().join("where-it-leads/gone");
        std::fs::create_dir_all(&gone).unwrap();
        std::os::unix::fs::symlink(dir.path().join("where-it-leads"), &link).unwrap();
        let policy = CwdAllowlist::new([link.join("gone")]);
        std::fs::remove_dir(&gone).unwrap();
        assert!(policy.check(&spawn_in(&link.join("gone"))).is_ok());
        let why = policy.check(&spawn_in(&link)).unwrap_err();
        assert!(!why.contains("where-it-leads"), "{why}");

        let here = std::env::current_dir().unwrap();
        let policy = CwdAllowlist::new([here.join("no-such-folder")]);
        assert!(policy.check(&spawn_in(Path::new("no-such-folder"))).is_ok());
    }

    /// `bad/s/s/s/out` leads to `good`, and the folder it is in goes deeper than
    /// `PATH_MAX`: the system opens it, but nothing can name its real path.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_listed_folder_replaced_by_a_link_too_deep_to_resolve_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let top = dir.path().canonicalize().unwrap();
        let script = r#"set -e; top=$PWD; d=$(printf 'd%.0s' $(seq 200)); mkdir good bad; cd bad
for i in 1 2 3; do mkdir -p $d/$d/$d/$d/$d/$d/$d/$d; ln -s $d/$d/$d/$d/$d/$d/$d/$d s; cd -P s; done
ln -s "$top/good" out"#;
        let made = std::process::Command::new("bash")
            .args(["-c", script])
            .current_dir(&top)
            .status();
        assert!(made.unwrap().success());
        std::fs::create_dir(top.join("proj")).unwrap();
        let policy = CwdAllowlist::new([top.join("proj")]);
        assert!(policy.check(&spawn_in(&top.join("proj"))).is_ok());
        std::fs::remove_dir(top.join("proj")).unwrap();
        std::os::unix::fs::symlink("bad/s/s/s/out", top.join("proj")).unwrap();
        assert!(top.join("proj").is_dir());
        assert!(policy.check(&spawn_in(&top.join("proj"))).is_err());
        assert!(CwdAllowlist::new([top.join("proj")]).dirs.is_empty());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_folder_that_opens_though_its_real_path_names_nothing_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let gone = dir.path().join("gone");
        std::fs::create_dir(&gone).unwrap();
        // An open folder still opens through its descriptor once it is removed.
        let open = std::fs::File::open(&gone).unwrap();
        std::fs::remove_dir(&gone).unwrap();
        let link = dir.path().join("link");
        let fd = std::os::fd::AsRawFd::as_raw_fd(&open);
        std::os::unix::fs::symlink(format!("/proc/self/fd/{fd}"), &link).unwrap();
        assert!(link.is_dir() && link.canonicalize().is_err());
        let list = CwdAllowlist::new([&link]);
        assert!(list.check(&spawn_in(&link)).is_err());
        let list = CwdAllowlist::new([dir.path()]);
        assert!(list.check(&spawn_in(&link)).is_err());
    }

    #[test]
    fn strip_env_removes_named_keys() {
        let mut env = BTreeMap::from([("A".into(), "1".into()), ("B".into(), "2".into())]);
        StripEnv(vec!["A".into()]).filter(&mut env);
        assert_eq!(env.keys().collect::<Vec<_>>(), ["B"]);
    }
}
