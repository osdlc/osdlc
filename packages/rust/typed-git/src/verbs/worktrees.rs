//! Linked worktrees: `worktree list`, `add`, `remove`, `move`, `unlock` and
//! `prune`, and the create, health-check and discard helpers.
//!
//! [`worktrees`] is the example of a version-gated verb: it needs
//! [`GitFeature::WorktreeListZ`] and falls back to the newline form.
//!
//! `worktree add <path> <commit-ish>` reads no path list, so a branch named
//! like a directory is never mistaken for a path, and it takes no `--` after
//! its revision.

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

use crate::Git;
use crate::SoftResult;
use crate::failure::GitFailure;
use crate::features::GitFeature;
use crate::paths::anchored;
use crate::verb::{GitVerb, Unreadable, native_path, positional};

/// One row of `git worktree list --porcelain`.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct Worktree {
    /// The worktree's absolute path, in the platform's form (`C:\x` on
    /// Windows, not git's `C:/x`).
    pub path: PathBuf,
    /// HEAD's sha, or `None` for an entry that reports none (a bare store).
    pub head: Option<String>,
    /// The checked-out branch's shortname, or `None` when detached.
    pub branch: Option<String>,
    /// HEAD is detached.
    pub detached: bool,
    /// The entry is a bare repository: git printed a literal `bare` line for
    /// it. Read from that line rather than from `head` being `None`: an
    /// unborn-HEAD checkout reports `HEAD 0000…`, and a prunable entry keeps
    /// the HEAD it had.
    pub bare: bool,
    /// `git worktree lock` was run on the entry; `prune` skips it and
    /// `remove` refuses it.
    pub locked: bool,
    /// The reason given to `git worktree lock --reason`, or `None` when none
    /// was. On git 2.36 or later it is the reason as written, newlines and
    /// all. On an older git it is the newline porcelain's text, where git
    /// C-quotes a reason holding a newline or other special characters, and
    /// the quotes stay.
    pub lock_reason: Option<String>,
}

/// `worktree list --porcelain` lines, however they were split, into rows.
fn worktree_records<'a>(lines: impl Iterator<Item = &'a [u8]>) -> Vec<Worktree> {
    let mut out = Vec::new();
    let mut cur: Option<Worktree> = None;
    let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
    for line in lines {
        if let Some(path) = line.strip_prefix(b"worktree ") {
            out.extend(cur.take());
            cur = Some(Worktree {
                path: native_path(path),
                head: None,
                branch: None,
                detached: false,
                bare: false,
                locked: false,
                lock_reason: None,
            });
            continue;
        }
        let Some(row) = cur.as_mut() else { continue };
        if let Some(head) = line.strip_prefix(b"HEAD ") {
            row.head = Some(text(head));
        } else if let Some(branch) = line.strip_prefix(b"branch ") {
            let branch = text(branch);
            row.branch = Some(
                branch
                    .strip_prefix("refs/heads/")
                    .map_or(branch.clone(), str::to_string),
            );
        } else if line == b"detached" {
            row.detached = true;
        } else if line == b"bare" {
            row.bare = true;
        } else if line == b"locked" || line.starts_with(b"locked ") {
            row.locked = true;
            let reason = line.get("locked ".len()..).unwrap_or_default();
            row.lock_reason = (!reason.is_empty()).then(|| text(reason));
        }
    }
    out.extend(cur);
    out
}

/// `git worktree list --porcelain -z`, parsed. `-z` (git 2.36) ends each
/// line with NUL, so a path or lock reason holding a newline reads as
/// written. On an older git the client runs the newline-split form instead,
/// which breaks on such a path and C-quotes such a reason.
fn worktrees() -> GitVerb<Vec<Worktree>> {
    GitVerb::new(["worktree", "list", "--porcelain", "-z"], &[], |r| {
        Ok(worktree_records(r.stdout.split(|b| *b == b'\0')))
    })
    .needs(
        GitFeature::WorktreeListZ,
        Some(GitVerb::new(
            ["worktree", "list", "--porcelain"],
            &[],
            |r| Ok(worktree_records(r.stdout.split(|b| *b == b'\n'))),
        )),
    )
}

/// `path` as an argv entry, refused when it starts with `-`, which git would
/// read as an option. Write `./-name` for such a path.
fn path_positional(method: &str, param: &str, path: &Path) -> Result<OsString, GitFailure> {
    if path.as_os_str().as_encoded_bytes().first() == Some(&b'-') {
        positional(method, param, &path.to_string_lossy())?;
    }
    Ok(path.into())
}

/// Options for [`Git::worktree_add`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WorktreeAddOptions {
    branch: Option<String>,
    reset_branch: bool,
    start_point: Option<String>,
    detach: bool,
    hooks_path: Option<PathBuf>,
}

impl WorktreeAddOptions {
    /// Check out HEAD (or a branch named like the path's last part, as git
    /// does) in the new worktree.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `-b <branch>`: create this branch at the start point; git refuses if
    /// it exists.
    #[must_use]
    pub fn branch(mut self, branch: impl Into<String>) -> Self {
        self.branch = Some(branch.into());
        self
    }

    /// `-B` rather than `-b`: create the branch, or reset an existing one, at
    /// the start point. git still refuses a branch checked out in another
    /// worktree. Without [`branch`](Self::branch) the call is refused before
    /// git runs.
    #[must_use]
    pub fn reset_branch(mut self, on: bool) -> Self {
        self.reset_branch = on;
        self
    }

    /// The commit the new worktree (and branch) starts at; HEAD when not set.
    #[must_use]
    pub fn start_point(mut self, start_point: impl Into<String>) -> Self {
        self.start_point = Some(start_point.into());
        self
    }

    /// `--detach`: check out the start point with no branch.
    #[must_use]
    pub fn detach(mut self, on: bool) -> Self {
        self.detach = on;
        self
    }

    /// `-c core.hooksPath=<hooks>` for the add: the hooks folder git runs
    /// the add's hooks (`post-checkout`) from. A folder with no hooks in it
    /// runs none. It is not written to any config, so later commands in the
    /// new worktree use the repository's hooks.
    #[must_use]
    pub fn hooks_path(mut self, hooks: impl Into<PathBuf>) -> Self {
        self.hooks_path = Some(hooks.into());
        self
    }
}

/// `git [-c core.hooksPath=<hooks>] worktree add [--detach] [-b|-B <branch>]
/// <path> [<start-point>]`.
fn worktree_add(path: &Path, opts: &WorktreeAddOptions) -> Result<GitVerb<()>, GitFailure> {
    if opts.reset_branch && opts.branch.is_none() {
        return Err(GitFailure::refused(
            "typed-git: worktree_add: reset_branch needs a branch".into(),
        ));
    }
    let mut argv = Vec::new();
    if let Some(hooks) = &opts.hooks_path {
        let mut setting = OsString::from("core.hooksPath=");
        setting.push(hooks);
        argv.extend([OsString::from("-c"), setting]);
    }
    argv.extend([OsString::from("worktree"), "add".into()]);
    if opts.detach {
        argv.push("--detach".into());
    }
    // Guarded: worktree add hands the name to a child `git branch`, which
    // would read a leading-dash value such as `-M` as an option.
    if let Some(branch) = &opts.branch {
        argv.push((if opts.reset_branch { "-B" } else { "-b" }).into());
        argv.push(positional("worktree_add", "branch", branch)?);
    }
    argv.push(path_positional("worktree_add", "path", path)?);
    if let Some(start) = &opts.start_point {
        argv.push(positional("worktree_add", "start_point", start)?);
    }
    Ok(GitVerb::new(argv, &[], |_| Ok(())))
}

/// `git worktree remove [--force] <path>`.
fn worktree_remove(path: &Path, force: bool) -> Result<GitVerb<()>, GitFailure> {
    let mut argv = vec![OsString::from("worktree"), "remove".into()];
    if force {
        argv.push("--force".into());
    }
    argv.push(path_positional("worktree_remove", "path", path)?);
    Ok(GitVerb::new(argv, &[], |_| Ok(())))
}

/// `git worktree move [--force] <from> <to>`.
fn worktree_move(from: &Path, to: &Path, force: bool) -> Result<GitVerb<()>, GitFailure> {
    let mut argv = vec![OsString::from("worktree"), "move".into()];
    if force {
        argv.push("--force".into());
    }
    argv.push(path_positional("worktree_move", "from", from)?);
    argv.push(path_positional("worktree_move", "to", to)?);
    Ok(GitVerb::new(argv, &[], |_| Ok(())))
}

/// `git worktree unlock <path>`.
fn worktree_unlock(path: &Path) -> Result<GitVerb<()>, GitFailure> {
    Ok(GitVerb::new(
        [
            OsString::from("worktree"),
            "unlock".into(),
            path_positional("worktree_unlock", "path", path)?,
        ],
        &[],
        |_| Ok(()),
    ))
}

/// `git worktree lock [--reason=<text>] <path>`.
fn worktree_lock(path: &Path, reason: Option<&str>) -> Result<GitVerb<()>, GitFailure> {
    let mut argv: Vec<OsString> = vec!["worktree".into(), "lock".into()];
    if let Some(reason) = reason {
        argv.push(format!("--reason={reason}").into());
    }
    argv.push(path_positional("worktree_lock", "path", path)?);
    Ok(GitVerb::new(argv, &[], |_| Ok(())))
}

/// Options for [`Git::worktree_prune`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WorktreePruneOptions {
    dry_run: bool,
    expire: Option<String>,
    strict: bool,
}

impl WorktreePruneOptions {
    /// Prune now, with git's default expiry.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--dry-run`: report what would be pruned and remove nothing.
    #[must_use]
    pub fn dry_run(mut self, on: bool) -> Self {
        self.dry_run = on;
        self
    }

    /// `--expire=<time>`: prune only records older than this
    /// (`2.weeks.ago`, `now`, `never`). Unset, a record is pruned whatever
    /// its age: only `git gc` reads `gc.worktreePruneExpire`. One that starts
    /// with `-` is refused.
    #[must_use]
    pub fn expire(mut self, time: impl Into<String>) -> Self {
        self.expire = Some(time.into());
        self
    }

    /// Fail on any output line that is not one of git's `Removing
    /// worktrees/<name>: <reason>` lines, instead of skipping it. Both
    /// streams are read, stdout first; blank lines are ignored. An
    /// unreadable line is an [`Exit`](crate::GitFailureKind::Exit) failure
    /// (or a git kind its output shows) whose
    /// [`unreadable`](crate::GitFailure::unreadable) is the first such line,
    /// so a caller can report it without reading git's output again. Use it
    /// where acting on a partly understood answer would be wrong, such as
    /// deciding what a prune would drop. Changes no argument git sees.
    #[must_use]
    pub fn strict(mut self, on: bool) -> Self {
        self.strict = on;
        self
    }
}

/// One worktree record [`Git::worktree_prune`] removed, or would remove.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct PrunedWorktree {
    /// The record's name under `$GIT_COMMON_DIR/worktrees/`.
    pub name: String,
    /// git's reason, such as `gitdir file points to non-existent location`.
    pub reason: String,
}

/// One `Removing worktrees/<name>: <reason>` line, or `None`. The name is
/// everything up to the last `: ` that leaves a reason, as the twin's
/// `^Removing worktrees\/(.+): (.+)$` reads it (its `.+` is greedy).
fn pruned_line(line: &str) -> Option<PrunedWorktree> {
    let line = line.strip_suffix('\r').unwrap_or(line);
    let rest = line.strip_prefix("Removing worktrees/")?;
    let (name, reason) = rest.rsplit_once(": ")?;
    (!name.is_empty() && !reason.is_empty()).then(|| PrunedWorktree {
        name: name.to_string(),
        reason: reason.to_string(),
    })
}

/// `git worktree prune --verbose [--dry-run] [--expire=<time>]` under
/// `LC_ALL=C`, reading git's `Removing worktrees/<name>: <reason>` lines from
/// stdout, then stderr: git 2.34 prints them on stdout, 2.35 and later on
/// stderr. With `strict`, the first other non-blank line on either stream is
/// unreadable, and the failure names it.
fn worktree_prune(opts: &WorktreePruneOptions) -> Result<GitVerb<Vec<PrunedWorktree>>, GitFailure> {
    let mut argv: Vec<OsString> = vec!["worktree".into(), "prune".into(), "--verbose".into()];
    if opts.dry_run {
        argv.push("--dry-run".into());
    }
    if let Some(expire) = &opts.expire {
        let mut flag = OsString::from("--expire=");
        flag.push(positional("worktree_prune", "expire", expire)?);
        argv.push(flag);
    }
    let strict = opts.strict;
    Ok(GitVerb::new(argv, &[], move |r| {
        let mut out = Vec::new();
        for stream in [r.stdout_lossy(), r.stderr_lossy()] {
            for line in stream.split('\n') {
                match pruned_line(line) {
                    Some(pruned) => out.push(pruned),
                    None if strict && !line.trim().is_empty() => {
                        let line = line.strip_suffix('\r').unwrap_or(line);
                        return Err(Unreadable::at_line(line));
                    }
                    None => {}
                }
            }
        }
        Ok(out)
    })
    .env("LC_ALL", "C"))
}

/// `id` when it is one folder name: not empty, `.` or `..`, and holding no
/// `/` or `\\`.
fn worktree_id(id: &str) -> Result<&str, GitFailure> {
    if id.is_empty() || id == "." || id == ".." || id.contains(['/', '\\']) {
        return Err(GitFailure::refused(format!(
            "typed-git: worktree_create: id must be one folder name (got {})",
            crate::verb::quoted(id)
        )));
    }
    Ok(id)
}

impl Git {
    /// The repository's worktrees, the main one first
    /// (`worktree list --porcelain -z`, or the newline form before git
    /// 2.36). This verb needs the git version, which the client probes once
    /// per runner unless one is pinned with
    /// [`with_git_version`](Self::with_git_version).
    ///
    /// # Errors
    /// Outside a repository, and below git 2.34
    /// ([`UnsupportedGit`](crate::GitFailureKind::UnsupportedGit)).
    pub fn worktrees(&self) -> Result<Vec<Worktree>, GitFailure> {
        self.exec(worktrees())
    }

    /// Adds a linked worktree at `path`
    /// (`worktree add [--detach] [-b|-B <branch>] <path> [<start-point>]`).
    /// git makes the folders above `path`. With
    /// [`hooks_path`](WorktreeAddOptions::hooks_path), the add runs its
    /// hooks from that folder: a detached add with an empty hooks folder
    /// checks a commit out with no hook run and no branch made.
    ///
    /// # Errors
    /// [`Refused`](crate::GitFailureKind::Refused) for `reset_branch` without
    /// a branch, or a path, branch or start point that starts with `-`. Any
    /// non-zero exit: an existing branch with `-b`, a path that exists and
    /// is not empty, a branch checked out elsewhere.
    pub fn worktree_add(
        &self,
        path: impl AsRef<Path>,
        opts: &WorktreeAddOptions,
    ) -> Result<(), GitFailure> {
        self.exec(worktree_add(path.as_ref(), opts)?)
    }

    /// Removes the linked worktree at `path` (`worktree remove [--force]`).
    /// `force` removes one with uncommitted changes too. The branch is kept.
    ///
    /// # Errors
    /// A dirty worktree without `force`; a locked one, with `force` too (call
    /// [`worktree_unlock`](Self::worktree_unlock) first); a path that is not
    /// a worktree; a refused path.
    pub fn worktree_remove(&self, path: impl AsRef<Path>, force: bool) -> Result<(), GitFailure> {
        self.exec(worktree_remove(path.as_ref(), force)?)
    }

    /// Moves the linked worktree at `from` to `to`
    /// (`worktree move [--force] <from> <to>`). A dirty one moves too. `force`
    /// takes a `to` that is still registered to a worktree whose folder is
    /// gone.
    ///
    /// # Errors
    /// A `from` that is not a worktree; a locked one, with `force` too (call
    /// [`worktree_unlock`](Self::worktree_unlock) first); a `to` that exists;
    /// a refused path.
    pub fn worktree_move(
        &self,
        from: impl AsRef<Path>,
        to: impl AsRef<Path>,
        force: bool,
    ) -> Result<(), GitFailure> {
        self.exec(worktree_move(from.as_ref(), to.as_ref(), force)?)
    }

    /// Clears the lock on the worktree at `path` (`worktree unlock`).
    ///
    /// # Errors
    /// A worktree that is not locked, a path that is not a worktree, a
    /// refused path.
    pub fn worktree_unlock(&self, path: impl AsRef<Path>) -> Result<(), GitFailure> {
        self.exec(worktree_unlock(path.as_ref())?)
    }

    /// Locks the worktree at `path` (`worktree lock [--reason=<text>]`), so
    /// it is not pruned, moved or removed. `reason` is what
    /// [`worktrees`](Self::worktrees) reports in
    /// [`lock_reason`](Worktree::lock_reason).
    ///
    /// # Errors
    /// A worktree already locked, a path that is not a worktree, a refused
    /// path.
    pub fn worktree_lock(
        &self,
        path: impl AsRef<Path>,
        reason: Option<&str>,
    ) -> Result<(), GitFailure> {
        self.exec(worktree_lock(path.as_ref(), reason)?)
    }

    /// Drops the records of worktrees whose folders are gone, and answers
    /// them (`worktree prune --verbose [--dry-run] [--expire=<time>]`). With
    /// [`dry_run`](WorktreePruneOptions::dry_run) nothing is removed and the
    /// answer is what would be. git reports them on stdout (git 2.34) or
    /// stderr (2.35 and later), and both are read, stdout first; the verb
    /// runs with `LC_ALL=C` so the lines read the same in every locale. A
    /// locked worktree is never pruned. Every such record goes, not one: to drop a
    /// single one, use [`worktree_remove`](Self::worktree_remove) on its
    /// path. Other lines are skipped, unless
    /// [`strict`](WorktreePruneOptions::strict) is set.
    ///
    /// # Errors
    /// Outside a repository; a refused expiry; with `strict`, a non-blank
    /// line on either stream that is not a `Removing worktrees/` line,
    /// named by [`GitFailure::unreadable`].
    pub fn worktree_prune(
        &self,
        opts: &WorktreePruneOptions,
    ) -> Result<Vec<PrunedWorktree>, GitFailure> {
        self.exec(worktree_prune(opts)?)
    }

    /// Creates a worktree at `<base>/<id>` on `branch`, and answers its path.
    ///
    /// A relative `base` is read from this client's directory, so
    /// `Path::new(".worktrees")` puts it at `<cwd>/.worktrees/<id>`; an
    /// absolute one is used as it is. `base` is created when missing.
    ///
    /// `branch` is made at HEAD when it does not exist, and checked out when
    /// it does. When `<base>/<id>` already exists on disk, its path is
    /// answered as it is, without checking what it holds: use
    /// [`worktree_is_healthy`](Self::worktree_is_healthy) for that.
    /// `hooks_path` is [`WorktreeAddOptions::hooks_path`] for the add.
    ///
    /// # Errors
    /// [`Refused`](crate::GitFailureKind::Refused) for an `id` that is not
    /// one folder name, and for a `base` that cannot be created (the message
    /// names it and the filesystem error); as [`worktree_add`](Self::worktree_add) and
    /// [`branch_exists`](Self::branch_exists).
    pub fn worktree_create(
        &self,
        base: impl AsRef<Path>,
        branch: &str,
        id: &str,
        hooks_path: Option<&Path>,
    ) -> Result<PathBuf, GitFailure> {
        // Absolute, because git runs in `cwd` and would join it again.
        let dir = anchored(self.cwd().join(base));
        let path = dir.join(worktree_id(id)?);
        if path.exists() {
            return Ok(path);
        }
        if let Err(error) = fs::create_dir_all(&dir) {
            return Err(GitFailure::refused(format!(
                "typed-git: worktree_create: cannot create {}: {error}",
                dir.display()
            )));
        }
        let mut opts = if self.branch_exists(branch)? {
            WorktreeAddOptions::new().start_point(branch)
        } else {
            WorktreeAddOptions::new().branch(branch)
        };
        if let Some(hooks) = hooks_path {
            opts = opts.hooks_path(hooks);
        }
        self.worktree_add(&path, &opts)?;
        Ok(path)
    }

    /// Whether `path` (relative to this client's directory) is the top of a
    /// git working tree whose HEAD names a commit. `false` means the
    /// worktree is missing or broken (its registration pruned, its HEAD
    /// unborn or unreadable) and should be made again. A folder inside some
    /// other checkout is `false` too: `path` itself must be the top level.
    /// A client bound to a repository asks about `path` without that binding.
    ///
    /// # Errors
    /// A `top_level` that fails rather than answering (git missing, a
    /// timeout).
    pub fn worktree_is_healthy(&self, path: impl AsRef<Path>) -> Result<bool, GitFailure> {
        let Ok(path) = fs::canonicalize(self.cwd().join(path)) else {
            return Ok(false);
        };
        let there = self.unbound_at(&path);
        let top = there
            .top_level()?
            .and_then(|top| fs::canonicalize(top).ok());
        if top.as_deref() != Some(path.as_path()) {
            return Ok(false);
        }
        there.has_history().soft()
    }

    /// Removes the worktree at `path` and whatever it holds
    /// (`worktree remove --force`), keeping its branch. Nothing is done when
    /// `path` (relative to this client's directory) does not exist.
    ///
    /// # Errors
    /// As [`worktree_remove`](Self::worktree_remove).
    pub fn worktree_discard(&self, path: impl AsRef<Path>) -> Result<(), GitFailure> {
        let path = path.as_ref();
        if !self.cwd().join(path).exists() {
            return Ok(());
        }
        self.worktree_remove(path, true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::GitFailureKind;
    use command_seam::CommandResult;
    use command_seam::testing::{FakeRunner, key_of};
    use std::sync::Arc;

    const SHA: &str = "1111111111111111111111111111111111111111";

    fn git(version: &str, key: &str, stdout: &str) -> (Git, Arc<FakeRunner>) {
        let runner =
            Arc::new(FakeRunner::new().answer(key, CommandResult::exited(0).stdout(stdout)));
        let g = Git::new("/r")
            .with_runner(runner.clone())
            .with_git_version(version.parse().unwrap());
        (g, runner)
    }

    #[test]
    fn reads_every_field_of_the_nul_form() {
        let out = format!(
            "worktree /src/app\0HEAD {SHA}\0branch refs/heads/main\0\0\
             worktree /src/wt\0HEAD {SHA}\0detached\0locked line one\nline two\0\0\
             worktree /src/bare.git\0bare\0\0\
             worktree /src/l\0HEAD {SHA}\0branch refs/heads/feat/x\0locked\0\0"
        );
        let (g, r) = git("2.36.0", "worktree list --porcelain -z", &out);
        let rows = g.worktrees().unwrap();
        assert_eq!(key_of(&r.calls()[0].args), "worktree list --porcelain -z");
        assert_eq!(rows.len(), 4);
        assert_eq!(rows[0].path, PathBuf::from("/src/app"));
        assert_eq!(rows[0].branch.as_deref(), Some("main"));
        assert_eq!(rows[0].head.as_deref(), Some(SHA));
        assert!(rows[1].detached && rows[1].locked);
        assert_eq!(rows[1].lock_reason.as_deref(), Some("line one\nline two"));
        assert!(rows[2].bare);
        assert_eq!(rows[2].head, None);
        assert_eq!(rows[3].branch.as_deref(), Some("feat/x"));
        assert!(rows[3].locked);
        assert_eq!(rows[3].lock_reason, None);
    }

    #[test]
    fn an_older_git_reads_the_newline_form() {
        let out = format!("worktree /src/app\nHEAD {SHA}\nbranch refs/heads/main\n\n");
        let (g, r) = git("2.35.1", "worktree list --porcelain", &out);
        let rows = g.worktrees().unwrap();
        assert_eq!(key_of(&r.calls()[0].args), "worktree list --porcelain");
        assert_eq!(rows[0].branch.as_deref(), Some("main"));
    }

    #[test]
    fn below_the_floor_it_fails_before_git_runs() {
        let (g, r) = git("2.30.0", "x", "");
        let err = g.worktrees().unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::UnsupportedGit);
        assert!(r.calls().is_empty());
    }

    fn recorder() -> (Git, Arc<FakeRunner>) {
        let runner = Arc::new(FakeRunner::from_fn(|_, _| Some(CommandResult::exited(0))));
        (Git::new("/repo").with_runner(runner.clone()), runner)
    }

    fn keys(r: &FakeRunner) -> Vec<String> {
        r.calls().iter().map(|c| key_of(&c.args)).collect()
    }

    #[test]
    fn worktree_add_builds_detach_branch_reset_and_start_point() {
        let (g, r) = recorder();
        g.worktree_add(
            "/wt",
            &WorktreeAddOptions::new()
                .detach(true)
                .start_point("origin/main"),
        )
        .unwrap();
        g.worktree_add(
            "/wt2",
            &WorktreeAddOptions::new()
                .branch("task/x")
                .start_point("origin/main"),
        )
        .unwrap();
        g.worktree_add(
            "/wt",
            &WorktreeAddOptions::new()
                .branch("reuse")
                .reset_branch(true)
                .start_point("main"),
        )
        .unwrap();
        g.worktree_add(
            "/wt2",
            &WorktreeAddOptions::new().branch("reuse").reset_branch(true),
        )
        .unwrap();
        g.worktree_add("/wt3", &WorktreeAddOptions::new()).unwrap();
        assert_eq!(
            keys(&r),
            [
                "worktree add --detach /wt origin/main",
                "worktree add -b task/x /wt2 origin/main",
                "worktree add -B reuse /wt main",
                "worktree add -B reuse /wt2",
                "worktree add /wt3",
            ]
        );
    }

    #[test]
    fn a_detached_add_can_run_its_hooks_from_a_chosen_folder() {
        let (g, r) = recorder();
        g.worktree_add(
            "/wt",
            &WorktreeAddOptions::new()
                .detach(true)
                .start_point("abc")
                .hooks_path("/no/hooks"),
        )
        .unwrap();
        assert_eq!(
            keys(&r),
            ["-c core.hooksPath=/no/hooks worktree add --detach /wt abc"]
        );
    }

    #[test]
    fn worktree_add_refusals_come_before_git_runs() {
        let (g, r) = recorder();
        let refused = |opts: WorktreeAddOptions, path: &str| {
            let err = g.worktree_add(path, &opts).unwrap_err();
            assert_eq!(err.kind(), GitFailureKind::Refused, "{err}");
            err
        };
        let err = refused(WorktreeAddOptions::new().reset_branch(true), "/wt");
        assert_eq!(
            err.message(),
            "typed-git: worktree_add: reset_branch needs a branch"
        );
        refused(WorktreeAddOptions::new(), "-x");
        refused(WorktreeAddOptions::new().start_point("-x"), "/wt");
        refused(
            WorktreeAddOptions::new()
                .branch("b")
                .reset_branch(true)
                .start_point("-x"),
            "/wt",
        );
        // `worktree add` hands the name to `git branch`: `-B -M` renames HEAD's branch.
        refused(WorktreeAddOptions::new().branch("-M"), "/wt");
        refused(
            WorktreeAddOptions::new().branch("-M").reset_branch(true),
            "/wt",
        );
        assert!(r.calls().is_empty());
    }

    #[test]
    fn remove_move_unlock_and_prune_build_their_argv() {
        let (g, r) = recorder();
        g.worktree_remove("/wt", false).unwrap();
        g.worktree_remove("/wt", true).unwrap();
        g.worktree_move("/old", "/new", true).unwrap();
        g.worktree_move("/old", "/new", false).unwrap();
        g.worktree_unlock("/wt").unwrap();
        g.worktree_prune(&WorktreePruneOptions::new()).unwrap();
        g.worktree_prune(
            &WorktreePruneOptions::new()
                .dry_run(true)
                .expire("2.weeks.ago"),
        )
        .unwrap();
        g.worktree_lock("/wt", None).unwrap();
        g.worktree_lock("/wt", Some("on a USB disk")).unwrap();
        assert_eq!(
            keys(&r),
            [
                "worktree remove /wt",
                "worktree remove --force /wt",
                "worktree move --force /old /new",
                "worktree move /old /new",
                "worktree unlock /wt",
                "worktree prune --verbose",
                "worktree prune --verbose --dry-run --expire=2.weeks.ago",
                "worktree lock /wt",
                "worktree lock '--reason=on a USB disk' /wt",
            ]
        );
        for err in [
            g.worktree_remove("-x", true).unwrap_err(),
            g.worktree_unlock("-x").unwrap_err(),
            g.worktree_lock("-x", None).unwrap_err(),
            g.worktree_move("/wt", "-x", false).unwrap_err(),
            g.worktree_move("-x", "/wt", false).unwrap_err(),
            g.worktree_prune(&WorktreePruneOptions::new().expire("-x"))
                .unwrap_err(),
        ] {
            assert_eq!(err.kind(), GitFailureKind::Refused);
        }
        assert_eq!(r.calls().len(), 9);
        // `./-x` is how a leading-dash path is passed.
        g.worktree_remove("./-x", false).unwrap();
        assert_eq!(keys(&r)[9], "worktree remove ./-x");
    }

    #[test]
    fn strict_worktree_prune_fails_on_a_line_it_cannot_read() {
        let answer = |stdout: &'static str, stderr: &'static str| {
            let runner = Arc::new(FakeRunner::from_fn(move |_, _| {
                Some(CommandResult::exited(0).stdout(stdout).stderr(stderr))
            }));
            Git::new("/r").with_runner(runner)
        };
        let noisy = answer(
            "",
            "Removing worktrees/gone: gitdir file points to non-existent location\n\
             warning: something else\n",
        );
        assert_eq!(
            noisy
                .worktree_prune(&WorktreePruneOptions::new())
                .unwrap()
                .len(),
            1
        );
        let err = noisy
            .worktree_prune(&WorktreePruneOptions::new().dry_run(true).strict(true))
            .unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Exit);
        assert_eq!(err.unreadable(), Some("warning: something else"));

        let clean = answer(
            "",
            "Removing worktrees/gone: gitdir file points to non-existent location\r\n  \n",
        );
        assert_eq!(
            clean
                .worktree_prune(&WorktreePruneOptions::new().strict(true))
                .unwrap()
                .len(),
            1
        );
        // stdout is read too, before stderr, and the line is named without
        // its CR.
        let said = answer("hello\r\n", "warning: later\n");
        assert!(
            said.worktree_prune(&WorktreePruneOptions::new())
                .unwrap()
                .is_empty()
        );
        let err = said
            .worktree_prune(&WorktreePruneOptions::new().strict(true))
            .unwrap_err();
        assert_eq!(err.unreadable(), Some("hello"));
        // Other failures name no line.
        let broken = Git::new("/r").with_runner(Arc::new(FakeRunner::from_fn(|_, _| {
            Some(CommandResult::exited(128).stderr("fatal: not a git repository\n"))
        })));
        let err = broken
            .worktree_prune(&WorktreePruneOptions::new().strict(true))
            .unwrap_err();
        assert_eq!(err.unreadable(), None);
    }

    #[test]
    fn worktree_prune_reads_git_2_34s_report_from_stdout() {
        // git 2.34 prints the lines on stdout; 2.35 and later on stderr.
        let runner = Arc::new(FakeRunner::from_fn(|_, _| {
            Some(
                CommandResult::exited(0)
                    .stdout("Removing worktrees/old: gitdir file points to non-existent location\n")
                    .stderr("Removing worktrees/new: not a valid directory\n"),
            )
        }));
        let g = Git::new("/r").with_runner(runner);
        let pruned = g
            .worktree_prune(&WorktreePruneOptions::new().strict(true))
            .unwrap();
        assert_eq!(
            pruned,
            [
                PrunedWorktree {
                    name: "old".into(),
                    reason: "gitdir file points to non-existent location".into(),
                },
                PrunedWorktree {
                    name: "new".into(),
                    reason: "not a valid directory".into(),
                },
            ]
        );
    }

    #[test]
    fn worktree_prune_reads_its_report_from_stderr_in_the_c_locale() {
        let runner = Arc::new(FakeRunner::from_fn(|_, _| {
            Some(CommandResult::exited(0).stderr(
                "Removing worktrees/gone: gitdir file points to non-existent location\r\n\
                 warning: something else\n\
                 Removing worktrees/a: b: invalid gitdir file\n",
            ))
        }));
        let g = Git::new("/r").with_runner(runner.clone());
        let pruned = g
            .worktree_prune(&WorktreePruneOptions::new().dry_run(true))
            .unwrap();
        assert_eq!(
            pruned,
            [
                PrunedWorktree {
                    name: "gone".into(),
                    reason: "gitdir file points to non-existent location".into(),
                },
                // The twin's regex is greedy: the name runs to the last `: `.
                PrunedWorktree {
                    name: "a: b".into(),
                    reason: "invalid gitdir file".into(),
                },
            ]
        );
        let command_seam::EnvMode::Extend(env) = &runner.calls()[0].opts.env else {
            panic!("expected Extend")
        };
        assert!(
            env.iter()
                .any(|(k, v)| k == "LC_ALL" && v.as_deref() == Some("C".as_ref()))
        );
    }

    #[test]
    fn worktree_create_checks_out_an_existing_branch_and_makes_a_new_one() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        // `branch --list` names `have` only; every other call succeeds.
        let runner = Arc::new(FakeRunner::from_fn(|args, _| {
            let listing = args.get(1).is_some_and(|a| a == "--list");
            let have = args.last().is_some_and(|a| a == "have");
            Some(if listing && have {
                CommandResult::exited(0).stdout("refs/heads/have\n")
            } else {
                CommandResult::exited(0)
            })
        }));
        let g = Git::new(&root).with_runner(runner.clone());
        assert_eq!(
            g.worktree_create(".wt", "have", "a", None).unwrap(),
            root.join(".wt/a")
        );
        // The base folder is made when missing.
        assert!(root.join(".wt").is_dir());
        assert_eq!(
            g.worktree_create(root.join(".wt"), "new", "b", Some(Path::new("/h")))
                .unwrap(),
            root.join(".wt/b")
        );
        let wt = root.join(".wt");
        // Quoted as `key_of` quotes a word, so a Windows path's `\` and `~`
        // compare too.
        let path = |id: &str| command_seam::shell_quote(&wt.join(id).to_string_lossy());
        assert_eq!(
            runner
                .calls()
                .iter()
                .map(|c| key_of(&c.args))
                .filter(|k| k.contains("worktree add"))
                .collect::<Vec<_>>(),
            [
                format!("worktree add {} have", path("a")),
                format!("-c core.hooksPath=/h worktree add -b new {}", path("b")),
            ]
        );
        assert_eq!(runner.calls().len(), 4);
        for id in ["", ".", "..", "a/b", "a\\b"] {
            let err = g.worktree_create(".wt", "new", id, None).unwrap_err();
            assert_eq!(err.kind(), GitFailureKind::Refused, "{id:?}");
            assert!(err.message().contains("one folder name"));
        }
        assert_eq!(runner.calls().len(), 4);
    }

    #[test]
    fn worktree_discard_does_nothing_for_a_missing_path() {
        let (g, r) = recorder();
        g.worktree_discard("/no/such/worktree").unwrap();
        assert!(!g.worktree_is_healthy("/no/such/worktree").unwrap());
        assert!(r.calls().is_empty());
    }
}
