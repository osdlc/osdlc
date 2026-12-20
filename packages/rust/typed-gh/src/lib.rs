//! Typed reads and writes over the GitHub CLI, `gh`.
//!
//! [`Gh`] runs `gh` through a [`command_seam::CommandRunner`] and returns a
//! typed value or a [`GhError`]. The crate needs a `gh` binary that is signed
//! in; it reads no token itself.
//!
//! - [`Gh`]: the client, with a target repository, run options and a deadline.
//! - [`verbs`]: each call as data, so a test can fake it by its command line.
//! - [`parse_json_pages`]: reads what `gh api --paginate` prints. Paged reads
//!   pass no `--slurp`, which older gh does not have.
//!
//! # Example
//!
//! ```
//! use command_seam::CommandResult;
//! use command_seam::testing::FakeRunner;
//! use typed_gh::{Gh, RepoSlug};
//!
//! // Two pages, as gh prints them: one response after another.
//! let runner = FakeRunner::from_fn(|_, _| {
//!     Some(CommandResult::exited(0).stdout(r#"[{"n":1}][{"n":2}]"#))
//! });
//! let gh = Gh::new(&runner).with_repo(RepoSlug::parse("o/r").unwrap());
//! let rows: Vec<serde_json::Value> = gh.api_paginate("repos/{owner}/{repo}/branches")?;
//! assert_eq!(rows.len(), 2);
//! # Ok::<(), typed_gh::GhError>(())
//! ```
#![forbid(unsafe_code)]

mod client;
mod error;
mod model;
mod pages;
mod repo;
pub mod verbs;

pub use client::Gh;
pub use error::{GhError, GhFailureKind};
pub use model::{
    Actor, Check, CheckRollup, Comment, Commit, CommitStatusState, DESCRIPTION_LIMIT, Label,
    Listing, NewStatus, PR_COMMITS_LIMIT, PrField, PrHead, PullRequest, RepoOwner, Repository,
    Review, ReviewThread, ThreadComment,
};
pub use pages::parse_json_pages;
pub use repo::{RepoSlug, Target};
pub use verbs::{GraphqlVariable, Verb};

// Runs the README's code blocks as doc-tests.
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
struct ReadmeDoctests;
