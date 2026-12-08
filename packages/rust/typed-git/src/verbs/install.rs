//! The installed git: where the clients' default runner finds git and which
//! version it reports, the crate's earlier `info` module as one function.

use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use crate::Git;
use crate::failure::{GitFailure, GitFailureKind};
use crate::runner::AbsolutePathRunner;
use crate::version::GitVersion;

/// [`git_install`]'s answer: where git is and which version it reports.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct GitInstall {
    /// The absolute path of the `git` the clients' default runner spawns.
    pub path: PathBuf,
    /// What that git's `git --version` reports: the release, and the text
    /// after `git version ` (`2.39.3 (Apple Git-146)`), platform included.
    pub version: GitVersion,
}

/// Options for [`git_install`].
#[derive(Debug, Clone, Default)]
pub struct GitInstallOptions {
    env: Vec<(OsString, OsString)>,
    timeout: Option<Duration>,
}

impl GitInstallOptions {
    /// The process's `PATH`, and a 15 s limit on `git --version`.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Sets `name` to `value` over the process's environment. Only `PATH`
    /// (and `PATHEXT` on Windows) changes where git is found.
    #[must_use]
    pub fn env(mut self, name: impl Into<OsString>, value: impl Into<OsString>) -> Self {
        self.env.push((name.into(), value.into()));
        self
    }

    /// The time limit for `git --version`; 15 s when not set.
    #[must_use]
    pub fn timeout(mut self, timeout: Duration) -> Self {
        self.timeout = Some(timeout);
        self
    }
}

/// The `git` the clients' default runner would spawn, found on an absolute
/// `PATH` entry as that runner finds it, and its version. `None` when there
/// is no such git, or it cannot be run (`not-installed`, `not-executable`),
/// so `git_install(&GitInstallOptions::new())?.is_some()` is the "is git
/// installed?" check.
///
/// It runs the path it found, so the version is that binary's, whatever
/// `PATH` says between the two steps.
///
/// # Errors
/// Any other failure of `git --version`, such as a timeout or output that is
/// not a version line.
pub fn git_install(opts: &GitInstallOptions) -> Result<Option<GitInstall>, GitFailure> {
    let mut finder = Git::new(std::env::temp_dir());
    for (name, value) in &opts.env {
        finder = finder.with_env(name, value);
    }
    let Some(path) = finder.binary_path() else {
        return Ok(None);
    };
    let mut git = finder.with_runner(Arc::new(AbsolutePathRunner::new(&path)));
    if let Some(timeout) = opts.timeout {
        git = git.with_timeout(timeout);
    }
    match git.version() {
        Ok(version) => Ok(Some(GitInstall { path, version })),
        Err(failure)
            if matches!(
                failure.kind(),
                GitFailureKind::NotInstalled | GitFailureKind::NotExecutable
            ) =>
        {
            Ok(None)
        }
        Err(failure) => Err(failure),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_on_no_absolute_path_entry_is_not_installed() {
        let got = git_install(&GitInstallOptions::new().env("PATH", "relative:.")).unwrap();
        assert_eq!(got, None);
    }

    #[test]
    fn the_git_on_path_is_found_with_its_version() {
        let found = git_install(&GitInstallOptions::new()).unwrap().unwrap();
        assert!(found.path.is_absolute(), "{found:?}");
        assert!(found.version.release >= crate::GIT_FLOOR, "{found:?}");
    }
}
