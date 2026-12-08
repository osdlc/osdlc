//! Submodules: `submodule update` and `submodule sync`.

use std::ffi::OsString;

use crate::Git;
use crate::failure::GitFailure;
use crate::verb::GitVerb;

/// Options for [`Git::submodule_sync`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SubmoduleSyncOptions {
    recursive: bool,
    quiet: bool,
    paths: Vec<String>,
}

impl SubmoduleSyncOptions {
    /// Every submodule, not nested ones, with git's progress lines.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--recursive`: nested submodules too.
    #[must_use]
    pub fn recursive(mut self, on: bool) -> Self {
        self.recursive = on;
        self
    }

    /// `--quiet`.
    #[must_use]
    pub fn quiet(mut self, on: bool) -> Self {
        self.quiet = on;
        self
    }

    /// Only these submodules, passed after `--`. Empty means every one.
    #[must_use]
    pub fn paths<I, S>(mut self, paths: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.paths = paths.into_iter().map(Into::into).collect();
        self
    }
}

/// `git submodule sync [--recursive] [--quiet] [-- <paths>]`.
fn submodule_sync(opts: &SubmoduleSyncOptions) -> GitVerb<()> {
    let mut argv: Vec<OsString> = vec!["submodule".into(), "sync".into()];
    if opts.recursive {
        argv.push("--recursive".into());
    }
    if opts.quiet {
        argv.push("--quiet".into());
    }
    if !opts.paths.is_empty() {
        argv.push("--".into());
        argv.extend(opts.paths.iter().map(OsString::from));
    }
    GitVerb::new(argv, &[], |_| Ok(()))
}

/// `git -c protocol.file.allow=never -c protocol.ext.allow=never submodule
/// update --init --recursive --checkout`.
fn submodule_update() -> GitVerb<()> {
    GitVerb::new(
        [
            "-c",
            "protocol.file.allow=never",
            "-c",
            "protocol.ext.allow=never",
            "submodule",
            "update",
            "--init",
            "--recursive",
            "--checkout",
        ],
        &[],
        |_| Ok(()),
    )
}

impl Git {
    /// Checks out every submodule, nested ones included, at the commit the
    /// checked-out tree pins, cloning those not yet initialised
    /// (`submodule update --init --recursive --checkout`). A repository with
    /// no submodules is exit 0 and no work.
    ///
    /// The URLs come from the tree's own `.gitmodules`, which a pull
    /// request's author controls, so the `file` and `ext` transports are
    /// refused (a local path or a command as a "URL"), by `-c` settings after
    /// the client's own. A `GIT_ALLOW_PROTOCOL` in the environment still
    /// takes precedence over these. `--checkout` ignores a
    /// `submodule.<name>.update` the tree's `.gitmodules` sets (`none`,
    /// `rebase`, `merge`, `!command`).
    ///
    /// # Errors
    /// A submodule that cannot be fetched (a refused transport included), or
    /// a pinned commit its remote does not have.
    pub fn submodule_update(&self) -> Result<(), GitFailure> {
        self.exec(submodule_update())
    }

    /// Copies each submodule's URL from `.gitmodules` into the repository's
    /// config and the submodule's `origin` remote, after `.gitmodules`
    /// changed it (`submodule sync [--recursive] [--quiet] [-- <paths>]`).
    /// A repository with no submodules is exit 0 and no work.
    ///
    /// # Errors
    /// Outside a work tree; a path that names no submodule.
    pub fn submodule_sync(&self, opts: &SubmoduleSyncOptions) -> Result<(), GitFailure> {
        self.exec(submodule_sync(opts))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use command_seam::CommandResult;
    use command_seam::testing::{FakeRunner, key_of};
    use std::sync::Arc;

    #[test]
    fn submodule_update_refuses_file_and_ext_after_the_clients_settings() {
        let runner = Arc::new(FakeRunner::from_fn(|_, _| Some(CommandResult::exited(0))));
        let g = Git::new("/r")
            .with_runner(runner.clone())
            .with_config("protocol.file.allow", "always");
        g.submodule_update().unwrap();
        assert_eq!(
            key_of(&runner.calls()[0].args),
            "-c protocol.file.allow=always -c protocol.file.allow=never \
             -c protocol.ext.allow=never submodule update --init --recursive --checkout"
        );
    }

    #[test]
    fn submodule_sync_puts_its_flags_before_the_paths() {
        let runner = Arc::new(FakeRunner::from_fn(|_, _| Some(CommandResult::exited(0))));
        let g = Git::new("/r").with_runner(runner.clone());
        g.submodule_sync(&SubmoduleSyncOptions::new()).unwrap();
        g.submodule_sync(
            &SubmoduleSyncOptions::new()
                .recursive(true)
                .quiet(true)
                .paths(["lib/a", "-odd"]),
        )
        .unwrap();
        let calls = runner.calls();
        assert_eq!(key_of(&calls[0].args), "submodule sync");
        assert_eq!(
            key_of(&calls[1].args),
            "submodule sync --recursive --quiet -- lib/a -odd"
        );
    }
}
