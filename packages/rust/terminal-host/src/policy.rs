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
    ///
    /// # Errors
    ///
    /// The reason the spawn is refused.
    fn check(&self, spawn: &ResolvedSpawn) -> Result<(), String>;

    /// Checks `SpawnRequest::env` alone (not the profile's or the host's), after
    /// [`check`](Self::check); `Err(reason)` refuses the spawn. The default allows all.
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
    /// An allowlist of `dirs`, each resolved through symlinks now.
    #[must_use]
    pub fn new<I, P>(dirs: I) -> Self
    where
        I: IntoIterator<Item = P>,
        P: AsRef<Path>,
    {
        Self {
            dirs: dirs.into_iter().map(|d| real(d.as_ref())).collect(),
        }
    }
}

impl SpawnPolicy for CwdAllowlist {
    fn check(&self, spawn: &ResolvedSpawn) -> Result<(), String> {
        let cwd = real(&spawn.cwd);
        if self.dirs.contains(&cwd) {
            Ok(())
        } else {
            Err(format!("cwd not permitted: {}", cwd.display()))
        }
    }
}

fn real(p: &Path) -> PathBuf {
    p.canonicalize().unwrap_or_else(|_| p.to_path_buf())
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
    fn strip_env_removes_named_keys() {
        let mut env = BTreeMap::from([("A".into(), "1".into()), ("B".into(), "2".into())]);
        StripEnv(vec!["A".into()]).filter(&mut env);
        assert_eq!(env.keys().collect::<Vec<_>>(), ["B"]);
    }
}
