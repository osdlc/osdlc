//! [`Gh`]: runs verbs through a command seam.

use std::time::Instant;

use command_seam::{CommandRunner, RunOptions};
use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::error::{GhError, TimeLimit, ended};
use crate::model::{
    CheckRollup, Comment, Commit, Listing, NewStatus, PrField, PrHead, PullRequest, RepoOwner,
    Repository, Review, ReviewThread,
};
use crate::repo::{RepoSlug, Target};
use crate::verbs::{self, GraphqlVariable, Verb};

/// A `gh` client over a [`CommandRunner`].
///
/// A runner bound to a binary, such as `SpawnRunner::new("gh")`, is given the
/// arguments alone. One bound to none is given the whole command line, `gh`
/// first.
///
/// Every call has colour and prompts turned off: `NO_COLOR=1` and
/// `GH_PROMPT_DISABLED=1` are set, and `CLICOLOR_FORCE` and `GH_FORCE_TTY`,
/// which colour gh's JSON, and `GH_DEBUG` and `DEBUG` are removed.
///
/// A program that decides something from what it reads, such as whether to
/// merge, names both the repository and the host: [`with_repo`](Gh::with_repo)
/// and [`with_hostname`](Gh::with_hostname). `GH_HOST` in the environment
/// moves every call that has no host.
#[derive(Clone)]
pub struct Gh<'a> {
    runner: &'a dyn CommandRunner,
    options: RunOptions,
    target: Target,
    deadline: Option<Instant>,
}

// The options are left out: they hold the environment, tokens included.
impl std::fmt::Debug for Gh<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Gh")
            .field("target", &self.target)
            .field("deadline", &self.deadline)
            .finish_non_exhaustive()
    }
}

impl<'a> Gh<'a> {
    /// A client that runs gh through `runner`, in the process's directory and
    /// environment, with no timeout.
    pub fn new(runner: &'a dyn CommandRunner) -> Gh<'a> {
        Gh {
            runner,
            options: RunOptions::default(),
            target: Target::default(),
            deadline: None,
        }
    }

    /// What every call starts from: the directory, the environment, the
    /// timeout of one call and the process group. A verb's input replaces
    /// `input`.
    #[must_use]
    pub fn with_options(mut self, options: RunOptions) -> Gh<'a> {
        self.options = options;
        self
    }

    /// Calls are about `repo`. A call about a repository is refused without one.
    #[must_use]
    pub fn with_repo(mut self, repo: RepoSlug) -> Gh<'a> {
        self.target.repo = Some(repo);
        self
    }

    /// Calls go to this GitHub host, which may carry a port
    /// (`ghe.acme.com:8443`).
    #[must_use]
    pub fn with_hostname(mut self, hostname: impl Into<String>) -> Gh<'a> {
        self.target.hostname = Some(hostname.into());
        self
    }

    /// Every later call ends by `deadline`, whatever their number: each is
    /// given what is left, at most the options' timeout, and none is started
    /// once it has passed.
    #[must_use]
    pub fn with_deadline(mut self, deadline: Instant) -> Gh<'a> {
        self.deadline = Some(deadline);
        self
    }

    /// The repository and host calls name.
    pub fn target(&self) -> &Target {
        &self.target
    }

    /// Runs `verb` and reads what gh printed.
    ///
    /// # Errors
    /// A [`GhError`] when the call is refused, gh does not exit 0 with all of
    /// its output, or the output cannot be read.
    pub fn run<T>(&self, verb: Verb<T>) -> Result<T, GhError> {
        let mut command = verb.command()?;
        let mut options = self.options.clone();
        let mut limit = options.timeout.map_or(TimeLimit::None, TimeLimit::Call);
        if let Some(deadline) = self.deadline {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(GhError::out_of_time(verb.command_line()));
            }
            // The deadline comes before the call's own timeout: a call
            // stopped then names the deadline, not "timed out after 0 s".
            if options.timeout.is_none_or(|timeout| left < timeout) {
                options.timeout = Some(left);
                limit = TimeLimit::Deadline;
            }
        }
        options = options
            .env("NO_COLOR", "1")
            .env("GH_PROMPT_DISABLED", "1")
            .env_remove("CLICOLOR_FORCE")
            .env_remove("GH_FORCE_TTY")
            // They put response bodies, which people wrote, on stderr, where
            // failures are classified.
            .env_remove("GH_DEBUG")
            .env_remove("DEBUG");
        for (name, value) in verb.env() {
            options = options.env(*name, value);
        }
        if let Some(input) = verb.input() {
            options = options.input(input);
        }
        if self.runner.binary().is_some() {
            command.remove(0);
        }
        let result = self.runner.run(&command, &options);
        let stdout = ended(result, || verb.command_line(), limit)?;
        verb.parse(&stdout)
    }
}

/// Each verb of [`verbs`](crate::verbs) as a method that runs it on the
/// client's target. See the verb for what it asks and returns.
macro_rules! methods {
    ($($(#[$meta:meta])* fn $name:ident($($arg:ident: $type:ty),*) -> $out:ty;)*) => {
        impl Gh<'_> {
            $(
                #[doc = concat!("Runs [`verbs::", stringify!($name), "`].")]
                ///
                /// # Errors
                /// As [`Gh::run`].
                $(#[$meta])*
                pub fn $name(&self, $($arg: $type),*) -> Result<$out, GhError> {
                    self.run(verbs::$name(&self.target, $($arg),*))
                }
            )*
        }
    };
}

methods! {
    fn repo_view() -> Repository;
    fn repo_owner() -> RepoOwner;
    fn current_login() -> String;
    fn pr_view(number: u64) -> PullRequest;
    fn pr_view_with(number: u64, fields: &[PrField]) -> PullRequest;
    fn pr_check_rollup(number: u64) -> CheckRollup;
    fn open_prs_for_branch(branch: &str, limit: u32) -> Listing<PrHead>;
    fn pr_commits(number: u64) -> Listing<Commit>;
    fn pr_reviews(number: u64) -> Vec<Review>;
    fn pr_review_threads(number: u64) -> Vec<ReviewThread>;
    fn issue_comments(number: u64) -> Vec<Comment>;
    fn issue_comment_create(number: u64, body: &str) -> Comment;
    fn issue_comment_edit(comment_id: u64, body: &str) -> Comment;
    fn commit_status_create(sha: &str, status: &NewStatus) -> ();
}

impl Gh<'_> {
    /// Runs [`verbs::raw`].
    ///
    /// # Errors
    /// As [`Gh::run`].
    pub fn raw<I, S>(&self, args: I) -> Result<Vec<u8>, GhError>
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.run(verbs::raw(args))
    }

    /// Runs [`verbs::api`].
    ///
    /// # Errors
    /// As [`Gh::run`].
    pub fn api<T: DeserializeOwned + 'static>(&self, endpoint: &str) -> Result<T, GhError> {
        self.run(verbs::api(&self.target, endpoint))
    }

    /// Runs [`verbs::api_paginate`].
    ///
    /// # Errors
    /// As [`Gh::run`].
    pub fn api_paginate<T: DeserializeOwned + 'static>(
        &self,
        endpoint: &str,
    ) -> Result<Vec<T>, GhError> {
        self.run(verbs::api_paginate(&self.target, endpoint))
    }

    /// Runs [`verbs::api_write`].
    ///
    /// # Errors
    /// As [`Gh::run`].
    pub fn api_write<T: DeserializeOwned + 'static>(
        &self,
        method: &str,
        endpoint: &str,
        body: &impl Serialize,
    ) -> Result<T, GhError> {
        self.run(verbs::api_write(&self.target, method, endpoint, body))
    }

    /// Runs [`verbs::graphql`].
    ///
    /// # Errors
    /// As [`Gh::run`].
    pub fn graphql<T: DeserializeOwned + 'static>(
        &self,
        query: &str,
        variables: &[(&str, GraphqlVariable)],
    ) -> Result<T, GhError> {
        self.run(verbs::graphql(&self.target, query, variables))
    }

    /// Runs [`verbs::graphql_paginate`].
    ///
    /// # Errors
    /// As [`Gh::run`].
    pub fn graphql_paginate<T: DeserializeOwned + 'static>(
        &self,
        query: &str,
        variables: &[(&str, GraphqlVariable)],
    ) -> Result<Vec<T>, GhError> {
        self.run(verbs::graphql_paginate(&self.target, query, variables))
    }
}
