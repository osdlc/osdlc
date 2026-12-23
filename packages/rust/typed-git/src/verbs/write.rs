//! Writes: `commit`, config writes, branch deletion, `merge` and `rebase`
//! with their conflict outcomes, `revert`, `gc` and `maintenance run`; the
//! path-limited `commit_only`; and `revert_only`, which reverts one commit
//! and commits it.
//!
//! `merge`, `rebase` and `rebase --continue` are the verbs where a non-zero
//! exit carries the answer: a conflict is the outcome a caller asked about,
//! not a failure to report. So exit 1 is declared absent and the parse turns
//! it into a [`IntegrationConflict`].
//!
//! That is only safe because the parse looks past the exit code. Measured
//! against git 2.50.1:
//!
//! ```text
//! git merge, conflict                     1   (stdout carries the report)
//! git merge, unknown ref                  1   (stdout empty)
//! git merge, a hook refused the commit    1   (stdout may say "Auto-merging")
//! git merge, would overwrite local edits  2
//! git merge, merge already in progress    128
//! git merge, unrelated histories          128
//! git merge, outside a repository         128
//! git rebase, conflict                    1
//! git rebase --continue, still conflicted 1
//! git rebase --continue, next pick would
//!   overwrite an untracked file           1   (stdout names the last commit)
//! git rebase --continue, a tracked file
//!   has an unstaged change                1   ("You must edit all merge conflicts")
//! git rebase, index already unmerged      1   (stdout says "<path>: needs merge")
//! git rebase, unknown ref                 128
//! git rebase/merge --abort, none running  128
//! ```
//!
//! An unknown ref exits 1 exactly like a conflict, so the exit code alone
//! cannot tell them apart. What does is a line of git's conflict report on
//! stdout ([`CONFLICT_REPORT`]). Output there without one is progress git
//! printed before it failed for another reason.
//!
//! That check, `fast_forward`, `already_up_to_date` and the conflict list
//! read git's text. That text is translatable, so `merge`, `rebase` and
//! `rebase_continue` run with `LC_ALL=C`, and a caller's locale does not
//! change an outcome. They run with `GIT_MERGE_VERBOSITY=2` too, git's
//! default, because `merge.verbosity=0` can leave the report out.
//!
//! None of these commands reads a path list, so none of them can mistake a
//! branch named like a directory for a path: they take no `--` after their
//! revisions. `revert` reads its arguments as revisions only, so it takes
//! none either; `revert_only` reads the reverted commit's paths with
//! [`commit_paths`](crate::Git::commit_paths), which ends its revision with
//! `--`.

use std::collections::HashSet;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::LazyLock;

use command_seam::CommandResult;
use regex::Regex;

use crate::Git;
use crate::client::CallOptions;
use crate::failure::GitFailure;
use crate::verb::{
    GitVerb, Unreadable, answered, config_key, positional, state_failure, trimmed_or_none,
};
use crate::verbs::ConfigScope;
use crate::verbs::HasStagedChangesOptions;
use crate::verbs::repo::git_paths as git_paths_verb;
use crate::verbs::status::has_staged_changes as has_staged_changes_verb;

/// The child env that makes git print English, whatever the caller's locale.
const C_LOCALE: (&str, &str) = ("LC_ALL", "C");

/// The child env that makes a merge print its conflicts, whatever
/// `merge.verbosity` says: git's default level. At 0 a rebase of the apply
/// backend stops on a conflict without a word of it.
const CONFLICTS_SHOWN: (&str, &str) = ("GIT_MERGE_VERBOSITY", "2");

// ── commit ──────────────────────────────────────────────────────────────────

/// Where [`Git::commit`] takes the message from: exactly one source.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CommitMessage {
    /// `-m <subject>`, and a second `-m <body>`, which git renders as the
    /// body after a blank line.
    Inline {
        /// The subject, as the first `-m`.
        subject: String,
        /// The body, as a second `-m`.
        body: Option<String>,
    },
    /// `-F <path>`: the whole message from a file.
    File(PathBuf),
    /// `-F -`: the whole message, fed on stdin, so no temp file is needed.
    /// The bytes reach git unchanged (git's default `whitespace` cleanup
    /// still applies, exactly as for a file): a missing trailing newline is
    /// not added here, git adds it.
    Stdin(Vec<u8>),
}

impl CommitMessage {
    /// `-m <subject>`.
    pub fn subject(subject: impl Into<String>) -> Self {
        Self::Inline {
            subject: subject.into(),
            body: None,
        }
    }

    /// `-m <subject> -m <body>`.
    pub fn subject_and_body(subject: impl Into<String>, body: impl Into<String>) -> Self {
        Self::Inline {
            subject: subject.into(),
            body: Some(body.into()),
        }
    }

    /// `-F <path>`.
    pub fn file(path: impl Into<PathBuf>) -> Self {
        Self::File(path.into())
    }

    /// `-F -`, with `text` on stdin.
    pub fn stdin(text: impl Into<Vec<u8>>) -> Self {
        Self::Stdin(text.into())
    }
}

/// Flags for [`Git::commit`], shared by every message source.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CommitOptions {
    allow_empty: bool,
    amend: bool,
    no_verify: bool,
    signoff: bool,
    author: Option<String>,
    paths: Option<Vec<PathBuf>>,
}

impl CommitOptions {
    /// No flags: commit everything staged.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--allow-empty`: commit even when nothing is staged.
    #[must_use]
    pub fn allow_empty(mut self, on: bool) -> Self {
        self.allow_empty = on;
        self
    }

    /// `--amend`: replace the previous commit rather than adding one.
    #[must_use]
    pub fn amend(mut self, on: bool) -> Self {
        self.amend = on;
        self
    }

    /// `--no-verify`: skip the commit hooks.
    #[must_use]
    pub fn no_verify(mut self, on: bool) -> Self {
        self.no_verify = on;
        self
    }

    /// `--signoff`: append a `Signed-off-by` trailer.
    #[must_use]
    pub fn signoff(mut self, on: bool) -> Self {
        self.signoff = on;
        self
    }

    /// `--author=<author>`, `Name <email>`: commit as this author, with the
    /// configured committer.
    #[must_use]
    pub fn author(mut self, author: impl Into<String>) -> Self {
        self.author = Some(author.into());
        self
    }

    /// `-- <paths…>`: commit only these paths, as `git commit <paths>` does.
    /// Their current working-tree content is committed, and anything else
    /// staged stays staged and out of the commit. Each path must be known to
    /// git (tracked, or staged), or git refuses.
    ///
    /// An empty list is refused before git runs: git would read `commit --`
    /// as no paths and commit everything staged.
    #[must_use]
    pub fn paths<I, P>(mut self, paths: I) -> Self
    where
        I: IntoIterator<Item = P>,
        P: Into<PathBuf>,
    {
        self.paths = Some(paths.into_iter().map(Into::into).collect());
        self
    }
}

/// Commit with an inline message, a message file, or a stdin message.
///
/// `absent: []`. A failing commit hook is a failure, not an answer. Its
/// output goes to stdout, so a caller that must report it reads
/// [`GitFailure::detail`], which holds both streams.
fn commit(message: &CommitMessage, opts: &CommitOptions) -> Result<GitVerb<()>, GitFailure> {
    if opts.paths.as_ref().is_some_and(Vec::is_empty) {
        return Err(GitFailure::refused(
            "typed-git: commit: paths is empty; omit it to commit everything staged".into(),
        ));
    }
    let mut argv = vec![OsString::from("commit")];
    for (on, flag) in [
        (opts.allow_empty, "--allow-empty"),
        (opts.amend, "--amend"),
        (opts.no_verify, "--no-verify"),
        (opts.signoff, "--signoff"),
    ] {
        if on {
            argv.push(flag.into());
        }
    }
    if let Some(author) = &opts.author {
        argv.push(format!("--author={author}").into());
    }
    let mut input = None;
    match message {
        CommitMessage::Inline { subject, body } => {
            argv.extend(["-m".into(), subject.into()]);
            if let Some(body) = body {
                argv.extend(["-m".into(), body.into()]);
            }
        }
        CommitMessage::File(path) => argv.extend(["-F".into(), path.into()]),
        CommitMessage::Stdin(text) => {
            argv.extend(["-F".into(), "-".into()]);
            input = Some(text.clone());
        }
    }
    if let Some(paths) = &opts.paths {
        argv.push("--".into());
        argv.extend(paths.iter().map(OsString::from));
    }
    let verb = GitVerb::new(argv, &[], |_| Ok(()));
    Ok(match input {
        Some(input) => verb.input(input),
        None => verb,
    })
}

/// HEAD's sha (`rev-parse --verify --quiet HEAD`), where HEAD must name a
/// commit: an unborn HEAD (exit 1) is an `exit` failure carrying `none`, not
/// an answer. [`Git::commit_only`], [`Git::revert_only`] and
/// [`Git::cached_checkout`] read it.
pub(crate) fn head_sha(none: String) -> GitVerb<String> {
    GitVerb::new(
        ["rev-parse", "--verify", "--quiet", "HEAD"],
        &[1],
        move |r| trimmed_or_none(r).ok_or_else(|| Unreadable::saying(none.clone())),
    )
}

// ── revert ──────────────────────────────────────────────────────────────────

/// Whether a failed `git revert --no-commit` left the tree changed: a
/// conflict (exit 1) applies what it can and stops. Every other refusal
/// (local changes it would overwrite, a rev that does not resolve, a merge
/// without a mainline) exits 128 before it changes anything, so there is
/// nothing to roll back, and rolling back could drop the user's own edits.
/// [`Git::revert_only`] refuses an operation already under way itself,
/// before git runs. The twin's `revertLeftChanges`.
fn revert_left_changes(failure: &GitFailure) -> bool {
    failure.exit_code() == Some(1)
}

/// One step of [`Git::revert_only`] that failed, for its rollback report:
/// the command and its message, as [`GitFailure::describe`] gives them, then
/// its real exit code unless the message is that code already
/// (`git commit: exit 1` for a hook that printed nothing). The twin's
/// `failedStep`.
fn failed_step(failure: &GitFailure) -> String {
    let line = failure.describe();
    match failure.exit_code() {
        Some(code) if failure.message() != format!("exit {code}") => {
            format!("{line} (exit {code})")
        }
        _ => line,
    }
}

/// The marker files of an operation git stopped part-way, which
/// [`Git::revert_only`] refuses to start over: a merge, a cherry-pick, a
/// revert, a rebase or `git am` (both under `rebase-apply`), and the
/// sequencer of a multi-commit cherry-pick or revert. Its rollback would
/// otherwise commit a merge, take a cherry-pick's author, or delete the
/// sequencer with `revert --quit`. The twin's `REVERT_ONLY_MARKERS`.
const REVERT_ONLY_MARKERS: [&str; 6] = [
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "rebase-merge",
    "rebase-apply",
    "sequencer",
];

/// `opts` with `--author=<author>` when one is given.
fn with_author(opts: CommitOptions, author: Option<&str>) -> CommitOptions {
    match author {
        Some(author) => opts.author(author),
        None => opts,
    }
}

/// Options for [`Git::revert`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RevertOptions {
    no_commit: bool,
    mainline: Option<u32>,
}

impl RevertOptions {
    /// Revert and commit, as git does by default.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--no-commit`: apply the inverse change to the index and the working
    /// tree and stop, so the caller commits it, or a part of it, itself.
    #[must_use]
    pub fn no_commit(mut self, on: bool) -> Self {
        self.no_commit = on;
        self
    }

    /// `-m <n>`: for a merge commit, the parent (from 1) to revert to. 0 is
    /// refused.
    #[must_use]
    pub fn mainline(mut self, parent: u32) -> Self {
        self.mainline = Some(parent);
        self
    }
}

/// `git revert --no-edit [--no-commit] [-m <n>] <rev>`.
fn revert(rev: &str, opts: &RevertOptions) -> Result<GitVerb<()>, GitFailure> {
    let mut argv: Vec<OsString> = vec!["revert".into(), "--no-edit".into()];
    if opts.no_commit {
        argv.push("--no-commit".into());
    }
    match opts.mainline {
        Some(0) => {
            return Err(GitFailure::refused(
                "typed-git: revert: mainline must be a positive integer (got 0)".to_string(),
            ));
        }
        Some(n) => {
            argv.push("-m".into());
            argv.push(n.to_string().into());
        }
        None => {}
    }
    argv.push(positional("revert", "rev", rev)?);
    Ok(GitVerb::new(argv, &[], |_| Ok(())))
}

// ── maintenance ─────────────────────────────────────────────────────────────

/// Options for [`Git::maintenance_run`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MaintenanceRunOptions {
    tasks: Vec<String>,
    auto: bool,
    quiet: bool,
}

impl MaintenanceRunOptions {
    /// The tasks `maintenance.<task>.enabled` turns on (`gc` by default).
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--task=<task>` for each: `gc`, `commit-graph`, `prefetch`,
    /// `loose-objects`, `incremental-repack`, `pack-refs`. A task that starts
    /// with `-` is refused.
    #[must_use]
    pub fn tasks<I, S>(mut self, tasks: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.tasks = tasks.into_iter().map(Into::into).collect();
        self
    }

    /// `--auto`: run only the tasks whose thresholds say they are due.
    #[must_use]
    pub fn auto(mut self, on: bool) -> Self {
        self.auto = on;
        self
    }

    /// `--quiet`.
    #[must_use]
    pub fn quiet(mut self, on: bool) -> Self {
        self.quiet = on;
        self
    }
}

/// `git maintenance run [--auto] [--quiet] [--task=<task>…]`.
fn maintenance_run(opts: &MaintenanceRunOptions) -> Result<GitVerb<()>, GitFailure> {
    let mut argv: Vec<OsString> = vec!["maintenance".into(), "run".into()];
    if opts.auto {
        argv.push("--auto".into());
    }
    if opts.quiet {
        argv.push("--quiet".into());
    }
    for task in &opts.tasks {
        let mut flag = OsString::from("--task=");
        flag.push(positional("maintenance_run", "tasks", task)?);
        argv.push(flag);
    }
    Ok(GitVerb::new(argv, &[], |_| Ok(())))
}

// ── config and branches ─────────────────────────────────────────────────────

/// `git config [--scope] <key> <value>`, the write twin of `config_get`.
fn config_set(
    key: &str,
    value: &str,
    scope: Option<ConfigScope>,
) -> Result<GitVerb<()>, GitFailure> {
    let mut argv = vec![OsString::from("config")];
    argv.extend(scope.map(|s| OsString::from(s.flag())));
    argv.push(positional("config_set", "key", key)?);
    argv.push(value.into());
    Ok(GitVerb::new(argv, &[], |_| Ok(())))
}

/// `git config [--<scope>] --add <key> <value>`.
fn config_add(
    key: &str,
    value: &str,
    scope: Option<ConfigScope>,
) -> Result<GitVerb<()>, GitFailure> {
    let mut argv = vec![OsString::from("config")];
    argv.extend(scope.map(|s| OsString::from(s.flag())));
    argv.push("--add".into());
    argv.push(config_key("config_add", key)?);
    argv.push(value.into());
    Ok(GitVerb::new(argv, &[], |_| Ok(())))
}

/// `git config [--<scope>] --unset-all <key>`: `true` when something was
/// removed, `false` when the key was not set (exit 5).
fn config_unset_all(key: &str, scope: Option<ConfigScope>) -> Result<GitVerb<bool>, GitFailure> {
    let mut argv = vec![OsString::from("config")];
    argv.extend(scope.map(|s| OsString::from(s.flag())));
    argv.push("--unset-all".into());
    argv.push(config_key("config_unset_all", key)?);
    Ok(GitVerb::new(argv, &[5], |r| Ok(answered(r))))
}

/// `git config --remove-section <name>`: `true` when removed, `false` when
/// there was no such section. `absent: [128]` also covers "not a
/// repository", which git spells the same way.
fn config_remove_section(name: &str) -> Result<GitVerb<bool>, GitFailure> {
    Ok(GitVerb::new(
        [
            OsString::from("config"),
            "--remove-section".into(),
            positional("config_remove_section", "name", name)?,
        ],
        &[128],
        |r| Ok(answered(r)),
    ))
}

/// `git branch -d|-D <name>`.
fn delete_branch(name: &str, force: bool) -> Result<GitVerb<()>, GitFailure> {
    Ok(GitVerb::new(
        [
            OsString::from("branch"),
            (if force { "-D" } else { "-d" }).into(),
            positional("delete_branch", "name", name)?,
        ],
        &[],
        |_| Ok(()),
    ))
}

// ── gc ──────────────────────────────────────────────────────────────────────

/// What `gc` does with unreachable objects.
#[derive(Debug, Clone, PartialEq, Eq)]
enum GcPrune {
    Before(String),
    Never,
}

/// Options for [`Git::gc`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GcOptions {
    auto: bool,
    aggressive: bool,
    prune: Option<GcPrune>,
    quiet: bool,
}

impl GcOptions {
    /// Plain `git gc`, pruning as `gc.pruneExpire` says.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--auto`: do nothing unless git's thresholds say housekeeping is due.
    /// With git's default `gc.autoDetach=true`, the work then runs in the
    /// background after the call returns. A caller about to delete or reuse
    /// the repository sets `gc.autoDetach=false` (with
    /// [`CallOptions::config`]) or leaves `auto` off.
    #[must_use]
    pub fn auto(mut self, on: bool) -> Self {
        self.auto = on;
        self
    }

    /// `--aggressive`: optimize harder, at much more time.
    #[must_use]
    pub fn aggressive(mut self, on: bool) -> Self {
        self.aggressive = on;
        self
    }

    /// `--prune=<date>`, for a date such as `now` or `2.weeks.ago`. An empty
    /// date is refused before git runs.
    #[must_use]
    pub fn prune(mut self, date: impl Into<String>) -> Self {
        self.prune = Some(GcPrune::Before(date.into()));
        self
    }

    /// `--no-prune`: keep every unreachable object.
    #[must_use]
    pub fn no_prune(mut self) -> Self {
        self.prune = Some(GcPrune::Never);
        self
    }

    /// `--quiet`: suppress the progress report.
    #[must_use]
    pub fn quiet(mut self, on: bool) -> Self {
        self.quiet = on;
        self
    }
}

/// `git gc [--auto] [--aggressive] [--prune=<date> | --no-prune] [--quiet]`.
fn gc(opts: &GcOptions) -> Result<GitVerb<()>, GitFailure> {
    let mut argv = vec![OsString::from("gc")];
    if opts.auto {
        argv.push("--auto".into());
    }
    if opts.aggressive {
        argv.push("--aggressive".into());
    }
    match &opts.prune {
        Some(GcPrune::Never) => argv.push("--no-prune".into()),
        Some(GcPrune::Before(date)) if date.is_empty() => {
            return Err(GitFailure::refused("typed-git: gc: prune is empty".into()));
        }
        Some(GcPrune::Before(date)) => argv.push(format!("--prune={date}").into()),
        None => {}
    }
    if opts.quiet {
        argv.push("--quiet".into());
    }
    Ok(GitVerb::new(argv, &[], |_| Ok(())))
}

// ── integration ─────────────────────────────────────────────────────────────

/// A conflicted `merge`, `rebase` or `rebase_continue`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct IntegrationConflict {
    /// A best-effort read of git's own report, each path once. git has no
    /// parseable form for rename/rename or rename/delete, so it can be empty
    /// on a real conflict. Ask `ls-files -u` or `diff --diff-filter=U` for
    /// the authoritative list.
    pub conflicts: Vec<String>,
    /// The paths git's rerere says it resolved from a recorded resolution
    /// (`Resolved '<path>' using previous resolution.` on stderr), in git's
    /// order, each once; empty when there are none. Under
    /// `rerere.autoUpdate=false` such a path is still unmerged in the index,
    /// so this is the only positive word that rerere replayed it. A path
    /// holding a newline is not listed.
    ///
    /// The list is git's words as printed, and git prints a path unquoted.
    /// So a file whose name holds a newline, anywhere in the conflict, can
    /// put a line for another path on stderr. Before acting on the list,
    /// check the conflicted paths from a `-z` listing and ignore the list
    /// when any holds a newline or a carriage return. For `rebase_continue`,
    /// check the paths that conflicted at the rebase's earlier stops too:
    /// `--continue` prints rerere's `Recorded resolution for '<path>'.` for
    /// the stop before, whose paths no longer conflict, before it stops
    /// again.
    pub rerere_replayed: Vec<String>,
}

/// How a [`Git::merge`] ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MergeOutcome {
    /// Merged.
    Clean {
        /// git fast-forwarded the branch (it printed `Fast-forward`).
        fast_forward: bool,
        /// There was nothing to merge.
        already_up_to_date: bool,
    },
    /// Conflicted; the merge is in progress.
    Conflict(IntegrationConflict),
}

/// How a [`Git::rebase`] or [`Git::rebase_continue`] ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RebaseOutcome {
    /// Replayed.
    Clean {
        /// There was nothing to replay. Always `false` from
        /// `rebase_continue`.
        already_up_to_date: bool,
    },
    /// Conflicted; the rebase is stopped.
    Conflict(IntegrationConflict),
}

/// What git prints on stdout only when it stops on conflicts: each conflict's
/// own line, the last line of a stopped `merge`, and `rebase --continue`'s
/// lines for paths still unmerged. Near misses that are no sign of one: `Patch
/// failed at` follows any failure of the apply backend, `You must edit all
/// merge conflicts` alone any unstaged change, and a commit subject, which a
/// rebase prints, can end in `: needs merge`.
static CONFLICT_REPORT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?:^|\n)(?:CONFLICT \(|Automatic merge failed)|: needs merge\r?\nYou must edit all merge conflicts",
    )
    .expect("the pattern compiles")
});
/// `CONFLICT (content|add/add|…): Merge conflict in <path>`
static CONFLICT_MERGE_IN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^CONFLICT \([^)]*\): Merge conflict in (.+)$").expect("the pattern compiles")
});
/// `CONFLICT (modify/delete): <path> deleted in <x> and modified in <y>…`
static CONFLICT_MODIFY_DELETE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^CONFLICT \(modify/delete\): (.+?) deleted in .+? and modified in ")
        .expect("the pattern compiles")
});
/// rerere's line for a path it resolved from a recorded resolution
/// (`rerere.c`, `LC_ALL=C`).
static RERERE_RESOLVED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^Resolved '(.+)' using previous resolution\.$").expect("the pattern compiles")
});
static FAST_FORWARD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)^Fast-forward$").expect("the pattern compiles"));
static ALREADY_UP_TO_DATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?m)^Already up[- ]to[- ]date\.?$").expect("the pattern compiles")
});

/// The whole line: the apply backend prints commit subjects on stdout too.
static REBASE_UP_TO_DATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:^|\n)(?:Current branch [^\n]+|HEAD) is up to date\.\r?(?:\n|$)")
        .expect("the pattern compiles")
});

/// Each captured path once, in first-seen order.
fn unique_paths<'a>(lines: impl Iterator<Item = Option<&'a str>>) -> Vec<String> {
    let mut seen = HashSet::new();
    lines
        .flatten()
        .filter(|path| seen.insert(*path))
        .map(str::to_string)
        .collect()
}

/// Paths rerere says it resolved from a recorded resolution.
fn rerere_replayed(stderr: &str) -> Vec<String> {
    unique_paths(stderr.split('\n').map(|line| {
        let line = line.strip_suffix('\r').unwrap_or(line);
        RERERE_RESOLVED
            .captures(line)
            .and_then(|m| m.get(1))
            .map(|m| m.as_str())
    }))
}

/// Paths git named in its own conflict report. Best effort.
fn conflict_paths(stdout: &str) -> Vec<String> {
    unique_paths(stdout.split('\n').map(|line| {
        CONFLICT_MERGE_IN
            .captures(line)
            .or_else(|| CONFLICT_MODIFY_DELETE.captures(line))
            .and_then(|m| m.get(1))
            .map(|m| m.as_str())
    }))
}

/// Reads an exit-1 integration result: a conflict, or a refusal that fails.
///
/// stdout with no [`CONFLICT_REPORT`] means git stopped for another
/// reason: an unknown ref (nothing on stdout), or a hook that refused the
/// commit of a clean merge ("Auto-merging" lines alone). That is not an
/// answer, so it fails like any other broken invocation.
fn conflict_or_fail(r: &CommandResult) -> Result<IntegrationConflict, Unreadable> {
    let stdout = r.stdout_lossy();
    if !CONFLICT_REPORT.is_match(&stdout) {
        return Err(Unreadable::output());
    }
    Ok(IntegrationConflict {
        conflicts: conflict_paths(&stdout),
        rerere_replayed: rerere_replayed(&r.stderr_lossy()),
    })
}

/// Options for [`Git::merge`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MergeOptions {
    no_ff: bool,
    no_commit: bool,
    ff_only: bool,
    message: Option<String>,
}

impl MergeOptions {
    /// A plain merge: fast-forward where it fits, commit when clean.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--no-ff`: always record a merge commit, even where a fast-forward
    /// fits.
    #[must_use]
    pub fn no_ff(mut self, on: bool) -> Self {
        self.no_ff = on;
        self
    }

    /// `--no-commit`: merge the trees but leave the commit to the caller.
    #[must_use]
    pub fn no_commit(mut self, on: bool) -> Self {
        self.no_commit = on;
        self
    }

    /// `--ff-only`: refuse (exit 128, a failure) unless the merge is a
    /// fast-forward.
    #[must_use]
    pub fn ff_only(mut self, on: bool) -> Self {
        self.ff_only = on;
        self
    }

    /// `-m <message>`: the merge commit's message.
    #[must_use]
    pub fn message(mut self, message: impl Into<String>) -> Self {
        self.message = Some(message.into());
        self
    }
}

/// `git merge --no-edit [flags] <ref>`, under `LC_ALL=C`. `absent: [1]`: a
/// conflict is this verb's "asked and answered".
fn merge(name: &str, opts: &MergeOptions) -> Result<GitVerb<MergeOutcome>, GitFailure> {
    let mut argv = vec![OsString::from("merge"), "--no-edit".into()];
    for (on, flag) in [
        (opts.no_ff, "--no-ff"),
        (opts.no_commit, "--no-commit"),
        (opts.ff_only, "--ff-only"),
    ] {
        if on {
            argv.push(flag.into());
        }
    }
    if let Some(message) = &opts.message {
        argv.extend(["-m".into(), message.into()]);
    }
    argv.push(positional("merge", "ref", name)?);
    Ok(GitVerb::new(argv, &[1], |r| {
        if !answered(r) {
            return conflict_or_fail(r).map(MergeOutcome::Conflict);
        }
        let stdout = r.stdout_lossy();
        Ok(MergeOutcome::Clean {
            fast_forward: FAST_FORWARD.is_match(&stdout),
            already_up_to_date: ALREADY_UP_TO_DATE.is_match(&stdout),
        })
    })
    .env(C_LOCALE.0, C_LOCALE.1)
    .env(CONFLICTS_SHOWN.0, CONFLICTS_SHOWN.1))
}

/// Options for [`Git::rebase`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RebaseOptions {
    autostash: bool,
    upstream: Option<String>,
    fork_point: bool,
}

impl RebaseOptions {
    /// A plain rebase: replay every commit `onto` lacks.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--autostash`: shelve and restore a dirty tree around the replay.
    #[must_use]
    pub fn autostash(mut self, on: bool) -> Self {
        self.autostash = on;
        self
    }

    /// `--onto <onto> <upstream>`: replay only the commits after `upstream`
    /// (`upstream..HEAD`), not every commit `onto` lacks. Restacking a branch
    /// whose base was rewritten needs it: pass the base's old head, so the
    /// old base commits are left behind instead of replayed onto the new
    /// ones.
    #[must_use]
    pub fn upstream(mut self, upstream: impl Into<String>) -> Self {
        self.upstream = Some(upstream.into());
        self
    }

    /// `--fork-point`: take the branch's old base from the reflog of `onto`,
    /// so commits the base held before it was rewritten are left behind.
    /// Where the reflog lacks the old base (a fresh clone), git falls back to
    /// the merge base, which is a plain rebase. `upstream` wins when both are
    /// set.
    #[must_use]
    pub fn fork_point(mut self, on: bool) -> Self {
        self.fork_point = on;
        self
    }
}

/// `git rebase [--autostash] [--fork-point] <onto>`, or
/// `git rebase [--autostash] --onto <onto> <upstream>`, under `LC_ALL=C`.
///
/// `absent: [1]` for the same reason as [`merge`]. An unknown ref exits 128
/// here rather than 1, so this verb is the less ambiguous of the two; the
/// stdout check costs nothing and keeps the two parses identical.
fn rebase(onto: &str, opts: &RebaseOptions) -> Result<GitVerb<RebaseOutcome>, GitFailure> {
    let mut argv = vec![OsString::from("rebase")];
    if opts.autostash {
        argv.push("--autostash".into());
    }
    match &opts.upstream {
        None => {
            if opts.fork_point {
                argv.push("--fork-point".into());
            }
            argv.push(positional("rebase", "onto", onto)?);
        }
        Some(upstream) => {
            argv.push("--onto".into());
            argv.push(positional("rebase", "onto", onto)?);
            argv.push(positional("rebase", "upstream", upstream)?);
        }
    }
    Ok(GitVerb::new(argv, &[1], |r| {
        if !answered(r) {
            return conflict_or_fail(r).map(RebaseOutcome::Conflict);
        }
        Ok(RebaseOutcome::Clean {
            already_up_to_date: REBASE_UP_TO_DATE.is_match(&r.stdout_lossy()),
        })
    })
    .env(C_LOCALE.0, C_LOCALE.1)
    .env(CONFLICTS_SHOWN.0, CONFLICTS_SHOWN.1))
}

/// `git -c core.editor=true rebase --continue`, under `LC_ALL=C`. The editor
/// is stubbed through `-c` rather than an environment variable, so the argv
/// alone describes the whole command. `absent: [1]`: the replay can conflict
/// again on the next commit.
fn rebase_continue() -> GitVerb<RebaseOutcome> {
    GitVerb::new(
        ["-c", "core.editor=true", "rebase", "--continue"],
        &[1],
        |r| {
            if !answered(r) {
                return conflict_or_fail(r).map(RebaseOutcome::Conflict);
            }
            Ok(RebaseOutcome::Clean {
                already_up_to_date: false,
            })
        },
    )
    .env(C_LOCALE.0, C_LOCALE.1)
    .env(CONFLICTS_SHOWN.0, CONFLICTS_SHOWN.1)
}

impl Git {
    /// Commits with `message`, an inline message, a message file or a stdin
    /// message (`git commit [flags] (-m … | -F <path> | -F -) [-- <paths>]`).
    /// A failing hook fails the call; git writes hook output to stdout,
    /// which [`GitFailure::detail`] includes.
    ///
    /// # Errors
    /// [`Refused`](crate::GitFailureKind::Refused) for an empty path list.
    /// Any non-zero exit: nothing to commit, a rejecting hook, an unknown
    /// path, no identity.
    pub fn commit(&self, message: &CommitMessage, opts: &CommitOptions) -> Result<(), GitFailure> {
        self.exec(commit(message, opts)?)
    }

    /// Commits the working-tree state of `paths` and nothing else, and
    /// answers the new commit's sha. Other staged changes stay staged and
    /// out of the commit. `author` is `Name <email>`; `None` commits as the
    /// configured identity. Every path is read literally
    /// (`GIT_LITERAL_PATHSPECS=1`), so `*.md` names that file only, and from
    /// this client's directory, as git reads it: from a subdirectory, pass
    /// them relative to it, or use a client [`at`](Self::at) the
    /// [`top_level`](Self::top_level) for paths from the top level.
    ///
    /// Runs [`commit`](Self::commit) with the paths, then
    /// `rev-parse --verify --quiet HEAD`. Every path must be known to git
    /// (tracked, staged with `add --intent-to-add`, or deleted since the
    /// last commit); an untracked path fails the whole commit.
    ///
    /// # Errors
    /// As [`commit`](Self::commit), and an `exit` failure when HEAD names no
    /// commit afterwards.
    pub fn commit_only<I, P>(
        &self,
        paths: I,
        message: &str,
        author: Option<&str>,
    ) -> Result<String, GitFailure>
    where
        I: IntoIterator<Item = P>,
        P: Into<PathBuf>,
    {
        let opts = with_author(CommitOptions::new().paths(paths), author);
        self.with_call(&CallOptions::new().env("GIT_LITERAL_PATHSPECS", "1"))
            .commit(&CommitMessage::subject(message), &opts)?;
        self.exec(head_sha(
            "typed-git: commit_only: HEAD names no commit".to_string(),
        ))
    }

    /// Reverts `rev` and commits the result. Answers the new commit's sha,
    /// or `None` when `rev` changes no file (a merge, or an empty commit, and
    /// nothing runs past [`commit_paths`](Self::commit_paths)) or reverting
    /// it changes nothing (it was undone already; the revert is cleared with
    /// `revert --quit`).
    ///
    /// It refuses, changing nothing, with an `exit` failure:
    /// - when a merge, cherry-pick, revert, rebase or `git am` is under way,
    ///   or a multi-commit sequence has stopped (the marker files, read with
    ///   one `rev-parse --git-path`);
    /// - when anything at all is staged (`diff --no-relative --cached --quiet
    ///   --ignore-submodules=none --ita-visible-in-index`), so a submodule
    ///   commit and an intent-to-add entry count too.
    ///
    /// Then it runs `revert --no-edit --no-commit` and commits the whole
    /// index, with no pathspec, so a path the revert follows through a later
    /// rename is committed too. git itself refuses, changing nothing, when a
    /// file the revert would touch has unstaged changes (exit 128); that
    /// failure is returned and the tree is left alone. When the revert stops
    /// on a conflict (exit 1) or the commit fails, it rolls back with
    /// `reset --merge HEAD`, which puts the index and the files the revert
    /// changed back as HEAD has them (unmerged and re-created files
    /// included) and keeps unstaged changes to other files, then
    /// `revert --quit`, and returns that failure. When the reset itself
    /// fails, as it does over unstaged changes to a file the revert changed
    /// (a pre-commit hook's edit), `revert --quit` is not run, and the
    /// reset's failure is returned (its real exit code, 128), with a message
    /// that names the step that failed first and the reset, and says to
    /// restore the files the reset names (`git restore <path>`) and then run
    /// `git revert --abort`. `git stash` is no way out: it clears the revert.
    /// The commit passes `--allow-empty`: the staged check has already found
    /// the index differs from HEAD, and older git (2.34, for one) obeys
    /// `diff.ignoreSubmodules=all` in `commit` and calls a revert of a
    /// submodule commit alone "nothing to commit".
    ///
    /// # Errors
    /// A refused rev; an operation under way; anything staged; a failed
    /// `diff-tree`, `rev-parse --git-path`, `diff --no-relative --cached --quiet`,
    /// `revert`, `revert --quit` (after a revert that changes nothing) or
    /// commit; a rollback whose `reset --merge` failed; no HEAD after the
    /// commit.
    pub fn revert_only(
        &self,
        rev: &str,
        message: &str,
        author: Option<&str>,
    ) -> Result<Option<String>, GitFailure> {
        if self.commit_paths(rev)?.is_empty() {
            return Ok(None);
        }
        let markers = self.git_paths(&REVERT_ONLY_MARKERS)?;
        if let Some(at) = markers.iter().position(|path| path.exists()) {
            return Err(state_failure(
                &self.full_argv(&git_paths_verb("git_paths", &REVERT_ONLY_MARKERS)?.argv)?,
                &format!(
                    "typed-git: revert_only: {} exists: a merge, cherry-pick, revert, rebase or am is under way; finish or abort it first",
                    REVERT_ONLY_MARKERS[at]
                ),
            ));
        }
        let index = HasStagedChangesOptions::new()
            .all_submodules(true)
            .intent_to_add(true);
        if self.has_staged_changes(&index)? {
            return Err(state_failure(
                &self.full_argv(&has_staged_changes_verb(&index).argv)?,
                "typed-git: revert_only: changes are staged; commit or unstage them first",
            ));
        }
        if let Err(failure) = self.revert(rev, &RevertOptions::new().no_commit(true)) {
            return Err(if revert_left_changes(&failure) {
                self.roll_back_revert(failure)
            } else {
                failure
            });
        }
        if !self.has_staged_changes(&index)? {
            self.revert_quit()?;
            return Ok(None);
        }
        // The staged check proved the index differs from HEAD; older git
        // (2.34) obeys `diff.ignoreSubmodules=all` in `commit` and would call
        // a submodule-only revert "nothing to commit".
        let opts = with_author(CommitOptions::new().allow_empty(true), author);
        if let Err(failure) = self.commit(&CommitMessage::subject(message), &opts) {
            return Err(self.roll_back_revert(failure));
        }
        self.exec(head_sha(
            "typed-git: revert_only: HEAD names no commit".to_string(),
        ))
        .map(Some)
    }

    /// Undoes a stopped or uncommitted revert after `original` failed:
    /// `reset --merge HEAD`, then `revert --quit`, and answers `original`.
    /// When the reset fails, `revert --quit` is not run and the revert is
    /// left for `git revert --abort`. That reruns the same reset, so the
    /// files the reset names, such as one a pre-commit hook edited, must be
    /// restored first (`git restore <path>`); `git stash` would clear the
    /// revert, and the abort would then fail. The answer is then the reset's
    /// own failure, with its argv, kind and real exit code, and a message
    /// that names both steps. The twin's `rollbackFailed`.
    fn roll_back_revert(&self, original: GitFailure) -> GitFailure {
        if let Err(reset) = self.reset_merge("HEAD") {
            let message = format!(
                "typed-git: revert_only: {}; the rollback failed too: {}, so the revert is left in place: restore the files it names (git restore <path>), then run git revert --abort",
                failed_step(&original),
                failed_step(&reset)
            );
            return reset.with_message(message);
        }
        let _ = self.revert_quit();
        original
    }

    /// `git revert --no-edit [--no-commit] [-m <n>] <rev>`. `--no-edit` is
    /// always passed, so no editor opens. No `--` follows the rev: `revert`
    /// reads its arguments as revisions only. A conflict leaves the revert
    /// in progress ([`RepoState::reverting`](crate::RepoState::reverting));
    /// call [`revert_abort`](Self::revert_abort) or
    /// [`revert_quit`](Self::revert_quit).
    ///
    /// # Errors
    /// A refused rev or a mainline of 0; a conflict (exit 1), a rev that does
    /// not resolve, local changes the revert would overwrite.
    pub fn revert(&self, rev: &str, opts: &RevertOptions) -> Result<(), GitFailure> {
        self.exec(revert(rev, opts)?)
    }

    /// `git revert --abort`: undo a stopped revert, back to where it started.
    ///
    /// # Errors
    /// No revert in progress (exit 128).
    pub fn revert_abort(&self) -> Result<(), GitFailure> {
        self.exec(GitVerb::new(["revert", "--abort"], &[], |_| Ok(())))
    }

    /// `git revert --quit`: forget a stopped revert and leave the index and
    /// the working tree as they are.
    ///
    /// # Errors
    /// Any non-zero exit.
    pub fn revert_quit(&self) -> Result<(), GitFailure> {
        self.exec(GitVerb::new(["revert", "--quit"], &[], |_| Ok(())))
    }

    /// `git maintenance run [--auto] [--quiet] [--task=<task>…]`.
    ///
    /// # Errors
    /// A refused task; an unknown task, or any other non-zero exit.
    pub fn maintenance_run(&self, opts: &MaintenanceRunOptions) -> Result<(), GitFailure> {
        self.exec(maintenance_run(opts)?)
    }

    /// `git config [--local|--global|--system] <key> <value>`, the write
    /// counterpart of [`config_get`](Self::config_get). `None` writes git's
    /// default file: the repository's inside one.
    ///
    /// # Errors
    /// [`Refused`](crate::GitFailureKind::Refused) for a key that starts
    /// with `-`; any non-zero exit, such as a key with no section.
    pub fn config_set(
        &self,
        key: &str,
        value: &str,
        scope: Option<ConfigScope>,
    ) -> Result<(), GitFailure> {
        self.exec(config_set(key, value, scope)?)
    }

    /// Adds a value to `key`, keeping its others
    /// (`git config [--local|--global|--system] --add <key> <value>`).
    ///
    /// # Errors
    /// A key that starts with `-` or has no section or name (refused); any
    /// non-zero exit.
    pub fn config_add(
        &self,
        key: &str,
        value: &str,
        scope: Option<ConfigScope>,
    ) -> Result<(), GitFailure> {
        self.exec(config_add(key, value, scope)?)
    }

    /// Removes every value of `key`
    /// (`git config [--local|--global|--system] --unset-all <key>`): `true`
    /// when something was removed, `false` when the key was not set (exit
    /// 5). A mutation: do not read a `false` through
    /// [`soft`](crate::SoftResult::soft).
    ///
    /// # Errors
    /// A refused key; any other non-zero exit.
    pub fn config_unset_all(
        &self,
        key: &str,
        scope: Option<ConfigScope>,
    ) -> Result<bool, GitFailure> {
        self.exec(config_unset_all(key, scope)?)
    }

    /// Removes config section `name` (`config --remove-section`): `true` when
    /// removed, `false` when there was no such section. Exit 128 is the
    /// answer `false`, so outside a repository it is `false` too. A mutation:
    /// do not read a `false` through [`soft`](crate::SoftResult::soft).
    ///
    /// # Errors
    /// A refused name, or an exit other than 0 or 128.
    pub fn config_remove_section(&self, name: &str) -> Result<bool, GitFailure> {
        self.exec(config_remove_section(name)?)
    }

    /// Deletes local branch `name` (`branch -d`, or `-D` with `force`).
    ///
    /// # Errors
    /// A refused name; without `force`, a branch not merged into HEAD or its
    /// upstream; a branch checked out in a worktree; an unknown branch.
    pub fn delete_branch(&self, name: &str, force: bool) -> Result<(), GitFailure> {
        self.exec(delete_branch(name, force)?)
    }

    /// `git gc [--auto] [--aggressive] [--prune=<date> | --no-prune] [--quiet]`.
    ///
    /// # Errors
    /// [`Refused`](crate::GitFailureKind::Refused) for an empty prune date;
    /// any non-zero exit.
    pub fn gc(&self, opts: &GcOptions) -> Result<(), GitFailure> {
        self.exec(gc(opts)?)
    }

    /// Merges `name` into the current branch (`git merge --no-edit`). A
    /// conflict is a value, not a failure: the outcome is
    /// [`Clean`](MergeOutcome::Clean) or [`Conflict`](MergeOutcome::Conflict).
    /// `--no-edit` is always passed: an editor prompt in a non-interactive
    /// caller hangs.
    ///
    /// # Errors
    /// git refusing to merge at all: an unknown ref (exit 1), local changes it
    /// would overwrite (2), a merge in progress, unrelated histories or
    /// `ff_only` on a diverged history (128); a refused ref. A hook that
    /// refuses the commit of a clean merge (exit 1) fails too, and leaves the
    /// merge in progress: [`merge_abort`](Self::merge_abort) undoes it.
    pub fn merge(&self, name: &str, opts: &MergeOptions) -> Result<MergeOutcome, GitFailure> {
        self.exec(merge(name, opts)?)
    }

    /// `git merge --abort`.
    ///
    /// # Errors
    /// No merge in progress (exit 128): a caller that asked to abort one has
    /// been told something it did not know.
    pub fn merge_abort(&self) -> Result<(), GitFailure> {
        self.exec(GitVerb::new(["merge", "--abort"], &[], |_| Ok(())))
    }

    /// Replays the current branch onto `onto` (`git rebase`, or
    /// `git rebase --onto <onto> <upstream>` with an upstream). The same
    /// outcome shape as [`merge`](Self::merge).
    ///
    /// # Errors
    /// An unknown ref (128), a dirty tree without `autostash`, a refused
    /// ref.
    pub fn rebase(&self, onto: &str, opts: &RebaseOptions) -> Result<RebaseOutcome, GitFailure> {
        self.exec(rebase(onto, opts)?)
    }

    /// `git rebase --abort`.
    ///
    /// # Errors
    /// No rebase in progress (exit 128).
    pub fn rebase_abort(&self) -> Result<(), GitFailure> {
        self.exec(GitVerb::new(["rebase", "--abort"], &[], |_| Ok(())))
    }

    /// `git rebase --continue`, with the editor stubbed out. It may conflict
    /// again on the next commit, which is a
    /// [`Conflict`](RebaseOutcome::Conflict) outcome.
    ///
    /// # Errors
    /// No rebase in progress (exit 128); a stop that is not a conflict (exit
    /// 1): an unstaged change to a tracked file, an untracked file the next
    /// commit would overwrite, or, with `rebase.backend=apply`, a resolution
    /// that leaves the commit empty. Paths
    /// still unmerged are a [`Conflict`](RebaseOutcome::Conflict).
    pub fn rebase_continue(&self) -> Result<RebaseOutcome, GitFailure> {
        self.exec(rebase_continue())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::GitFailureKind;
    use command_seam::testing::{FakeRunner, key_of};
    use std::sync::Arc;

    /// A client whose runner answers every call with `result`.
    fn replying(result: CommandResult) -> (Git, Arc<FakeRunner>) {
        let runner = Arc::new(FakeRunner::from_fn(move |_, _| Some(result.clone())));
        (Git::new("/repo").with_runner(runner.clone()), runner)
    }

    fn ok() -> (Git, Arc<FakeRunner>) {
        replying(CommandResult::exited(0))
    }

    fn argv(r: &FakeRunner, i: usize) -> String {
        key_of(&r.calls()[i].args)
    }

    fn env_of(r: &FakeRunner, i: usize, name: &str) -> Option<Option<OsString>> {
        match &r.calls()[i].opts.env {
            command_seam::EnvMode::Extend(vars) => vars
                .iter()
                .rev()
                .find(|(k, _)| *k == name)
                .map(|(_, v)| v.clone()),
            _ => None,
        }
    }

    const CONFLICT_REPORT: &str = "Auto-merging f.txt\nCONFLICT (content): Merge conflict in f.txt\n\
         Automatic merge failed; fix conflicts and then commit the result.\n";

    #[test]
    fn commit_builds_each_message_source_and_flag() {
        let (g, r) = ok();
        let none = CommitOptions::new();
        g.commit(&CommitMessage::subject("m"), &none).unwrap();
        g.commit(
            &CommitMessage::file("/tmp/msg"),
            &CommitOptions::new().allow_empty(true),
        )
        .unwrap();
        g.commit(
            &CommitMessage::subject_and_body("subject", "body text"),
            &CommitOptions::new()
                .signoff(true)
                .no_verify(true)
                .amend(true),
        )
        .unwrap();
        g.commit(&CommitMessage::subject(""), &none).unwrap();
        assert_eq!(argv(&r, 0), "commit -m m");
        assert_eq!(argv(&r, 1), "commit --allow-empty -F /tmp/msg");
        assert_eq!(
            argv(&r, 2),
            "commit --amend --no-verify --signoff -m subject -m 'body text'"
        );
        assert_eq!(argv(&r, 3), "commit -m ''");
        assert!(r.calls().iter().all(|c| c.opts.input.is_none()));
    }

    #[test]
    fn commit_feeds_a_stdin_message_byte_for_byte() {
        let (g, r) = ok();
        g.commit(
            &CommitMessage::stdin("subject\n\nbody"),
            &CommitOptions::new().signoff(true),
        )
        .unwrap();
        g.commit(
            &CommitMessage::stdin("with newline\n"),
            &CommitOptions::new(),
        )
        .unwrap();
        assert_eq!(argv(&r, 0), "commit --signoff -F -");
        assert_eq!(
            r.calls()[0].opts.input.as_deref(),
            Some(&b"subject\n\nbody"[..])
        );
        assert_eq!(
            r.calls()[1].opts.input.as_deref(),
            Some(&b"with newline\n"[..])
        );
    }

    #[test]
    fn commit_with_paths_appends_them_after_dashdash_for_every_source() {
        let (g, r) = ok();
        g.commit(
            &CommitMessage::subject("m"),
            &CommitOptions::new().paths(["a.md", "-b.md"]),
        )
        .unwrap();
        g.commit(
            &CommitMessage::subject_and_body("s", "b"),
            &CommitOptions::new().amend(true).paths(["a.md"]),
        )
        .unwrap();
        g.commit(
            &CommitMessage::file("/tmp/msg"),
            &CommitOptions::new().paths(["a.md"]),
        )
        .unwrap();
        g.commit(
            &CommitMessage::stdin("m\n"),
            &CommitOptions::new().signoff(true).paths(["a.md", "b.md"]),
        )
        .unwrap();
        assert_eq!(argv(&r, 0), "commit -m m -- a.md -b.md");
        assert_eq!(argv(&r, 1), "commit --amend -m s -m b -- a.md");
        assert_eq!(argv(&r, 2), "commit -F /tmp/msg -- a.md");
        assert_eq!(argv(&r, 3), "commit --signoff -F - -- a.md b.md");
        assert_eq!(r.calls()[3].opts.input.as_deref(), Some(&b"m\n"[..]));
    }

    #[test]
    fn commit_refuses_an_empty_path_list_before_git_runs() {
        let (g, r) = ok();
        let empty = CommitOptions::new().paths(Vec::<PathBuf>::new());
        for message in [CommitMessage::subject("m"), CommitMessage::stdin("m")] {
            let err = g.commit(&message, &empty).unwrap_err();
            assert_eq!(err.kind(), GitFailureKind::Refused);
            assert!(err.message().contains("paths is empty"), "{err}");
        }
        assert!(r.calls().is_empty());
    }

    #[test]
    fn commit_author_is_one_argument_before_the_message() {
        let (g, r) = ok();
        g.commit(
            &CommitMessage::subject("m"),
            &CommitOptions::new()
                .signoff(true)
                .author("Ada <ada@example.com>"),
        )
        .unwrap();
        assert_eq!(
            argv(&r, 0),
            "commit --signoff '--author=Ada <ada@example.com>' -m m"
        );
    }

    #[test]
    fn a_failing_hook_fails_with_its_stdout_in_the_detail() {
        let (g, _) = replying(
            CommandResult::exited(1).stdout("hook says no\n"), // a pre-commit hook's words
        );
        let err = g
            .commit(&CommitMessage::subject("m"), &CommitOptions::new())
            .unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Exit);
        assert!(
            err.detail().unwrap_or("").contains("hook says no"),
            "{err:?}"
        );
    }

    #[test]
    fn commit_only_reads_paths_literally_and_answers_the_sha() {
        let sha = "c".repeat(40);
        let runner = Arc::new(
            FakeRunner::new()
                .answer(
                    "commit '--author=A <a@a>' -m msg -- '*.md'",
                    CommandResult::exited(0),
                )
                .answer(
                    "rev-parse --verify --quiet HEAD",
                    CommandResult::exited(0).stdout(format!("{sha}\n")),
                ),
        );
        let g = Git::new("/repo").with_runner(runner.clone());
        assert_eq!(
            g.commit_only(["*.md"], "msg", Some("A <a@a>")).unwrap(),
            sha
        );
        assert_eq!(
            key_of(&runner.calls()[1].args),
            "rev-parse --verify --quiet HEAD"
        );
        assert_eq!(
            env_of(&runner, 0, "GIT_LITERAL_PATHSPECS"),
            Some(Some("1".into()))
        );
        let err = g
            .commit_only(Vec::<PathBuf>::new(), "msg", None)
            .unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Refused);
    }

    #[test]
    fn commit_only_fails_when_head_names_no_commit_after_it() {
        let runner = Arc::new(
            FakeRunner::new()
                .answer("commit -m msg -- a.md", CommandResult::exited(0))
                .answer("rev-parse --verify --quiet HEAD", CommandResult::exited(1)),
        );
        let g = Git::new("/repo").with_runner(runner);
        let err = g.commit_only(["a.md"], "msg", None).unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Exit);
        assert!(err.message().contains("HEAD names no commit"), "{err:?}");
    }

    /// A fake that answers each call in turn, and panics on a call that is
    /// not the next one `script` names.
    fn scripted(script: Vec<(&'static str, CommandResult)>) -> Arc<FakeRunner> {
        let script = std::sync::Mutex::new(std::collections::VecDeque::from(script));
        Arc::new(FakeRunner::from_fn(move |args, _| {
            let (key, result) = script.lock().unwrap().pop_front().expect("no more calls");
            assert_eq!(key_of(args), key);
            Some(result)
        }))
    }

    const PATHS: &str = "diff-tree -r -z --no-commit-id --root --no-renames --ignore-submodules=none --name-only abc --";
    const STAGED: &str =
        "diff --no-relative --cached --quiet --ignore-submodules=none --ita-visible-in-index";
    const MARKERS: &str = "rev-parse --path-format=absolute --git-path MERGE_HEAD --git-path CHERRY_PICK_HEAD --git-path REVERT_HEAD --git-path rebase-merge --git-path rebase-apply --git-path sequencer";

    /// `rev-parse --git-path` answering the markers under `dir/.git`.
    fn markers_in(dir: &std::path::Path) -> CommandResult {
        let out: String = REVERT_ONLY_MARKERS
            .iter()
            .map(|m| format!("{}\n", dir.join(".git").join(m).display()))
            .collect();
        CommandResult::exited(0).stdout(out)
    }

    /// The markers under a folder that does not exist: none is there.
    fn no_markers() -> CommandResult {
        markers_in(std::path::Path::new("/typed-git-no-such-dir"))
    }

    #[test]
    fn revert_only_commits_the_whole_index() {
        let sha = "e".repeat(40);
        let runner = scripted(vec![
            (PATHS, CommandResult::exited(0).stdout("a.md\0b c.md\0")),
            (MARKERS, no_markers()),
            (STAGED, CommandResult::exited(0)),
            ("revert --no-edit --no-commit abc", CommandResult::exited(0)),
            (STAGED, CommandResult::exited(1)),
            (
                "commit --allow-empty '--author=A <a@x>' -m undo",
                CommandResult::exited(0),
            ),
            (
                "rev-parse --verify --quiet HEAD",
                CommandResult::exited(0).stdout(format!("{sha}\n")),
            ),
        ]);
        let g = Git::new("/repo/sub").with_runner(runner.clone());
        assert_eq!(
            g.revert_only("abc", "undo", Some("A <a@x>"))
                .unwrap()
                .as_deref(),
            Some(sha.as_str())
        );
        assert_eq!(runner.calls().len(), 7);
        // Nothing runs from the top level: every step is whole-tree.
        assert!(
            runner
                .calls()
                .iter()
                .all(|c| c.opts.cwd == Some(PathBuf::from("/repo/sub")))
        );
    }

    #[test]
    fn revert_only_refuses_when_anything_is_staged() {
        let runner = scripted(vec![
            (PATHS, CommandResult::exited(0).stdout("a\0")),
            (MARKERS, no_markers()),
            (STAGED, CommandResult::exited(1)),
        ]);
        let g = Git::new("/repo").with_runner(runner.clone());
        let err = g.revert_only("abc", "undo", None).unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Exit);
        assert_eq!(
            err.message(),
            "typed-git: revert_only: changes are staged; commit or unstage them first"
        );
        assert_eq!(runner.calls().len(), 3);
    }

    #[test]
    fn revert_only_answers_none_and_quits_a_revert_that_changes_nothing() {
        let runner = scripted(vec![
            (PATHS, CommandResult::exited(0).stdout("a\0")),
            (MARKERS, no_markers()),
            (STAGED, CommandResult::exited(0)),
            ("revert --no-edit --no-commit abc", CommandResult::exited(0)),
            (STAGED, CommandResult::exited(0)),
            ("revert --quit", CommandResult::exited(0)),
        ]);
        let g = Git::new("/repo").with_runner(runner.clone());
        assert_eq!(g.revert_only("abc", "undo", None).unwrap(), None);
        assert_eq!(runner.calls().len(), 6);
    }

    #[test]
    fn revert_only_rolls_back_a_conflict_and_leaves_a_refused_revert_alone() {
        let run = |code: i32| {
            let mut script = vec![
                (PATHS, CommandResult::exited(0).stdout("a\0")),
                (MARKERS, no_markers()),
                (STAGED, CommandResult::exited(0)),
                (
                    "revert --no-edit --no-commit abc",
                    CommandResult::exited(code).stderr("error: x\n"),
                ),
            ];
            if code == 1 {
                script.push(("reset --merge HEAD --", CommandResult::exited(0)));
                script.push(("revert --quit", CommandResult::exited(0)));
            }
            let runner = scripted(script);
            let g = Git::new("/repo").with_runner(runner.clone());
            let err = g.revert_only("abc", "undo", None).unwrap_err();
            assert_eq!(err.exit_code(), Some(code));
            runner.calls().len()
        };
        // A conflict: rolled back.
        assert_eq!(run(1), 6);
        // A revert git refused (unstaged changes it would overwrite): git
        // changed nothing, and a rollback could drop the user's edit.
        assert_eq!(run(128), 4);
    }

    #[test]
    fn revert_only_rolls_back_when_the_commit_fails() {
        let runner = scripted(vec![
            (PATHS, CommandResult::exited(0).stdout("a\0")),
            (MARKERS, no_markers()),
            (STAGED, CommandResult::exited(0)),
            ("revert --no-edit --no-commit abc", CommandResult::exited(0)),
            (STAGED, CommandResult::exited(1)),
            (
                "commit --allow-empty -m undo",
                CommandResult::exited(1).stdout("hook says no\n"),
            ),
            ("reset --merge HEAD --", CommandResult::exited(0)),
            ("revert --quit", CommandResult::exited(0)),
        ]);
        let g = Git::new("/repo").with_runner(runner.clone());
        let err = g.revert_only("abc", "undo", None).unwrap_err();
        assert!(err.detail().unwrap_or("").contains("hook says no"));
        assert_eq!(runner.calls().len(), 8);
    }

    #[test]
    fn revert_only_refuses_an_operation_under_way() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join(".git/sequencer")).unwrap();
        let runner = scripted(vec![
            (PATHS, CommandResult::exited(0).stdout("a\0")),
            (MARKERS, markers_in(tmp.path())),
        ]);
        let g = Git::new("/repo").with_runner(runner.clone());
        let err = g.revert_only("abc", "undo", None).unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Exit);
        assert_eq!(
            err.message(),
            "typed-git: revert_only: sequencer exists: a merge, cherry-pick, revert, rebase or am is under way; finish or abort it first"
        );
        assert_eq!(runner.calls().len(), 2);
    }

    #[test]
    fn revert_only_reports_a_rollback_the_reset_refuses_and_leaves_the_revert() {
        let runner = scripted(vec![
            (PATHS, CommandResult::exited(0).stdout("f\0")),
            (MARKERS, no_markers()),
            (STAGED, CommandResult::exited(0)),
            ("revert --no-edit --no-commit abc", CommandResult::exited(0)),
            (STAGED, CommandResult::exited(1)),
            // A pre-commit hook that prints nothing.
            ("commit --allow-empty -m undo", CommandResult::exited(1)),
            (
                "reset --merge HEAD --",
                CommandResult::exited(128).stderr(
                    "error: Entry 'f' not uptodate. Cannot merge.\nfatal: Could not reset index file to revision 'HEAD'.\n",
                ),
            ),
        ]);
        let g = Git::new("/repo").with_runner(runner.clone());
        let err = g.revert_only("abc", "undo", None).unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Exit);
        assert_eq!(
            err.message(),
            "typed-git: revert_only: git commit: exit 1; the rollback failed too: git reset: error: Entry 'f' not uptodate. Cannot merge. (exit 128), so the revert is left in place: restore the files it names (git restore <path>), then run git revert --abort"
        );
        // The reset's own failure: its argv and its real exit code.
        assert_eq!(err.exit_code(), Some(128));
        assert_eq!(key_of(err.argv()), "reset --merge HEAD --");
        // No `revert --quit`: `git revert --abort` still has its state.
        assert_eq!(runner.calls().len(), 7);
    }

    #[test]
    fn revert_only_refusals_name_the_bound_clients_whole_argv() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join(".git/sequencer")).unwrap();
        for (under_way, verb) in [(true, MARKERS), (false, STAGED)] {
            let markers = if under_way {
                markers_in(tmp.path())
            } else {
                no_markers()
            };
            let runner = Arc::new(FakeRunner::from_fn(move |args, _| {
                let key = key_of(args);
                Some(if key.contains("diff-tree") {
                    CommandResult::exited(0).stdout("a\0")
                } else if key.contains("--git-path") {
                    markers.clone()
                } else {
                    CommandResult::exited(1)
                })
            }));
            let g = Git::new("/repo")
                .with_git_dir("/g")
                .with_work_tree("/w")
                .with_config("k.v", "x")
                .with_runner(runner);
            let err = g.revert_only("abc", "undo", None).unwrap_err();
            assert_eq!(
                key_of(err.argv()),
                format!("--git-dir=/g --work-tree=/w -c k.v=x {verb}")
            );
        }
    }

    #[test]
    fn revert_only_answers_none_for_a_commit_that_changes_nothing_and_refuses_a_dash_sha() {
        let (g, r) = ok();
        assert_eq!(g.revert_only("abc", "undo", None).unwrap(), None);
        assert_eq!(r.calls().len(), 1);
        let err = g.revert_only("--all", "undo", None).unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Refused);
        assert_eq!(r.calls().len(), 1);
    }

    #[test]
    fn config_writes_build_their_argv() {
        let (g, r) = ok();
        g.config_set("user.name", "t", None).unwrap();
        g.config_set("core.editor", "vim", Some(ConfigScope::Global))
            .unwrap();
        assert_eq!(argv(&r, 0), "config user.name t");
        assert_eq!(argv(&r, 1), "config --global core.editor vim");
        let err = g.config_set("--file=/tmp/x", "a.b", None).unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Refused);
        assert_eq!(
            g.config_remove_section("-x").unwrap_err().kind(),
            GitFailureKind::Refused
        );
        assert_eq!(r.calls().len(), 2);
    }

    #[test]
    fn config_remove_section_reads_128_as_false() {
        let (g, r) = ok();
        assert!(g.config_remove_section("branch.gone").unwrap());
        assert_eq!(argv(&r, 0), "config --remove-section branch.gone");
        let (g, _) = replying(CommandResult::exited(128).stderr("fatal: no such section\n"));
        assert!(!g.config_remove_section("branch.gone").unwrap());
        let (g, _) = replying(CommandResult::exited(1));
        assert_eq!(
            g.config_remove_section("a").unwrap_err().kind(),
            GitFailureKind::Exit
        );
    }

    #[test]
    fn delete_branch_is_d_or_force_d() {
        let (g, r) = ok();
        g.delete_branch("task/x", false).unwrap();
        g.delete_branch("task/x", true).unwrap();
        assert_eq!(argv(&r, 0), "branch -d task/x");
        assert_eq!(argv(&r, 1), "branch -D task/x");
        assert_eq!(
            g.delete_branch("-x", true).unwrap_err().kind(),
            GitFailureKind::Refused
        );
        assert_eq!(r.calls().len(), 2);
    }

    #[test]
    fn gc_flags_and_prune_as_a_date_or_never() {
        let (g, r) = ok();
        g.gc(&GcOptions::new()).unwrap();
        g.gc(&GcOptions::new().auto(true).quiet(true)).unwrap();
        g.gc(&GcOptions::new().aggressive(true).prune("now"))
            .unwrap();
        g.gc(&GcOptions::new().no_prune().quiet(true)).unwrap();
        let calls: Vec<String> = r.calls().iter().map(|c| key_of(&c.args)).collect();
        assert_eq!(
            calls,
            [
                "gc",
                "gc --auto --quiet",
                "gc --aggressive --prune=now",
                "gc --no-prune --quiet"
            ]
        );
        assert_eq!(
            g.gc(&GcOptions::new().prune("")).unwrap_err().kind(),
            GitFailureKind::Refused
        );
        assert_eq!(r.calls().len(), 4);
    }

    #[test]
    fn merge_passes_no_edit_and_flags_before_the_ref_under_c_locale() {
        let (g, r) = ok();
        g.merge(
            "origin/main",
            &MergeOptions::new().no_ff(true).no_commit(true),
        )
        .unwrap();
        g.merge("x", &MergeOptions::new().ff_only(true).message("msg"))
            .unwrap();
        assert_eq!(
            argv(&r, 0),
            "merge --no-edit --no-ff --no-commit origin/main"
        );
        assert_eq!(argv(&r, 1), "merge --no-edit --ff-only -m msg x");
        assert_eq!(env_of(&r, 0, "LC_ALL"), Some(Some("C".into())));
        assert_eq!(env_of(&r, 0, "GIT_MERGE_VERBOSITY"), Some(Some("2".into())));
        assert_eq!(
            g.merge("-x", &MergeOptions::new()).unwrap_err().kind(),
            GitFailureKind::Refused
        );
    }

    #[test]
    fn rebase_argv_with_upstream_and_fork_point() {
        let (g, r) = ok();
        g.rebase("origin/main", &RebaseOptions::new()).unwrap();
        g.rebase("abc123", &RebaseOptions::new().upstream("def456"))
            .unwrap();
        g.rebase("origin/topic", &RebaseOptions::new().fork_point(true))
            .unwrap();
        g.rebase(
            "abc123",
            &RebaseOptions::new()
                .upstream("def456")
                .fork_point(true)
                .autostash(true),
        )
        .unwrap();
        g.rebase_continue().unwrap();
        g.rebase_abort().unwrap();
        g.merge_abort().unwrap();
        let calls: Vec<String> = r.calls().iter().map(|c| key_of(&c.args)).collect();
        assert_eq!(
            calls,
            [
                "rebase origin/main",
                "rebase --onto abc123 def456",
                "rebase --fork-point origin/topic",
                "rebase --autostash --onto abc123 def456",
                "-c core.editor=true rebase --continue",
                "rebase --abort",
                "merge --abort",
            ]
        );
        assert_eq!(env_of(&r, 0, "LC_ALL"), Some(Some("C".into())));
        assert_eq!(env_of(&r, 0, "GIT_MERGE_VERBOSITY"), Some(Some("2".into())));
        assert_eq!(env_of(&r, 4, "LC_ALL"), Some(Some("C".into())));
        let err = g
            .rebase("abc123", &RebaseOptions::new().upstream("-x"))
            .unwrap_err();
        assert!(err.message().contains("upstream must not start"), "{err}");
    }

    #[test]
    fn exit_1_carrying_a_report_is_a_conflict() {
        let (g, _) = replying(CommandResult::exited(1).stdout(CONFLICT_REPORT));
        assert_eq!(
            g.merge("origin/main", &MergeOptions::new()).unwrap(),
            MergeOutcome::Conflict(IntegrationConflict {
                conflicts: vec!["f.txt".into()],
                rerere_replayed: vec![],
            })
        );
    }

    #[test]
    fn exit_1_with_nothing_on_stdout_is_git_refusing() {
        let (g, _) = replying(
            CommandResult::exited(1).stderr("merge: no-such-ref - not something we can merge\n"),
        );
        let err = g.merge("no-such-ref", &MergeOptions::new()).unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Exit);
        assert_eq!(err.exit_code(), Some(1));
        let (g, _) = replying(CommandResult::exited(1).stdout("  \n"));
        assert!(g.rebase("x", &RebaseOptions::new()).is_err());
        assert!(g.rebase_continue().is_err());
    }

    #[test]
    fn exit_1_with_output_but_no_conflict_report_is_a_failure() {
        // A hook refused the commit of a clean merge; a rebase stopped on an
        // untracked file.
        for stdout in [
            "Auto-merging f.txt\n",
            "[detached HEAD 1a2b3c4] one\n",
            "Applying: two\nPatch failed at 0002 two\n",
            "You must edit all merge conflicts and then\nmark them as resolved using git add\n",
            "[detached HEAD 1a2b3c4] wip: needs merge\n 1 file changed\n",
        ] {
            let (g, _) = replying(
                CommandResult::exited(1)
                    .stdout(stdout)
                    .stderr("error: refused\n"),
            );
            let err = g.merge("topic", &MergeOptions::new()).unwrap_err();
            assert_eq!(err.kind(), GitFailureKind::Exit);
            assert_eq!(err.message(), "error: refused");
            assert!(g.rebase("x", &RebaseOptions::new()).is_err());
            assert!(g.rebase_continue().is_err());
        }
    }

    #[test]
    fn every_line_a_conflict_ends_on_is_a_conflict() {
        for stdout in [
            "Automatic merge failed; fix conflicts and then commit the result.\n",
            "f: needs merge\nYou must edit all merge conflicts and then\nmark them as resolved using git add\n",
            "CONFLICT (rename/rename): a renamed to b in HEAD and to c in one.\nPatch failed at 0001 one\n",
        ] {
            let (g, _) = replying(CommandResult::exited(1).stdout(stdout));
            let RebaseOutcome::Conflict(conflict) = g.rebase_continue().unwrap() else {
                panic!("expected a conflict");
            };
            assert!(conflict.conflicts.is_empty());
        }
    }

    #[test]
    fn an_undeclared_exit_fails_even_with_output() {
        let (g, _) = replying(
            CommandResult::exited(2)
                .stdout(CONFLICT_REPORT)
                .stderr("error: local changes\n"),
        );
        assert!(g.merge("origin/main", &MergeOptions::new()).is_err());
    }

    #[test]
    fn a_clean_merge_tells_fast_forward_and_up_to_date_apart() {
        let (g, _) =
            replying(CommandResult::exited(0).stdout("Updating a..b\nFast-forward\n f | 1 +\n"));
        assert_eq!(
            g.merge("origin/main", &MergeOptions::new()).unwrap(),
            MergeOutcome::Clean {
                fast_forward: true,
                already_up_to_date: false
            }
        );
        let (g, _) = replying(CommandResult::exited(0).stdout("Already up to date.\n"));
        assert_eq!(
            g.merge("origin/main", &MergeOptions::new()).unwrap(),
            MergeOutcome::Clean {
                fast_forward: false,
                already_up_to_date: true
            }
        );
        // The older spelling, and a line that only mentions it.
        let (g, _) = replying(CommandResult::exited(0).stdout("Already up-to-date\n"));
        assert!(matches!(
            g.merge("x", &MergeOptions::new()).unwrap(),
            MergeOutcome::Clean {
                already_up_to_date: true,
                ..
            }
        ));
        let (g, _) = replying(CommandResult::exited(0).stdout(" not Fast-forward\n"));
        assert!(matches!(
            g.merge("x", &MergeOptions::new()).unwrap(),
            MergeOutcome::Clean {
                fast_forward: false,
                already_up_to_date: false
            }
        ));
    }

    #[test]
    fn a_clean_rebase_reads_is_up_to_date() {
        let (g, _) =
            replying(CommandResult::exited(0).stdout("Current branch topic is up to date.\n"));
        assert_eq!(
            g.rebase("main", &RebaseOptions::new()).unwrap(),
            RebaseOutcome::Clean {
                already_up_to_date: true
            }
        );
        assert_eq!(
            g.rebase_continue().unwrap(),
            RebaseOutcome::Clean {
                already_up_to_date: false
            }
        );
    }

    #[test]
    fn rerere_replay_lines_on_stderr_are_read_each_path_once() {
        let stderr = "Resolved 'a.ts' using previous resolution.\n\
                      Resolved 'it's.txt' using previous resolution.\r\n\
                      Resolved 'a.ts' using previous resolution.\n\
                      Recorded preimage for 'f.txt'\n";
        let (g, _) = replying(
            CommandResult::exited(1)
                .stdout(CONFLICT_REPORT)
                .stderr(stderr),
        );
        let want = IntegrationConflict {
            conflicts: vec!["f.txt".into()],
            rerere_replayed: vec!["a.ts".into(), "it's.txt".into()],
        };
        assert_eq!(
            g.merge("x", &MergeOptions::new()).unwrap(),
            MergeOutcome::Conflict(want.clone())
        );
        assert_eq!(
            g.rebase("x", &RebaseOptions::new()).unwrap(),
            RebaseOutcome::Conflict(want.clone())
        );
        assert_eq!(g.rebase_continue().unwrap(), RebaseOutcome::Conflict(want));
    }

    #[test]
    fn modify_delete_is_named_too_and_each_path_appears_once() {
        let stdout = "CONFLICT (content): Merge conflict in a.ts\n\
                      CONFLICT (content): Merge conflict in a.ts\n\
                      CONFLICT (modify/delete): b.ts deleted in HEAD and modified in origin/main.\n\
                      CONFLICT (add/add): Merge conflict in c d.ts\n";
        let (g, _) = replying(CommandResult::exited(1).stdout(stdout));
        let MergeOutcome::Conflict(conflict) = g.merge("x", &MergeOptions::new()).unwrap() else {
            panic!("not a conflict");
        };
        assert_eq!(conflict.conflicts, ["a.ts", "b.ts", "c d.ts"]);
        assert!(conflict.rerere_replayed.is_empty());
    }

    #[test]
    fn soft_folds_a_refused_merge_but_a_conflict_stays_a_value() {
        use crate::SoftResult;
        let (g, _) = replying(CommandResult::exited(1));
        assert!(g.merge("nope", &MergeOptions::new()).is_err());
        // A conflict is a declared absence, so the call succeeds with a value.
        let (g, _) = replying(CommandResult::exited(1).stdout(CONFLICT_REPORT));
        assert!(matches!(
            g.merge("x", &MergeOptions::new()),
            Ok(MergeOutcome::Conflict(_))
        ));
        // `config_remove_section` returns a bool, but it is a mutation; soft
        // still reads a failure as false, which is why the doc warns.
        let (g, _) = replying(CommandResult::exited(2));
        assert!(!g.config_remove_section("a.b").soft().unwrap());
    }
}
