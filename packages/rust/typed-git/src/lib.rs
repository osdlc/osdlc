//! A typed client over the `git` command line. The Rust twin of
//! `@osdlc/typed-git`.
//!
//! [`Git`] is bound to a working directory and runs git through a
//! [`command_seam::CommandRunner`]. Each verb declares which exit codes mean
//! "asked and answered: not there"; those come back as a value (`Ok(None)`,
//! `Ok(vec![])`, `Ok(false)`), and every other failure is a classified
//! [`GitFailure`] that names the command, git's own words and a
//! [`GitFailureKind`] to branch on. A run that never exited, or whose output
//! was cut short, is a failure whatever the verb declares.
//!
//! - The contract: absence is an answer, failure is a [`GitFailure`], and
//!   [`Git::raw`] skips the checks. [`SoftResult::soft`] reads a git failure
//!   as the absence value.
//! - The runner: [`AbsolutePathRunner`] by default (git on absolute `PATH`
//!   entries only), any [`CommandRunner`](command_seam::CommandRunner) by
//!   [`Git::with_runner`], [`WithoutRepositoryVars`] to drop a hook's
//!   `GIT_DIR`.
//! - What every call carries: environment changes, `-c` settings, a timeout,
//!   an output cap and a process group, set on the client with `with_*` or
//!   per call with [`CallOptions`] and [`Git::with_call`].
//! - git versions: verbs that need a newer git check it once per runner
//!   ([`GitFeature`], [`GIT_FLOOR`], [`Git::version`]).
//! - Without running git: remote URLs ([`parse_remote_url`],
//!   [`parse_remote_repo`], [`read_remote`], [`same_repo`]) and checkouts on
//!   disk ([`checkout_root`], [`discover_checkouts`]).
//! - `testing` (feature `testing`): throwaway repositories for tests.
//!
//! # Example
//!
//! ```
//! use typed_git::{Git, GitFailureKind};
//!
//! # fn main() -> Result<(), Box<dyn std::error::Error>> {
//! let dir = tempfile::tempdir()?;
//! let git = Git::new(dir.path());
//!
//! // Outside a repository: an answer for `top_level`, a failure for `current_branch`.
//! assert_eq!(git.top_level()?, None);
//! let err = git.current_branch().unwrap_err();
//! assert_eq!(err.kind(), GitFailureKind::NotARepo);
//!
//! git.raw_checked(["init", "--quiet", "--initial-branch=main"])?;
//! assert_eq!(git.current_branch()?, Some("main".to_string()));
//! assert_eq!(git.config_get("no.such-key", None)?, None);
//! assert!(!git.has_history()?);
//! # Ok(())
//! # }
//! ```
#![forbid(unsafe_code)]

mod checkout_root;
mod client;
mod env;
mod failure;
mod features;
mod git_dirs;
mod git_url;
mod hosted;
mod paths;
mod remote_match;
mod remote_url;
mod runner;
mod soft;
#[cfg(feature = "testing")]
pub mod testing;
mod verb;
mod verbs;
mod version;

pub use checkout_root::{
    CheckoutScan, DEFAULT_MAX_DEPTH, DEFAULT_WARN_AFTER, DiscoverCheckoutsOptions, checkout_root,
    discover_checkouts, scan_for_checkouts,
};
pub use client::{CallOptions, Git};
pub use env::{
    REPOSITORY_VARS, WithoutRepositoryVars, git_config_env, git_config_env_over, hooks_off_env,
    hooks_off_env_over,
};
pub use failure::{GitFailure, GitFailureKind, classify_git_failure};
pub use features::{GIT_FLOOR, GitFeature, UnsupportedGit, git_supports};
pub use git_dirs::{
    CommonDirSource, DotGitKind, GitDirs, GitDirsFs, InvalidGitLink, ResolveGitDirsOptions,
    StdGitDirsFs, resolve_git_dirs,
};
pub use git_url::{
    CloneProtocol, GitHostInfo, RemoteRepo, RepoRef, git_ssh_url, parse_git_url, parse_remote_repo,
    parse_repo_ref,
};
pub use remote_match::{
    RepoCoordinate, SshAliasResolver, SshResolver, is_ssh_remote, read_remote, read_remote_with,
    same_repo, ssh_alias_resolver,
};
pub use remote_url::{RemoteCoordinate, parse_remote_url};
pub use runner::AbsolutePathRunner;
pub use soft::{Absence, SoftResult};
pub use verbs::*;
pub use version::{GitRelease, GitVersion, ParseGitVersionError, parse_git_version};

// Runs the README's code blocks as doc-tests.
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
struct ReadmeDoctests;
