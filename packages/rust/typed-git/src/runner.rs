//! The default runner: a binary found on absolute `PATH` entries only, run
//! through command-seam's [`SpawnRunner`].

use std::ffi::{OsStr, OsString};

use command_seam::{
    CommandResult, CommandRunner, EnvMode, RunObserver, RunOptions, SpawnProblem, SpawnRunner,
    StopReason, which_absolute,
};

/// The `PATH` a child with `PATH` removed searches: `_PATH_DEFPATH`, as
/// `execvp` does.
pub(crate) const DEFAULT_PATH: &str = if cfg!(windows) { "" } else { "/usr/bin:/bin" };

/// A [`CommandRunner`] that finds a bare binary name on the absolute entries
/// of `PATH` only, and runs the absolute path found through command-seam's
/// [`SpawnRunner`].
///
/// A relative or empty `PATH` entry (`.`, `bin`, the empty entry of `a::b`)
/// is looked up from the child's working directory, so without this a file
/// named `git` planted in a checkout could run in place of the real binary.
/// This is the TypeScript twin's default, `spawnRunner('git', {
/// absolutePathOnly: true })`.
///
/// The lookup runs on each call, on the `PATH` the child will see: the
/// call's environment over the process's. A binary that is not found is a
/// failed spawn, which classifies as `not-installed`. A binary given as a
/// path (it holds a separator) is run as given.
#[derive(Debug, Clone)]
pub struct AbsolutePathRunner {
    binary: OsString,
}

impl AbsolutePathRunner {
    /// A runner for `binary`, found on absolute `PATH` entries.
    pub fn new(binary: impl Into<OsString>) -> Self {
        Self {
            binary: binary.into(),
        }
    }

    /// The runner [`Git`](crate::Git) uses unless given another: `git`, found
    /// on absolute `PATH` entries.
    pub fn git() -> Self {
        Self::new("git")
    }

    /// The executable a call with `opts` would run, or `None` when there is
    /// none on an absolute `PATH` entry.
    fn target(&self, opts: &RunOptions) -> Option<std::path::PathBuf> {
        let named = |key: &OsStr| {
            if cfg!(windows) {
                key.to_string_lossy().eq_ignore_ascii_case("PATH")
            } else {
                key == "PATH"
            }
        };
        let path: Option<OsString> = match &opts.env {
            EnvMode::Inherit => None,
            EnvMode::Extend(vars) => match vars.iter().rev().find(|(k, _)| named(k)) {
                Some((_, Some(value))) => Some(value.clone()),
                Some((_, None)) => Some(DEFAULT_PATH.into()),
                None => None,
            },
            EnvMode::Replace(vars) => Some(
                vars.iter()
                    .rev()
                    .find(|(k, _)| named(k))
                    .map_or_else(|| DEFAULT_PATH.into(), |(_, v)| v.clone()),
            ),
        };
        which_absolute(&self.binary, path.as_deref())
    }

    fn not_found(&self) -> CommandResult {
        CommandResult::stopped(StopReason::Spawn(SpawnProblem::NotFound)).stop_details(
            None,
            Some(format!(
                "spawn {} ENOENT: not found on an absolute PATH entry",
                self.binary.to_string_lossy()
            )),
        )
    }
}

impl CommandRunner for AbsolutePathRunner {
    fn binary(&self) -> Option<&OsStr> {
        Some(&self.binary)
    }

    fn run(&self, args: &[OsString], opts: &RunOptions) -> CommandResult {
        match self.target(opts) {
            Some(file) => SpawnRunner::new(file).run(args, opts),
            None => self.not_found(),
        }
    }

    fn run_observed(
        &self,
        args: &[OsString],
        opts: &RunOptions,
        observer: &mut dyn RunObserver,
    ) -> CommandResult {
        match self.target(opts) {
            Some(file) => SpawnRunner::new(file).run_observed(args, opts, observer),
            None => self.not_found(),
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn a_relative_path_entry_does_not_supply_the_binary() {
        let dir = tempfile::tempdir().unwrap();
        let planted = dir.path().join("git");
        fs::write(&planted, "#!/bin/sh\necho planted-git-ran\n").unwrap();
        fs::set_permissions(&planted, fs::Permissions::from_mode(0o755)).unwrap();
        let real = std::env::var_os("PATH").unwrap_or_default();
        for prefix in [".:", ":"] {
            let mut path = OsString::from(prefix);
            path.push(&real);
            let opts = RunOptions::in_dir(dir.path()).env("PATH", &path);
            let r = AbsolutePathRunner::git().run(&command_seam::args(["--version"]), &opts);
            assert!(!r.stdout_lossy().contains("planted-git-ran"), "{prefix}");
            assert!(r.stdout_lossy().starts_with("git version "), "{prefix}");
        }
    }

    #[test]
    fn a_binary_on_no_absolute_entry_is_a_failed_spawn() {
        let dir = tempfile::tempdir().unwrap();
        let opts = RunOptions::in_dir(dir.path()).env("PATH", "relative/bin:.");
        let r = AbsolutePathRunner::git().run(&command_seam::args(["--version"]), &opts);
        assert_eq!(
            r.stop().map(|s| s.reason),
            Some(StopReason::Spawn(SpawnProblem::NotFound))
        );
    }
}
