//! Throwaway git repositories for tests, behind the `testing` feature:
//! production code should not reach a temp-directory maker through a git
//! client. Add it to a crate's dev-dependencies:
//!
//! ```toml
//! [dev-dependencies]
//! typed-git = { version = "0.25", features = ["testing"] }
//! ```
//!
//! It is general on purpose. Conventions that belong to one consuming
//! project, such as a directory layout or a ref namespace, go in that
//! project's own wrapper around these helpers.
//!
//! ```
//! # fn main() -> Result<(), typed_git::testing::FixtureError> {
//! use typed_git::testing::{MakeGitFixtureOptions, make_git_fixture};
//!
//! let repo = make_git_fixture(&MakeGitFixtureOptions::new())?;
//! let sha = repo.commit("first", &[("src/lib.rs", "// hi\n")])?;
//! assert_eq!(repo.git().resolve_ref("HEAD")?, Some(sha));
//! # Ok(())
//! # }
//! ```

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use crate::client::{CallOptions, Git};
use crate::failure::GitFailure;
use crate::paths::absolute;

/// A fixed author and committer identity, supplied through the environment
/// rather than written into the repository config. The dates are pinned
/// because they are the two inputs to a commit object that would otherwise
/// move every run.
///
/// Only identity is isolated. A fixture also turns off `commit.gpgsign` and
/// `core.autocrlf` in its own config (and clones with `-c
/// core.autocrlf=false`), so a file git checks out reads back as committed,
/// on Windows too. The rest of the developer's global and system config
/// still applies (`core.hooksPath`, `init.templateDir`, …), and so does
/// `core.autocrlf` in a clone a test makes itself. A suite that must not see
/// that config sets `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_NOSYSTEM` itself, for
/// example through the identity option.
pub const IDENTITY: [(&str, &str); 6] = [
    ("GIT_AUTHOR_NAME", "Fixture"),
    ("GIT_AUTHOR_EMAIL", "fixture@example.invalid"),
    ("GIT_AUTHOR_DATE", "2020-01-01T00:00:00+0000"),
    ("GIT_COMMITTER_NAME", "Fixture"),
    ("GIT_COMMITTER_EMAIL", "fixture@example.invalid"),
    ("GIT_COMMITTER_DATE", "2020-01-01T00:00:00+0000"),
];

/// Why a fixture could not be made or committed to.
#[derive(Debug, thiserror::Error)]
pub enum FixtureError {
    /// A directory or file could not be made.
    #[error("typed-git fixture: {0}")]
    Io(#[from] io::Error),
    /// A git command failed.
    #[error(transparent)]
    Git(#[from] GitFailure),
    /// A commit left no `HEAD` behind.
    #[error("typed-git fixture: the commit produced no HEAD")]
    NoHead,
}

/// Per-commit overrides, for a suite that needs commits at distinct times.
#[derive(Clone, Debug, Default)]
pub struct FixtureCommit {
    date: Option<String>,
    env: Vec<(String, String)>,
}

impl FixtureCommit {
    /// No overrides.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Both `GIT_AUTHOR_DATE` and `GIT_COMMITTER_DATE` for this commit. Set
    /// it rather than the two variables by hand: a commit whose two dates
    /// disagree has a different sha from one where they match.
    #[must_use]
    pub fn date(mut self, date: impl Into<String>) -> Self {
        self.date = Some(date.into());
        self
    }

    /// A further environment entry for this commit only, over the date.
    #[must_use]
    pub fn env(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.env.push((name.into(), value.into()));
        self
    }
}

/// A temp repository and the client bound to it. Dropping it removes the
/// directory.
#[derive(Debug)]
pub struct GitFixture {
    dir: PathBuf,
    git: Git,
}

/// A client at `dir` under `identity`, or [`IDENTITY`]. `init` and `clone`
/// run through it too, so a `GIT_CONFIG_GLOBAL` in the identity also keeps
/// out what they read, such as `init.templateDir`.
fn client_at(dir: &Path, identity: Option<&[(String, String)]>) -> Git {
    match identity {
        Some(identity) => Git::new(dir).with_envs(identity.iter().cloned()),
        None => Git::new(dir).with_envs(IDENTITY),
    }
}

impl GitFixture {
    /// Wraps `dir`, which already holds a repository, and `git`, the client
    /// at it.
    fn at(dir: PathBuf, git: Git, bare: bool) -> Result<Self, FixtureError> {
        // A developer with `commit.gpgsign = true` globally would otherwise
        // fail every fixture commit, on their machine only, and Git for
        // Windows' system `core.autocrlf = true` would write the files git
        // checks out with CRLF, so they would not read back as written. A
        // bare store has no commits made in it and no files checked out.
        if !bare {
            git.raw_checked(["config", "commit.gpgsign", "false"])?;
            git.raw_checked(["config", "core.autocrlf", "false"])?;
        }
        Ok(Self { dir, git })
    }

    /// Absolute path of the working tree (or of a bare store).
    #[must_use]
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// A client rooted at [`dir`](Self::dir), carrying the fixture identity
    /// as its environment, so every call through it runs under the pinned
    /// identity, a suite's own calls included.
    #[must_use]
    pub fn git(&self) -> &Git {
        &self.git
    }

    /// Writes `files` (paths relative to [`dir`](Self::dir)), stages
    /// everything, commits, and answers the new `HEAD` sha.
    ///
    /// # Errors
    /// A file that cannot be written, or a failed git command.
    pub fn commit(&self, message: &str, files: &[(&str, &str)]) -> Result<String, FixtureError> {
        self.commit_with(message, files, &FixtureCommit::new())
    }

    /// [`commit`](Self::commit) with per-commit overrides.
    ///
    /// # Errors
    /// A file that cannot be written, or a failed git command.
    pub fn commit_with(
        &self,
        message: &str,
        files: &[(&str, &str)],
        opts: &FixtureCommit,
    ) -> Result<String, FixtureError> {
        for (relative, content) in files {
            let path = self.dir.join(relative);
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::write(path, content)?;
        }
        let mut call = CallOptions::new();
        if let Some(date) = &opts.date {
            call = call
                .env("GIT_AUTHOR_DATE", date)
                .env("GIT_COMMITTER_DATE", date);
        }
        call = call.envs(opts.env.iter().cloned());
        let git = self.git.with_call(&call);
        git.raw_checked(["add", "--all", "--", "."])?;
        git.raw_checked([
            "commit",
            "--quiet",
            "--allow-empty",
            &format!("--message={message}"),
        ])?;
        git.resolve_ref("HEAD")?.ok_or(FixtureError::NoHead)
    }

    /// Removes the directory now. Dropping the fixture does the same.
    pub fn cleanup(self) {}
}

impl Drop for GitFixture {
    fn drop(&mut self) {
        // Best effort: a directory a test already removed is not a failure.
        let _ = fs::remove_dir_all(&self.dir);
    }
}

/// Where a fixture is made, and who authors in it.
#[derive(Clone, Debug, Default)]
pub struct MakeGitFixtureOptions {
    dir: Option<PathBuf>,
    parent: Option<PathBuf>,
    prefix: Option<String>,
    identity: Option<Vec<(String, String)>>,
    initial_branch: Option<String>,
    bare: bool,
}

impl MakeGitFixtureOptions {
    /// A fresh temp directory, branch `main`, the [`IDENTITY`] authors.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Use this exact directory rather than making one. The fixture still
    /// removes it, so do not point it at anything you want to keep.
    #[must_use]
    pub fn dir(mut self, dir: impl Into<PathBuf>) -> Self {
        self.dir = Some(dir.into());
        self
    }

    /// Make the temp directory under `parent` instead of the system temp
    /// directory, so two related repositories share one parent.
    #[must_use]
    pub fn parent(mut self, parent: impl Into<PathBuf>) -> Self {
        self.parent = Some(parent.into());
        self
    }

    /// Prefix for the generated directory name.
    #[must_use]
    pub fn prefix(mut self, prefix: impl Into<String>) -> Self {
        self.prefix = Some(prefix.into());
        self
    }

    /// Replace the pinned [`IDENTITY`] wholesale.
    #[must_use]
    pub fn identity<I, K, V>(mut self, identity: I) -> Self
    where
        I: IntoIterator<Item = (K, V)>,
        K: Into<String>,
        V: Into<String>,
    {
        self.identity = Some(
            identity
                .into_iter()
                .map(|(k, v)| (k.into(), v.into()))
                .collect(),
        );
        self
    }

    /// Initial branch name; `main` when not set.
    #[must_use]
    pub fn initial_branch(mut self, branch: impl Into<String>) -> Self {
        self.initial_branch = Some(branch.into());
        self
    }

    /// Make a bare store rather than a working tree.
    #[must_use]
    pub fn bare(mut self, bare: bool) -> Self {
        self.bare = bare;
        self
    }
}

/// Makes (or adopts) the directory a fixture will live in.
fn fixture_dir(
    dir: Option<&Path>,
    parent: Option<&Path>,
    prefix: Option<&str>,
    fallback_prefix: &str,
) -> io::Result<PathBuf> {
    if let Some(dir) = dir {
        fs::create_dir_all(dir)?;
        return Ok(absolute(dir));
    }
    let parent = parent.map_or_else(std::env::temp_dir, absolute);
    fs::create_dir_all(&parent)?;
    let made = tempfile::Builder::new()
        .prefix(prefix.unwrap_or(fallback_prefix))
        .tempdir_in(parent)?;
    Ok(made.keep())
}

/// An initialised repository, by default under the system temp directory.
///
/// # Errors
/// A directory that cannot be made, or a failed `git init`.
pub fn make_git_fixture(opts: &MakeGitFixtureOptions) -> Result<GitFixture, FixtureError> {
    let dir = fixture_dir(
        opts.dir.as_deref(),
        opts.parent.as_deref(),
        opts.prefix.as_deref(),
        "typed-git-fixture-",
    )?;
    let branch = opts.initial_branch.as_deref().unwrap_or("main");
    let mut init = vec![
        "init".to_string(),
        "--quiet".to_string(),
        format!("--initial-branch={branch}"),
    ];
    if opts.bare {
        init.push("--bare".to_string());
    }
    let git = client_at(&dir, opts.identity.as_deref());
    let made = git.raw_checked(init);
    if let Err(failure) = made {
        let _ = fs::remove_dir_all(&dir);
        return Err(failure.into());
    }
    GitFixture::at(dir, git, opts.bare)
}

/// Options for [`make_origin_and_checkout`].
#[derive(Clone, Debug, Default)]
pub struct MakeOriginAndCheckoutOptions {
    initial_branch: Option<String>,
    files: Option<Vec<(String, String)>>,
    parent: Option<PathBuf>,
    identity: Option<Vec<(String, String)>>,
}

impl MakeOriginAndCheckoutOptions {
    /// Branch `main`, a `README.md`, the system temp directory.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Initial branch name; `main` when not set.
    #[must_use]
    pub fn initial_branch(mut self, branch: impl Into<String>) -> Self {
        self.initial_branch = Some(branch.into());
        self
    }

    /// Files in the origin's first commit; a `README.md` when not set.
    #[must_use]
    pub fn files<I, K, V>(mut self, files: I) -> Self
    where
        I: IntoIterator<Item = (K, V)>,
        K: Into<String>,
        V: Into<String>,
    {
        self.files = Some(
            files
                .into_iter()
                .map(|(k, v)| (k.into(), v.into()))
                .collect(),
        );
        self
    }

    /// Make both repositories under `parent`. The fixtures remove the two
    /// repositories, not `parent`.
    #[must_use]
    pub fn parent(mut self, parent: impl Into<PathBuf>) -> Self {
        self.parent = Some(parent.into());
        self
    }

    /// Replace the pinned [`IDENTITY`] wholesale.
    #[must_use]
    pub fn identity<I, K, V>(mut self, identity: I) -> Self
    where
        I: IntoIterator<Item = (K, V)>,
        K: Into<String>,
        V: Into<String>,
    {
        self.identity = Some(
            identity
                .into_iter()
                .map(|(k, v)| (k.into(), v.into()))
                .collect(),
        );
        self
    }
}

/// What [`make_origin_and_checkout`] makes. Dropping it removes both.
#[derive(Debug)]
pub struct OriginAndCheckout {
    /// The checkout, a clone of `origin`. Declared first, so it is removed
    /// first.
    pub checkout: GitFixture,
    /// The origin, with one commit.
    pub origin: GitFixture,
}

/// An origin repository with one commit, plus a clone of it: the setup
/// tests of fetch, push and worktree behaviour need. Use
/// [`make_bare_and_worker`] when the second repository must have its own
/// history.
///
/// # Errors
/// A directory that cannot be made, or a failed git command.
pub fn make_origin_and_checkout(
    opts: &MakeOriginAndCheckoutOptions,
) -> Result<OriginAndCheckout, FixtureError> {
    let branch = opts.initial_branch.as_deref().unwrap_or("main");
    let mut origin_opts = MakeGitFixtureOptions::new()
        .prefix("typed-git-origin-")
        .initial_branch(branch);
    origin_opts.parent.clone_from(&opts.parent);
    origin_opts.identity.clone_from(&opts.identity);
    let origin = make_git_fixture(&origin_opts)?;
    let files: Vec<(&str, &str)> = match &opts.files {
        Some(files) => files
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect(),
        None => vec![("README.md", "fixture\n")],
    };
    origin.commit("initial", &files)?;

    let dir = fixture_dir(None, opts.parent.as_deref(), None, "typed-git-checkout-")?;
    // `-c`, as the clone has no config of its own until it is made: its
    // first checkout must not take the machine's `core.autocrlf` either.
    let git = client_at(&dir, opts.identity.as_deref());
    let cloned = git
        .clone()
        .with_config("core.autocrlf", "false")
        .raw_checked([
            "clone".as_ref(),
            "--quiet".as_ref(),
            "--branch".as_ref(),
            branch.as_ref(),
            "--".as_ref(),
            origin.dir().as_os_str(),
            ".".as_ref(),
        ] as [&std::ffi::OsStr; 7]);
    if let Err(failure) = cloned {
        let _ = fs::remove_dir_all(&dir);
        return Err(failure.into());
    }
    let checkout = GitFixture::at(dir, git, false)?;
    Ok(OriginAndCheckout { checkout, origin })
}

/// Options for [`make_bare_and_worker`].
#[derive(Clone, Debug, Default)]
pub struct MakeBareAndWorkerOptions {
    remote_name: Option<String>,
    parent: Option<PathBuf>,
    initial_branch: Option<String>,
    identity: Option<Vec<(String, String)>>,
}

impl MakeBareAndWorkerOptions {
    /// Remote `origin`, branch `main`, a fresh temp parent.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Name the worker knows the store by; `origin` when not set.
    #[must_use]
    pub fn remote_name(mut self, name: impl Into<String>) -> Self {
        self.remote_name = Some(name.into());
        self
    }

    /// Shared parent for both; a fresh temp directory when not set.
    ///
    /// Dropping the pair removes this whole directory, also when you pass
    /// it, with everything else in it.
    #[must_use]
    pub fn parent(mut self, parent: impl Into<PathBuf>) -> Self {
        self.parent = Some(parent.into());
        self
    }

    /// Initial branch name; `main` when not set.
    #[must_use]
    pub fn initial_branch(mut self, branch: impl Into<String>) -> Self {
        self.initial_branch = Some(branch.into());
        self
    }

    /// Replace the pinned [`IDENTITY`] wholesale.
    #[must_use]
    pub fn identity<I, K, V>(mut self, identity: I) -> Self
    where
        I: IntoIterator<Item = (K, V)>,
        K: Into<String>,
        V: Into<String>,
    {
        self.identity = Some(
            identity
                .into_iter()
                .map(|(k, v)| (k.into(), v.into()))
                .collect(),
        );
        self
    }
}

/// What [`make_bare_and_worker`] makes. Dropping it removes
/// [`parent`](Self::parent) and everything in it.
#[derive(Debug)]
pub struct BareAndWorker {
    /// The bare store, `<parent>/store.git`.
    pub bare: GitFixture,
    /// The worker, `<parent>/worker`, naming the store as a remote.
    pub worker: GitFixture,
    /// The name the worker knows the store by.
    pub remote_name: String,
    /// The directory both repositories live in.
    pub parent: PathBuf,
}

impl Drop for BareAndWorker {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.parent);
    }
}

/// A bare store plus an independently initialised worker that names it as a
/// remote.
///
/// Not a clone: the worker starts with no history and no upstream, and its
/// first push is a real first push into an empty store. Both live under one
/// parent, which dropping the pair removes, also one the caller passed.
///
/// # Errors
/// A directory that cannot be made, or a failed git command.
pub fn make_bare_and_worker(
    opts: &MakeBareAndWorkerOptions,
) -> Result<BareAndWorker, FixtureError> {
    let parent = match &opts.parent {
        Some(parent) => {
            let parent = absolute(parent);
            fs::create_dir_all(&parent)?;
            parent
        }
        None => fixture_dir(None, None, Some("typed-git-pair-"), "")?,
    };
    let remote_name = opts
        .remote_name
        .clone()
        .unwrap_or_else(|| "origin".to_string());
    let branch = opts.initial_branch.as_deref().unwrap_or("main");
    let mut bare_opts = MakeGitFixtureOptions::new()
        .dir(parent.join("store.git"))
        .bare(true)
        .initial_branch(branch);
    bare_opts.identity.clone_from(&opts.identity);
    let mut worker_opts = MakeGitFixtureOptions::new()
        .dir(parent.join("worker"))
        .initial_branch(branch);
    worker_opts.identity.clone_from(&opts.identity);
    let bare = make_git_fixture(&bare_opts)?;
    let worker = make_git_fixture(&worker_opts)?;
    worker.git().raw_checked([
        "remote".as_ref(),
        "add".as_ref(),
        remote_name.as_ref(),
        bare.dir().as_os_str(),
    ] as [&std::ffi::OsStr; 4])?;
    Ok(BareAndWorker {
        bare,
        worker,
        remote_name,
        parent,
    })
}
