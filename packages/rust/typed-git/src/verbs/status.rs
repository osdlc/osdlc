//! Status, the index, ignore and attributes: `status`, `ls-files`,
//! `check-ignore`, `check-attr`, `add`, `clean`, `reset --hard` and
//! `checkout`, plus the merge and rebase state of a checkout.
//!
//! Paths come back as git prints them, as `String`s with `/` separators on
//! every platform, decoded as UTF-8 (a name that is not valid UTF-8 comes
//! back with U+FFFD in it; read such names with [`Git::raw`]). `status` gives
//! them from the repository root; `ls-files` gives them from the client's
//! directory, and lists only what is at or below it.

use std::collections::{BTreeSet, HashSet};
use std::ffi::OsString;

use command_seam::CommandResult;

use crate::Git;
use crate::failure::GitFailure;
use crate::verb::{GitVerb, Unreadable, answered, nothing, positional, split_lines};

// ── types ───────────────────────────────────────────────────────────────────

/// One `git status --porcelain -z` record, from
/// [`status_entries`](Git::status_entries).
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct StatusEntry {
    /// The index status column: `M`, `A`, `D`, `R`, `C`, `T`, `U`, `?`, `!`
    /// or a space.
    pub x: char,
    /// The worktree status column, the same letters.
    pub y: char,
    /// The path; for a rename or copy, the destination.
    pub path: String,
}

/// One ignore rule that matched a path, as `git check-ignore -v` reports it.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct IgnoreMatch {
    /// The path asked about, as given.
    pub path: String,
    /// The file holding the rule (a `.gitignore`, `.git/info/exclude`, or the
    /// global excludes file).
    pub source: String,
    /// 1-based line of the rule in `source`.
    pub line: u32,
    /// The pattern as written; a leading `!` marks a negation, which
    /// un-ignores the path.
    pub pattern: String,
}

/// One attribute of one path, as `git check-attr` reports it.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct AttrValue {
    /// The path asked about, as given.
    pub path: String,
    /// The attribute's name.
    pub attr: String,
    /// `set`, `unset`, `unspecified`, or the value after `=` as written.
    pub value: String,
}

/// One row of `git ls-files -v`.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct TaggedFile {
    /// The status tag, verbatim: `H` for an ordinary tracked file, `S` for
    /// skip-worktree, and a lowercase letter for assume-unchanged.
    pub tag: char,
    /// The path.
    pub path: String,
}

/// One submodule the index records: a gitlink entry (`ls-files --stage`,
/// mode `160000`).
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct IndexSubmodule {
    /// The submodule's path from the client's directory, `/`-separated.
    pub path: String,
    /// The commit the index records for it, which need not be the one checked
    /// out.
    pub commit: String,
}

/// One `git ls-files -u` row: the same path appears once per present stage.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct UnmergedEntry {
    /// The file mode, such as `100644`.
    pub mode: String,
    /// The blob at this stage.
    pub sha: String,
    /// 1 = merge base, 2 = ours, 3 = theirs.
    pub stage: u8,
    /// The path.
    pub path: String,
}

/// Which side of a conflict to take wholesale, for
/// [`checkout_side`](Git::checkout_side).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ConflictSide {
    /// `--ours`.
    Ours,
    /// `--theirs`.
    Theirs,
}

impl ConflictSide {
    /// The flag: `--ours` or `--theirs`.
    pub const fn flag(self) -> &'static str {
        match self {
            Self::Ours => "--ours",
            Self::Theirs => "--theirs",
        }
    }
}

/// Options for [`ls_files`](Git::ls_files).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LsFilesOptions {
    cached: bool,
    others: bool,
    exclude_standard: bool,
    directory: bool,
    with_tree: Option<String>,
    paths: Vec<String>,
}

impl LsFilesOptions {
    /// No flags: git's default, the files in the index.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--cached`: files in the index.
    #[must_use]
    pub fn cached(mut self, on: bool) -> Self {
        self.cached = on;
        self
    }

    /// `--others`: files git is not tracking.
    #[must_use]
    pub fn others(mut self, on: bool) -> Self {
        self.others = on;
        self
    }

    /// `--exclude-standard`: apply `.gitignore` and friends.
    #[must_use]
    pub fn exclude_standard(mut self, on: bool) -> Self {
        self.exclude_standard = on;
        self
    }

    /// `--directory`: list a wholly untracked directory once, as `dir/`.
    #[must_use]
    pub fn directory(mut self, on: bool) -> Self {
        self.directory = on;
        self
    }

    /// `--with-tree=<tree-ish>`: also list the paths that exist in this
    /// tree, as if they were in the index, so a path deleted from the index
    /// but in HEAD still matches. A tree-ish that starts with `-` is
    /// refused.
    #[must_use]
    pub fn with_tree(mut self, tree_ish: impl Into<String>) -> Self {
        self.with_tree = Some(tree_ish.into());
        self
    }

    /// Pathspecs, passed after `--`.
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

/// Options for [`add`](Git::add).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AddOptions {
    all: bool,
    update: bool,
    intent_to_add: bool,
}

impl AddOptions {
    /// No flags: stage the paths' changes.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--all`: stage deletions and untracked files too, not just changes.
    #[must_use]
    pub fn all(mut self, on: bool) -> Self {
        self.all = on;
        self
    }

    /// `--update`: stage changes and deletions to tracked files only.
    #[must_use]
    pub fn update(mut self, on: bool) -> Self {
        self.update = on;
        self
    }

    /// `--intent-to-add`: record new files as empty so `git diff` lists them.
    #[must_use]
    pub fn intent_to_add(mut self, on: bool) -> Self {
        self.intent_to_add = on;
        self
    }
}

/// Options for [`clean`](Git::clean).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CleanOptions {
    directories: bool,
    nested: bool,
}

impl CleanOptions {
    /// `-f` alone: untracked files only.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `-d`: also delete untracked directories.
    #[must_use]
    pub fn directories(mut self, on: bool) -> Self {
        self.directories = on;
        self
    }

    /// A second `-f`, so a nested repository (a populated submodule) is
    /// deleted too.
    #[must_use]
    pub fn nested(mut self, on: bool) -> Self {
        self.nested = on;
        self
    }
}

/// Options for [`checkout`](Git::checkout).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CheckoutOptions {
    branch: Option<String>,
    reset_branch: bool,
    force: bool,
    no_track: bool,
}

impl CheckoutOptions {
    /// Switch to the ref. git makes a local branch when the ref is the name
    /// of a branch only a remote has (`checkout.guess`), and otherwise none.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Create (or with [`reset_branch`](Self::reset_branch), repoint) this
    /// branch at the ref.
    #[must_use]
    pub fn branch(mut self, name: impl Into<String>) -> Self {
        self.branch = Some(name.into());
        self
    }

    /// `-B` rather than `-b`: point an existing branch at the ref instead of
    /// failing because it exists. What reusing one worktree across many
    /// branches needs.
    #[must_use]
    pub fn reset_branch(mut self, on: bool) -> Self {
        self.reset_branch = on;
        self
    }

    /// `--force`: discard local modifications rather than refusing.
    #[must_use]
    pub fn force(mut self, on: bool) -> Self {
        self.force = on;
        self
    }

    /// `--no-track`: write no `branch.<branch>.remote` and `.merge` for the
    /// branch [`branch`](Self::branch) creates, which git otherwise writes
    /// when the ref is a remote-tracking branch (or any branch, under
    /// `branch.autoSetupMerge=always`). Only with a branch.
    #[must_use]
    pub fn no_track(mut self, on: bool) -> Self {
        self.no_track = on;
        self
    }
}

/// A change in one column of a path's status: what is staged (the index
/// against HEAD) or what is not (the worktree against the index).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum StatusChange {
    /// `M`: the content changed.
    Modified,
    /// `T`: the file type changed (a file became a symlink, say).
    TypeChanged,
    /// `A`: added. In the worktree column, a path added with
    /// `--intent-to-add`.
    Added,
    /// `D`: deleted.
    Deleted,
    /// `R`: renamed; [`PathStatus::from`] holds the source.
    Renamed,
    /// `C`: copied; [`PathStatus::from`] holds the source.
    Copied,
}

impl StatusChange {
    /// One column of a porcelain v2 `XY` field: `Ok(None)` for `.`, no change.
    fn from_code(code: char) -> Result<Option<Self>, Unreadable> {
        Ok(Some(match code {
            '.' => return Ok(None),
            'M' => Self::Modified,
            'T' => Self::TypeChanged,
            'A' => Self::Added,
            'D' => Self::Deleted,
            'R' => Self::Renamed,
            'C' => Self::Copied,
            _ => return Err(Unreadable::output()),
        }))
    }
}

/// How an unmerged path conflicts: which sides added, deleted or modified
/// it. A resolver that treats every conflict as both-modified will delete
/// files.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum StatusConflict {
    /// `DD`: both sides deleted it.
    BothDeleted,
    /// `AU`: added by us.
    AddedByUs,
    /// `UD`: deleted by them, modified by us.
    DeletedByThem,
    /// `UA`: added by them.
    AddedByThem,
    /// `DU`: deleted by us, modified by them.
    DeletedByUs,
    /// `AA`: both sides added it.
    BothAdded,
    /// `UU`: both sides modified it.
    BothModified,
}

impl StatusConflict {
    fn from_code(xy: &str) -> Result<Self, Unreadable> {
        Ok(match xy {
            "DD" => Self::BothDeleted,
            "AU" => Self::AddedByUs,
            "UD" => Self::DeletedByThem,
            "UA" => Self::AddedByThem,
            "DU" => Self::DeletedByUs,
            "AA" => Self::BothAdded,
            "UU" => Self::BothModified,
            _ => return Err(Unreadable::output()),
        })
    }
}

/// One changed path in a [`StatusReport`], with every state git reports for
/// it at once: a path can be staged and modified again since, or added with
/// `--intent-to-add` and so have only a worktree change.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct PathStatus {
    /// Repository-relative and `/`-separated; for a rename or copy, where the
    /// file is now.
    pub path: String,
    /// The source of a rename or copy, in either column; `None` otherwise.
    pub from: Option<String>,
    /// What is staged: the index against HEAD. `None` when nothing is.
    pub staged: Option<StatusChange>,
    /// What is not staged: the worktree against the index. `None` when
    /// nothing is.
    pub unstaged: Option<StatusChange>,
    /// Neither tracked nor ignored. Such a path has no other state.
    pub untracked: bool,
    /// Unmerged: how both sides touched it. Such a path has no staged or
    /// unstaged change.
    pub unmerged: Option<StatusConflict>,
    /// Ignored, reported only with [`StatusReportOptions::ignored`]. Such a
    /// path has no other state.
    pub ignored: bool,
    /// The similarity score of a rename or copy (`R100` is `100`); `None`
    /// for every other entry.
    pub score: Option<u8>,
    /// For a submodule, its state; `None` for any other path.
    pub submodule: Option<SubmoduleStatus>,
}

impl PathStatus {
    fn new(path: String) -> Self {
        Self {
            path,
            from: None,
            staged: None,
            unstaged: None,
            untracked: false,
            unmerged: None,
            ignored: false,
            score: None,
            submodule: None,
        }
    }
}

/// The state of a submodule entry, from the `S<c><m><u>` field of a status
/// record.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct SubmoduleStatus {
    /// The submodule's checked-out commit differs from the one recorded.
    pub commit_changed: bool,
    /// The submodule has modified tracked files.
    pub modified: bool,
    /// The submodule has untracked files.
    pub untracked: bool,
}

impl SubmoduleStatus {
    /// The `<sub>` field: `N...` for a path that is not a submodule.
    fn from_field(sub: &str) -> Option<Self> {
        let rest = sub.strip_prefix('S')?;
        let mut flags = rest.chars();
        Some(Self {
            commit_changed: flags.next() == Some('C'),
            modified: flags.next() == Some('M'),
            untracked: flags.next() == Some('U'),
        })
    }
}

/// Which untracked files [`Git::status_report`] lists
/// (`--untracked-files=<mode>`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum UntrackedFiles {
    /// `all`, the default here: each untracked file.
    #[default]
    All,
    /// `normal`: an untracked folder as one `dir/` entry.
    Normal,
    /// `no`: no untracked files.
    No,
}

impl UntrackedFiles {
    /// The flag.
    pub const fn flag(self) -> &'static str {
        match self {
            Self::All => "--untracked-files=all",
            Self::Normal => "--untracked-files=normal",
            Self::No => "--untracked-files=no",
        }
    }
}

/// Options for [`Git::status_report`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StatusReportOptions {
    paths: Vec<String>,
    untracked_files: UntrackedFiles,
    ignored: bool,
    no_renames: bool,
    ignore_submodules: Option<crate::DiffIgnoreSubmodules>,
}

impl StatusReportOptions {
    /// Every path, each untracked file listed, renames detected.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Pathspecs, passed after `--`, so a large tree is not walked. To read
    /// each one literally (a file named `:a.md` or `*.md`), set
    /// `GIT_LITERAL_PATHSPECS=1` on the call:
    /// `git.with_call(&CallOptions::new().env("GIT_LITERAL_PATHSPECS", "1"))`.
    #[must_use]
    pub fn paths<I, S>(mut self, paths: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.paths = paths.into_iter().map(Into::into).collect();
        self
    }

    /// `--untracked-files=<mode>`; [`UntrackedFiles::All`] when not set.
    /// Always passed, so `status.showUntrackedFiles` in the user's config
    /// cannot hide untracked files.
    #[must_use]
    pub fn untracked_files(mut self, mode: UntrackedFiles) -> Self {
        self.untracked_files = mode;
        self
    }

    /// `--ignored`: report ignored files too, as entries with
    /// [`ignored`](PathStatus::ignored) set. With [`UntrackedFiles::All`]
    /// each file in an ignored folder is its own entry.
    #[must_use]
    pub fn ignored(mut self, on: bool) -> Self {
        self.ignored = on;
        self
    }

    /// `--no-renames`: a staged rename reads as a delete plus an add.
    /// Without it rename detection is pinned on (`--renames`), whatever
    /// `status.renames` says.
    #[must_use]
    pub fn no_renames(mut self, on: bool) -> Self {
        self.no_renames = on;
        self
    }

    /// `--ignore-submodules=<when>`.
    #[must_use]
    pub fn ignore_submodules(mut self, when: crate::DiffIgnoreSubmodules) -> Self {
        self.ignore_submodules = Some(when);
        self
    }
}

/// A checkout's whole status from one `git status`: where HEAD is, what it
/// tracks, and every changed path.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct StatusReport {
    /// HEAD's sha; `None` before the first commit.
    pub head: Option<String>,
    /// The checked-out branch; `None` when HEAD is detached. On an unborn
    /// HEAD it is the branch the first commit will create.
    pub branch: Option<String>,
    /// The upstream this branch tracks (`origin/main`), when it has one.
    pub upstream: Option<String>,
    /// Commits on this branch the upstream does not have. `None` when there
    /// is no upstream, or its ref is gone, which is not the same as zero.
    pub ahead: Option<u64>,
    /// Commits on the upstream this branch does not have. `None` for the
    /// same reasons as [`ahead`](Self::ahead).
    pub behind: Option<u64>,
    /// One entry per changed path, in git's order. Empty means a clean tree.
    pub entries: Vec<PathStatus>,
}

/// What stops a commit from being an ordinary one right now.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct RepoState {
    /// `MERGE_HEAD` exists: a merge stopped for the user to finish.
    pub merging: bool,
    /// `rebase-merge/`, or `rebase-apply/` without `applying`: a rebase is
    /// under way.
    pub rebasing: bool,
    /// `rebase-apply/applying` exists: `git am` is under way.
    pub applying_mailbox: bool,
    /// `CHERRY_PICK_HEAD` exists: a cherry-pick stopped.
    pub cherry_picking: bool,
    /// `REVERT_HEAD` exists: a revert stopped.
    pub reverting: bool,
    /// `BISECT_LOG` exists: a bisect is under way.
    pub bisecting: bool,
    /// HEAD names a commit, not a branch.
    pub detached: bool,
}

// ── parse helpers ───────────────────────────────────────────────────────────

/// stdout, decoded.
fn text(r: &CommandResult) -> String {
    r.stdout_lossy().into_owned()
}

/// NUL-separated fields, empties dropped: the parser for every `-z` verb.
fn nul_fields(r: &CommandResult) -> Vec<String> {
    text(r)
        .split('\0')
        .filter(|f| !f.is_empty())
        .map(str::to_string)
        .collect()
}

/// `<mode> <sha> <stage>\t<path>`, the `ls-files --stage` and `-u` row, with
/// a stage among `stages`. With `-z` a path may hold a newline or a carriage
/// return.
fn stage_row<'a>(chunk: &'a str, stages: &str) -> Option<(&'a str, &'a str, u8, &'a str)> {
    let (head, path) = chunk.split_once('\t')?;
    let mut parts = head.split(' ');
    let (mode, sha, stage) = (parts.next()?, parts.next()?, parts.next()?);
    let digits = |s: &str, ok: fn(&u8) -> bool| !s.is_empty() && s.bytes().all(|b| ok(&b));
    let stage_ok = stage.len() == 1 && stages.contains(stage);
    (parts.next().is_none()
        && digits(mode, u8::is_ascii_digit)
        && digits(sha, |b| b.is_ascii_digit() || (b'a'..=b'f').contains(b))
        && stage_ok)
        .then(|| (mode, sha, stage.as_bytes()[0] - b'0', path))
}

/// `paths`, each NUL-terminated: the stdin of the `--stdin -z` verbs.
fn nul_input(paths: &[&str]) -> Vec<u8> {
    let mut input = Vec::new();
    for path in paths {
        input.extend_from_slice(path.as_bytes());
        input.push(0);
    }
    input
}

// ── verbs ───────────────────────────────────────────────────────────────────

/// `git status --porcelain --untracked-files=normal` lines; empty on a clean
/// tree, and a failure outside a repository (exit 128).
///
/// Verbatim: the first two columns are the status, so ` M f.ts` (unstaged
/// modification) must not be trimmed down to `M f.ts` (staged one).
///
/// `--untracked-files=normal` overrides a `status.showUntrackedFiles=no` in
/// the user's config, which would hide untracked files from a dirty check
/// while `git worktree remove` still deletes them. An untracked directory is
/// one `?? dir/` line, as git shows it by default; [`status_entries`] lists
/// each file.
fn status_porcelain(paths: &[&str]) -> GitVerb<Vec<String>> {
    let mut argv: Vec<OsString> = ["status", "--porcelain", "--untracked-files=normal"]
        .map(OsString::from)
        .into();
    if !paths.is_empty() {
        argv.push("--".into());
        argv.extend(paths.iter().map(OsString::from));
    }
    GitVerb::new(argv, &[], |r| {
        if !answered(r) {
            return Ok(Vec::new());
        }
        // A CRLF-terminated line keeps no stray \r for callers to strip.
        Ok(split_lines(&text(r))
            .into_iter()
            .map(|l| l.strip_suffix('\r').map(str::to_string).unwrap_or(l))
            .collect())
    })
}

/// Every changed or untracked file as a [`StatusEntry`]
/// (`git status --porcelain -z --untracked-files=all`, plus `--ignored` with
/// `ignored`). Untracked directories are expanded to their files. Paths are
/// verbatim, never quoted, and a rename or copy yields one entry (its source
/// path is dropped). Empty on a clean tree; fails outside a repository.
fn status_entries(ignored: bool) -> GitVerb<Vec<StatusEntry>> {
    let mut argv = vec!["status", "--porcelain", "-z", "--untracked-files=all"];
    if ignored {
        argv.push("--ignored");
    }
    GitVerb::new(argv, &[], |r| {
        let fields = nul_fields(r);
        let mut out = Vec::new();
        let mut i = 0;
        while i < fields.len() {
            let f = &fields[i];
            i += 1;
            let mut chars = f.chars();
            let (Some(x), Some(y), Some(_)) = (chars.next(), chars.next(), chars.next()) else {
                continue;
            };
            let path = chars.as_str();
            if path.is_empty() {
                continue;
            }
            out.push(StatusEntry {
                x,
                y,
                path: path.to_string(),
            });
            // A rename or copy in either column (a worktree rename of an
            // intent-to-add file sets Y) is followed by its source field.
            if matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C') {
                i += 1;
            }
        }
        Ok(out)
    })
}

/// `git status --porcelain=v2 --branch -z --untracked-files=<mode>
/// --renames|--no-renames --ahead-behind [--ignored]
/// [--ignore-submodules=<when>] [-- <paths>]`, parsed into a
/// [`StatusReport`].
fn status_report(opts: &StatusReportOptions) -> GitVerb<StatusReport> {
    let mut argv: Vec<OsString> = vec![
        "status".into(),
        "--porcelain=v2".into(),
        "--branch".into(),
        "-z".into(),
        opts.untracked_files.flag().into(),
        if opts.no_renames {
            "--no-renames"
        } else {
            "--renames"
        }
        .into(),
        "--ahead-behind".into(),
    ];
    if opts.ignored {
        argv.push("--ignored".into());
    }
    if let Some(when) = opts.ignore_submodules {
        argv.push(when.flag().into());
    }
    if !opts.paths.is_empty() {
        argv.push("--".into());
        argv.extend(opts.paths.iter().map(OsString::from));
    }
    GitVerb::new(argv, &[], |r| read_status_v2(&text(r)))
}

/// Parses the output of `status --porcelain=v2 --branch -z`; `None` when it
/// holds a record that cannot be read (a missing field, an unknown change
/// or conflict code, a rename without its source). A record of a kind it
/// does not know is skipped.
///
/// Records are NUL-terminated, so a path holding a space, a newline or a
/// quote reads as written. A rename or copy (`2`) record is the one shape
/// that spans two records: its source path follows in its own field.
pub fn parse_status_v2(stdout: &str) -> Option<StatusReport> {
    read_status_v2(stdout).ok()
}

/// Reads porcelain v2 output. A record it cannot read fails with git's own
/// output as the message, as the twin's `CommandFailed` does.
fn read_status_v2(raw: &str) -> Result<StatusReport, Unreadable> {
    let mut report = StatusReport::default();
    let mut records = raw.split('\0').filter(|r| !r.is_empty());
    while let Some(record) = records.next() {
        let Some((kind, rest)) = record.split_once(' ') else {
            continue;
        };
        match kind {
            "#" => read_header(&mut report, rest),
            // `1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>`: the path is the
            // eighth field after the kind, kept whole.
            "1" => report
                .entries
                .push(tracked(rest, 8).ok_or_else(Unreadable::output)??),
            // `2 <XY> … <X><score> <path>`, then `<origPath>` in the next
            // record.
            "2" => {
                let mut entry = tracked(rest, 9).ok_or_else(Unreadable::output)??;
                // `<X><score>`, the eighth field after the kind: `R` or `C`,
                // then a similarity from 0 to 100, unpadded.
                let score = rest
                    .split(' ')
                    .nth(7)
                    .and_then(|f| f.strip_prefix(['R', 'C']))
                    // Git writes the similarity without leading zeros.
                    .filter(|n| {
                        !n.is_empty()
                            && n.bytes().all(|b| b.is_ascii_digit())
                            && (n.len() == 1 || !n.starts_with('0'))
                    })
                    .and_then(|n| n.parse::<u8>().ok())
                    .filter(|n| *n <= 100);
                entry.score = Some(score.ok_or_else(Unreadable::output)?);
                entry.from = Some(records.next().ok_or_else(Unreadable::output)?.to_string());
                report.entries.push(entry);
            }
            // `u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>`.
            "u" => {
                let (xy, path) = fields(rest, 10).ok_or_else(Unreadable::output)?;
                let mut entry = PathStatus::new(path.to_string());
                entry.unmerged = Some(StatusConflict::from_code(xy)?);
                entry.submodule = rest.split(' ').nth(1).and_then(SubmoduleStatus::from_field);
                report.entries.push(entry);
            }
            "?" => {
                let mut entry = PathStatus::new(rest.to_string());
                entry.untracked = true;
                report.entries.push(entry);
            }
            "!" => {
                let mut entry = PathStatus::new(rest.to_string());
                entry.ignored = true;
                report.entries.push(entry);
            }
            _ => {}
        }
    }
    Ok(report)
}

/// The `XY` field and the last of `count` space-separated fields, kept whole
/// so a path holding spaces survives.
fn fields(rest: &str, count: usize) -> Option<(&str, &str)> {
    let mut parts = rest.splitn(count, ' ');
    let xy = parts.next()?;
    let path = parts.nth(count - 2)?;
    (xy.len() == 2 && !path.is_empty()).then_some((xy, path))
}

/// A `1` or `2` record: both columns of `XY`, and the path.
fn tracked(rest: &str, count: usize) -> Option<Result<PathStatus, Unreadable>> {
    let (xy, path) = fields(rest, count)?;
    let mut codes = xy.chars();
    let (x, y) = (codes.next()?, codes.next()?);
    let mut entry = PathStatus::new(path.to_string());
    entry.submodule = SubmoduleStatus::from_field(rest.split(' ').nth(1)?);
    Some((|| {
        entry.staged = StatusChange::from_code(x)?;
        entry.unstaged = StatusChange::from_code(y)?;
        Ok(entry)
    })())
}

/// One `# branch.<key> <value>` header.
fn read_header(report: &mut StatusReport, rest: &str) {
    let Some((key, value)) = rest.split_once(' ') else {
        return;
    };
    match key {
        // git spells an unborn HEAD as a literal, which is not a sha.
        "branch.oid" => report.head = (value != "(initial)").then(|| value.to_string()),
        // and a detached HEAD as one, which is not a branch name.
        "branch.head" => report.branch = (value != "(detached)").then(|| value.to_string()),
        "branch.upstream" => report.upstream = Some(value.to_string()),
        // `+<ahead> -<behind>`, printed only when the upstream ref exists.
        "branch.ab" => {
            // Both counts or neither, as the twin reads them.
            let count = |n: Option<&str>| {
                n.filter(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
                    .and_then(|n| n.parse().ok())
            };
            if let Some((ahead, behind)) = value.split_once(' ')
                && let (Some(a), Some(b)) = (
                    count(ahead.strip_prefix('+')),
                    count(behind.strip_prefix('-')),
                )
            {
                report.ahead = Some(a);
                report.behind = Some(b);
            }
        }
        _ => {}
    }
}

/// The marker files of a stopped operation, in the order
/// [`Git::repo_state`] reads them.
const MARKERS: [&str; 7] = [
    "MERGE_HEAD",
    "rebase-merge",
    "rebase-apply",
    "rebase-apply/applying",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "BISECT_LOG",
];

/// True iff anything is staged (`diff --no-relative --cached --quiet` exits
/// 1). `--no-relative` keeps a change staged outside the cwd counted, whatever
/// `diff.relative` says.
///
/// `absent: [1]`: exit 1 is the answer "something is staged". Outside a
/// repository `git diff` exits 129, so a non-repository is a failure, not
/// "nothing staged".
///
/// On an unborn HEAD (no commits yet) git compares the index against the
/// empty tree: an empty index is `false`, and any staged file is `true`.
pub(crate) fn has_staged_changes(opts: &HasStagedChangesOptions) -> GitVerb<bool> {
    let mut argv: Vec<OsString> = ["diff", "--no-relative", "--cached", "--quiet"]
        .map(OsString::from)
        .into();
    if opts.all_submodules {
        argv.push("--ignore-submodules=none".into());
    }
    if opts.intent_to_add {
        argv.push("--ita-visible-in-index".into());
    }
    GitVerb::new(argv, &[1], |r| Ok(r.exit_code() == Some(1)))
}

/// Options for [`has_staged_changes`](Git::has_staged_changes).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HasStagedChangesOptions {
    all_submodules: bool,
    intent_to_add: bool,
}

impl HasStagedChangesOptions {
    /// `diff --no-relative --cached --quiet` alone.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--ignore-submodules=none`: a staged submodule commit counts even
    /// when `submodule.<name>.ignore` or `diff.ignoreSubmodules` says `all`.
    #[must_use]
    pub fn all_submodules(mut self, on: bool) -> Self {
        self.all_submodules = on;
        self
    }

    /// `--ita-visible-in-index`: an intent-to-add entry (`add -N`) counts,
    /// which `diff --cached` otherwise leaves out.
    #[must_use]
    pub fn intent_to_add(mut self, on: bool) -> Self {
        self.intent_to_add = on;
        self
    }
}

/// The subset of `paths` that ignore rules ignore (`check-ignore --stdin -z`,
/// the paths NUL-delimited on stdin).
///
/// `absent: [1]`: "none of these paths are ignored". Outside a repository
/// git exits 128 and this fails, so "could not ask" never reads as "nothing
/// is ignored".
fn check_ignore(paths: &[&str]) -> GitVerb<BTreeSet<String>> {
    GitVerb::new(["check-ignore", "--stdin", "-z"], &[1], |r| {
        Ok(nul_fields(r).into_iter().collect())
    })
    .input(nul_input(paths))
}

/// The rule that decides each of `paths`, from
/// `git check-ignore -v --stdin -z`. Paths no rule mentions are omitted, and
/// exit 1 (nothing matched) is an empty list.
fn check_ignore_verbose(paths: &[&str]) -> GitVerb<Vec<IgnoreMatch>> {
    GitVerb::new(["check-ignore", "-v", "--stdin", "-z"], &[1], |r| {
        // -z output is four NUL-terminated fields per match: source, line,
        // pattern, path.
        let out = text(r);
        let f: Vec<&str> = out.split('\0').collect();
        let mut rows = Vec::new();
        let mut i = 0;
        while i + 3 < f.len() {
            rows.push(IgnoreMatch {
                source: f[i].to_string(),
                line: digits(f[i + 1]).ok_or_else(Unreadable::output)?,
                pattern: f[i + 2].to_string(),
                path: f[i + 3].to_string(),
            });
            i += 4;
        }
        Ok(rows)
    })
    .input(nul_input(paths))
}

/// `field` as a number when it is ASCII digits only, as the twin reads a
/// line number (`parse` alone would take `+3`).
fn digits(field: &str) -> Option<u32> {
    (!field.is_empty() && field.bytes().all(|b| b.is_ascii_digit()))
        .then(|| field.parse().ok())
        .flatten()
}

/// Each of `attrs` for each of `paths`, from `git check-attr --stdin -z`.
/// Paths go on stdin, so a name that holds a newline or starts with `-` is
/// read as written, and every path gets a row per attribute, `unspecified`
/// where nothing sets it. An attribute name that starts with `-` is refused.
fn check_attr(attrs: &[&str], paths: &[&str]) -> Result<GitVerb<Vec<AttrValue>>, GitFailure> {
    // With `--stdin` there is no `--` to fence a name off, so `--all` or
    // `--source=<rev>` given as an attribute would be read as an option.
    let mut argv: Vec<OsString> = ["check-attr", "--stdin", "-z"].map(OsString::from).into();
    for attr in attrs {
        argv.push(positional("check_attr", "attr", attr)?);
    }
    Ok(GitVerb::new(argv, &[], |r| {
        // -z output is three NUL-terminated fields per row: path, attribute,
        // value.
        let out = text(r);
        let f: Vec<&str> = out.split('\0').collect();
        let mut rows = Vec::new();
        let mut i = 0;
        while i + 2 < f.len() {
            rows.push(AttrValue {
                path: f[i].to_string(),
                attr: f[i + 1].to_string(),
                value: f[i + 2].to_string(),
            });
            i += 3;
        }
        Ok(rows)
    })
    .input(nul_input(paths)))
}

/// Tracked and/or untracked file paths (`git ls-files -z`).
///
/// `absent: []`: no matching files is exit 0 with empty stdout, so `[]`
/// means "none". Outside a repository git exits 128 and this fails: a check
/// that cannot read the index has not "found zero files to check".
fn ls_files(opts: &LsFilesOptions) -> Result<GitVerb<Vec<String>>, GitFailure> {
    let mut argv: Vec<OsString> = vec!["ls-files".into(), "-z".into()];
    if let Some(tree) = &opts.with_tree {
        let mut flag = OsString::from("--with-tree=");
        flag.push(positional("ls_files", "with_tree", tree)?);
        argv.push(flag);
    }
    for (on, flag) in [
        (opts.cached, "--cached"),
        (opts.others, "--others"),
        (opts.exclude_standard, "--exclude-standard"),
        (opts.directory, "--directory"),
    ] {
        if on {
            argv.push(flag.into());
        }
    }
    if !opts.paths.is_empty() {
        argv.push("--".into());
        argv.extend(opts.paths.iter().map(OsString::from));
    }
    Ok(GitVerb::new(argv, &[], |r| Ok(nul_fields(r))))
}

/// Tracked files with their status tag (`git ls-files -v -z`).
fn ls_files_tagged() -> GitVerb<Vec<TaggedFile>> {
    GitVerb::new(["ls-files", "-v", "-z"], &[], |r| {
        let out = text(r);
        let mut rows = Vec::new();
        for chunk in out.split('\0') {
            let mut chars = chunk.chars();
            let (Some(tag), Some(' ')) = (chars.next(), chars.next()) else {
                continue;
            };
            let path = chars.as_str();
            if path.is_empty() {
                continue;
            }
            rows.push(TaggedFile {
                tag,
                path: path.to_string(),
            });
        }
        Ok(rows)
    })
}

/// The submodules the index records (`git ls-files --stage -z`, the mode
/// `160000` gitlink entries), in index order, one per path.
fn submodules() -> GitVerb<Vec<IndexSubmodule>> {
    GitVerb::new(["ls-files", "--stage", "-z"], &[], |r| {
        let out = text(r);
        let mut rows = Vec::new();
        let mut seen = HashSet::new();
        for chunk in out.split('\0') {
            let Some((mode, sha, _, path)) = stage_row(chunk, "0123") else {
                continue;
            };
            if mode != "160000" || !seen.insert(path) {
                continue;
            }
            rows.push(IndexSubmodule {
                path: path.to_string(),
                commit: sha.to_string(),
            });
        }
        Ok(rows)
    })
}

/// `git ls-files -u -z`, parsed: the stage detail behind a conflict.
///
/// `absent: []`: a tree with nothing unmerged is exit 0 and empty stdout, so
/// `[]` means "no conflicts". Outside a repository git exits 128 and this
/// fails: a resolver that cannot read the index has not "found no
/// conflicts".
fn ls_files_unmerged() -> GitVerb<Vec<UnmergedEntry>> {
    GitVerb::new(["ls-files", "-u", "-z"], &[], |r| {
        let out = text(r);
        Ok(out
            .split('\0')
            .filter_map(|chunk| stage_row(chunk, "123"))
            .map(|(mode, sha, stage, path)| UnmergedEntry {
                mode: mode.to_string(),
                sha: sha.to_string(),
                stage,
                path: path.to_string(),
            })
            .collect())
    })
}

/// Stage paths. `--` precedes them, so a path starting with `-` is a path,
/// not an option; flags go in `opts`.
fn add(paths: &[&str], opts: &AddOptions) -> GitVerb<()> {
    let mut argv: Vec<OsString> = vec!["add".into()];
    for (on, flag) in [
        (opts.all, "--all"),
        (opts.update, "--update"),
        (opts.intent_to_add, "--intent-to-add"),
    ] {
        if on {
            argv.push(flag.into());
        }
    }
    argv.push("--".into());
    argv.extend(paths.iter().map(OsString::from));
    GitVerb::new(argv, &[], nothing)
}

/// `git clean -f`: delete untracked files, and untracked directories with
/// `directories`; `nested` also deletes untracked nested repositories.
/// Ignored files are kept.
fn clean(opts: &CleanOptions) -> GitVerb<()> {
    let flags = format!(
        "{}{}",
        if opts.nested { "-ff" } else { "-f" },
        if opts.directories { "d" } else { "" }
    );
    GitVerb::new([OsString::from("clean"), flags.into()], &[], nothing)
}

/// `git reset --hard <rev> --`. The `--` ends the revision, so a branch
/// named like a directory in the tree is read as the branch (without it git
/// fails: "ambiguous argument").
fn reset_hard(rev: &str) -> Result<GitVerb<()>, GitFailure> {
    Ok(GitVerb::new(
        [
            OsString::from("reset"),
            "--hard".into(),
            positional("reset_hard", "rev", rev)?,
            "--".into(),
        ],
        &[],
        nothing,
    ))
}

/// `git reset --merge <rev> --`, with `--` as in [`reset_hard`].
fn reset_merge(rev: &str) -> Result<GitVerb<()>, GitFailure> {
    Ok(GitVerb::new(
        [
            OsString::from("reset"),
            "--merge".into(),
            positional("reset_merge", "rev", rev)?,
            "--".into(),
        ],
        &[],
        nothing,
    ))
}

/// `git checkout --ours|--theirs -- <paths>`: resolve paths to one side.
///
/// Note one trap in git here: on a path that is not conflicted this exits 0
/// and does nothing. There is no error to catch, so a caller working from an
/// old conflict list silently resolves nothing.
fn checkout_side(side: ConflictSide, paths: &[&str]) -> GitVerb<()> {
    let mut argv: Vec<OsString> = vec!["checkout".into(), side.flag().into(), "--".into()];
    argv.extend(paths.iter().map(OsString::from));
    GitVerb::new(argv, &[], nothing)
}

/// `git checkout [--force] [-b|-B <branch> [--no-track]] <ref> --`.
///
/// `absent: []`: an unknown ref is a failure, and a checkout that did not
/// happen leaves the caller on a branch it does not expect.
///
/// The `--` ends the revision: a branch named like a directory is the
/// branch, and a name that is only a file is refused ("invalid reference")
/// instead of restoring that file over its local changes.
fn checkout(reference: &str, opts: &CheckoutOptions) -> Result<GitVerb<()>, GitFailure> {
    let mut argv: Vec<OsString> = vec!["checkout".into()];
    if opts.force {
        argv.push("--force".into());
    }
    if let Some(branch) = &opts.branch {
        argv.push(if opts.reset_branch { "-B" } else { "-b" }.into());
        argv.push(positional("checkout", "branch", branch)?);
        if opts.no_track {
            argv.push("--no-track".into());
        }
    }
    argv.push(positional("checkout", "ref", reference)?);
    argv.push("--".into());
    Ok(GitVerb::new(argv, &[], nothing))
}

/// Options for [`Git::rm_cached`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RmCachedOptions {
    recursive: bool,
    ignore_unmatch: bool,
    quiet: bool,
}

impl RmCachedOptions {
    /// Files only, a path that matches nothing is an error, a line per path.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `-r`: a folder's files too. git refuses a folder without it.
    #[must_use]
    pub fn recursive(mut self, on: bool) -> Self {
        self.recursive = on;
        self
    }

    /// `--ignore-unmatch`: a path that matches nothing is not an error.
    #[must_use]
    pub fn ignore_unmatch(mut self, on: bool) -> Self {
        self.ignore_unmatch = on;
        self
    }

    /// `-q`: no line per removed path.
    #[must_use]
    pub fn quiet(mut self, on: bool) -> Self {
        self.quiet = on;
        self
    }
}

/// Options for [`Git::restore`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RestoreOptions {
    source: Option<String>,
    staged: bool,
    worktree: bool,
}

impl RestoreOptions {
    /// git's default: the working tree, from the index.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--source=<tree-ish>`: restore from this revision. git's default is
    /// the index, or HEAD with [`staged`](Self::staged). One that starts
    /// with `-` is refused.
    #[must_use]
    pub fn source(mut self, tree_ish: impl Into<String>) -> Self {
        self.source = Some(tree_ish.into());
        self
    }

    /// `--staged`: restore the index.
    #[must_use]
    pub fn staged(mut self, on: bool) -> Self {
        self.staged = on;
        self
    }

    /// `--worktree`: restore the working tree. git's default when
    /// [`staged`](Self::staged) is not set.
    #[must_use]
    pub fn worktree(mut self, on: bool) -> Self {
        self.worktree = on;
        self
    }
}

/// Options for [`Git::checkout_index`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CheckoutIndexOptions {
    all: bool,
    prefix: Option<String>,
    force: bool,
}

impl CheckoutIndexOptions {
    /// The paths given, into the work tree, an existing file kept.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `-a`: every file in the index. Not with paths.
    #[must_use]
    pub fn all(mut self, on: bool) -> Self {
        self.all = on;
        self
    }

    /// `--prefix=<string>`: write each file to `<prefix><path>`. A prefix
    /// ending in `/` is a folder, created as needed; one without is glued to
    /// the name.
    #[must_use]
    pub fn prefix(mut self, prefix: impl Into<String>) -> Self {
        self.prefix = Some(prefix.into());
        self
    }

    /// `-f`: overwrite files that exist. Without it a file that exists and
    /// differs from the index fails the call; one that matches is left as
    /// it is.
    #[must_use]
    pub fn force(mut self, on: bool) -> Self {
        self.force = on;
        self
    }
}

/// `git rm --cached [-r] [--ignore-unmatch] [-q] -- <paths>`.
fn rm_cached(paths: &[&str], opts: &RmCachedOptions) -> Result<GitVerb<()>, GitFailure> {
    if paths.is_empty() {
        return Err(GitFailure::refused(
            "typed-git: rm_cached: paths must not be empty".to_string(),
        ));
    }
    let mut argv: Vec<OsString> = vec!["rm".into(), "--cached".into()];
    for (on, flag) in [
        (opts.recursive, "-r"),
        (opts.ignore_unmatch, "--ignore-unmatch"),
        (opts.quiet, "-q"),
    ] {
        if on {
            argv.push(flag.into());
        }
    }
    argv.push("--".into());
    argv.extend(paths.iter().map(OsString::from));
    Ok(GitVerb::new(argv, &[], nothing))
}

/// `git restore [--source=<rev>] [--staged] [--worktree] -- <paths>`.
fn restore(paths: &[&str], opts: &RestoreOptions) -> Result<GitVerb<()>, GitFailure> {
    if paths.is_empty() {
        return Err(GitFailure::refused(
            "typed-git: restore: paths must not be empty".to_string(),
        ));
    }
    let mut argv: Vec<OsString> = vec!["restore".into()];
    if let Some(source) = &opts.source {
        let mut flag = OsString::from("--source=");
        flag.push(positional("restore", "source", source)?);
        argv.push(flag);
    }
    if opts.staged {
        argv.push("--staged".into());
    }
    if opts.worktree {
        argv.push("--worktree".into());
    }
    argv.push("--".into());
    argv.extend(paths.iter().map(OsString::from));
    Ok(GitVerb::new(argv, &[], nothing))
}

/// `git checkout-index [-f] [--prefix=<p>] (-a | -- <paths>)`.
fn checkout_index(paths: &[&str], opts: &CheckoutIndexOptions) -> Result<GitVerb<()>, GitFailure> {
    if opts.all == !paths.is_empty() {
        return Err(GitFailure::refused(
            "typed-git: checkout_index: give paths or all, not both or neither".to_string(),
        ));
    }
    let mut argv: Vec<OsString> = vec!["checkout-index".into()];
    if opts.force {
        argv.push("-f".into());
    }
    if let Some(prefix) = &opts.prefix {
        argv.push(format!("--prefix={prefix}").into());
    }
    if opts.all {
        argv.push("-a".into());
    } else {
        argv.push("--".into());
        argv.extend(paths.iter().map(OsString::from));
    }
    Ok(GitVerb::new(argv, &[], nothing))
}

impl Git {
    /// `git status --porcelain` lines, verbatim (the two status columns
    /// kept, a trailing `\r` dropped); empty on a clean tree. `paths`, when
    /// not empty, narrows the report to those pathspecs, passed after `--`.
    ///
    /// `--untracked-files=normal` is always passed, so a
    /// `status.showUntrackedFiles=no` in the user's config cannot hide an
    /// untracked file. An untracked directory is one `?? dir/` line;
    /// [`status_entries`](Self::status_entries) lists each file.
    ///
    /// # Errors
    /// Outside a repository (exit 128).
    pub fn status_porcelain(&self, paths: &[&str]) -> Result<Vec<String>, GitFailure> {
        self.exec(status_porcelain(paths))
    }

    /// Every changed or untracked file as a [`StatusEntry`]
    /// (`status --porcelain -z --untracked-files=all`), and with `ignored`
    /// each ignored file too (`--ignored`), as an entry whose `x` and `y` are
    /// both `!`, inside an ignored directory too. Untracked directories are
    /// expanded to their files; a rename or copy is one entry, its source
    /// dropped. Empty on a clean tree.
    ///
    /// # Errors
    /// Outside a repository (exit 128).
    pub fn status_entries(&self, ignored: bool) -> Result<Vec<StatusEntry>, GitFailure> {
        self.exec(status_entries(ignored))
    }

    /// Branch, upstream, ahead/behind and every changed path, with its
    /// staged, unstaged, untracked, unmerged and ignored state together, from
    /// one `status --porcelain=v2 --branch -z --untracked-files=<mode>
    /// --renames --ahead-behind`. Each untracked file is its own entry unless
    /// [`untracked_files`](StatusReportOptions::untracked_files) says
    /// otherwise.
    ///
    /// `--untracked-files`, `--renames` and `--ahead-behind` are always
    /// passed, so `status.showUntrackedFiles`, `status.renames` and
    /// `status.aheadBehind` cannot change the answer. A merge or rebase under
    /// way is not in this output; ask [`repo_state`](Self::repo_state).
    ///
    /// # Errors
    /// Outside a repository (exit 128), or output that is not porcelain v2.
    pub fn status_report(&self, opts: &StatusReportOptions) -> Result<StatusReport, GitFailure> {
        self.exec(status_report(opts))
    }

    /// True iff anything is staged, in the whole repository
    /// (`diff --no-relative --cached --quiet` exits 1). On an unborn HEAD the
    /// index is compared against the empty tree.
    ///
    /// # Errors
    /// Outside a repository (git exits 129 there).
    pub fn has_staged_changes(&self, opts: &HasStagedChangesOptions) -> Result<bool, GitFailure> {
        self.exec(has_staged_changes(opts))
    }

    /// True iff the working tree has any staged, unstaged or untracked
    /// change: [`status_porcelain(paths)`](Self::status_porcelain) is not
    /// empty.
    ///
    /// # Errors
    /// As [`status_porcelain`](Self::status_porcelain).
    pub fn is_dirty(&self, paths: &[&str]) -> Result<bool, GitFailure> {
        Ok(!self.status_porcelain(paths)?.is_empty())
    }

    /// What stops the next commit from being an ordinary one: a merge,
    /// rebase, `git am`, cherry-pick, revert or bisect under way, and a
    /// detached HEAD.
    ///
    /// The marker files are found with one [`git_paths`](Self::git_paths),
    /// so a linked worktree reads its own git directory, and checked for on
    /// this process's file system; detached is
    /// [`symbolic_ref("HEAD")`](Self::symbolic_ref) answering `None`.
    ///
    /// # Errors
    /// Outside a repository (exit 128).
    pub fn repo_state(&self) -> Result<RepoState, GitFailure> {
        let markers = self.git_paths(&MARKERS)?;
        let there = |i: usize| markers.get(i).is_some_and(|p| p.exists());
        Ok(RepoState {
            merging: there(0),
            rebasing: there(1) || (there(2) && !there(3)),
            applying_mailbox: there(3),
            cherry_picking: there(4),
            reverting: there(5),
            bisecting: there(6),
            detached: self.symbolic_ref("HEAD")?.is_none(),
        })
    }

    /// The subset of `paths` that ignore rules ignore
    /// (`check-ignore --stdin -z`, the paths on stdin). An empty `paths`
    /// answers an empty set without running git.
    ///
    /// It has no soft form, as in the twin: a fail-closed caller, such as a
    /// check deciding whether a path may be read or published, must treat an
    /// `Err` as "could not ask" and refuse, never as "nothing is ignored".
    ///
    /// # Errors
    /// Outside a repository (exit 128). Exit 1 is the answer "none".
    pub fn check_ignore(&self, paths: &[&str]) -> Result<BTreeSet<String>, GitFailure> {
        if paths.is_empty() {
            return Ok(BTreeSet::new());
        }
        self.exec(check_ignore(paths))
    }

    /// The ignore rule (file, line, pattern) behind each of `paths` that a
    /// rule mentions (`check-ignore -v --stdin -z`). Paths no rule mentions
    /// are omitted. A negated pattern (`!x`) is reported too: the path is
    /// then not ignored, so check `pattern` before treating a match as
    /// "ignored". An empty `paths` answers `[]` without running git.
    ///
    /// # Errors
    /// Outside a repository (exit 128). Exit 1 is the answer `[]`.
    pub fn check_ignore_verbose(&self, paths: &[&str]) -> Result<Vec<IgnoreMatch>, GitFailure> {
        if paths.is_empty() {
            return Ok(Vec::new());
        }
        self.exec(check_ignore_verbose(paths))
    }

    /// Each of `attrs` for each of `paths`, `.gitattributes` as git reads it
    /// (`check-attr --stdin -z <attrs>`, the paths on stdin): a row per path
    /// and attribute, `unspecified` where nothing sets it. An empty list of
    /// either answers `[]` without running git.
    ///
    /// # Errors
    /// Outside a repository (exit 128), or an attribute name that starts
    /// with `-` (refused before git runs).
    pub fn check_attr(&self, attrs: &[&str], paths: &[&str]) -> Result<Vec<AttrValue>, GitFailure> {
        if attrs.is_empty() || paths.is_empty() {
            return Ok(Vec::new());
        }
        self.exec(check_attr(attrs, paths)?)
    }

    /// Tracked and/or untracked file paths (`ls-files -z`, with the flags
    /// and pathspecs in `opts`). `[]` means none matched.
    ///
    /// Note the difference from [`top_level`](Self::top_level), which such
    /// checks often call first: `top_level` answers `None` outside a
    /// repository, and this fails there. "Not a repository" answers "where
    /// is the root?" but not "which files are here?".
    ///
    /// # Errors
    /// Outside a repository (exit 128).
    pub fn ls_files(&self, opts: &LsFilesOptions) -> Result<Vec<String>, GitFailure> {
        self.exec(ls_files(opts)?)
    }

    /// Tracked files with their `ls-files -v` tag. The tag is the only place
    /// git shows the skip-worktree and assume-unchanged flags; `status`
    /// hides edits to flagged files.
    ///
    /// # Errors
    /// Outside a repository (exit 128).
    pub fn ls_files_tagged(&self) -> Result<Vec<TaggedFile>, GitFailure> {
        self.exec(ls_files_tagged())
    }

    /// The submodules the index records (`ls-files --stage -z`, the mode
    /// `160000` gitlink entries), in index order. From a subdirectory, only
    /// those at or below it, as `ls-files` lists.
    ///
    /// It reads the index, not `.gitmodules`, so it lists what a checkout
    /// holds: a submodule added but not committed is here, one only named in
    /// `.gitmodules` is not. It says nothing of whether a submodule is
    /// checked out: its directory holds a `.git` when it is. Nested
    /// submodules belong to the submodule's own index; ask a client at that
    /// path. A path in conflict appears once, with the commit of its lowest
    /// stage.
    ///
    /// # Errors
    /// Outside a repository (exit 128).
    pub fn submodules(&self) -> Result<Vec<IndexSubmodule>, GitFailure> {
        self.exec(submodules())
    }

    /// `git ls-files -u`, parsed: which stages each conflicted path has.
    /// Which stages are present is what tells the conflict shapes apart: all
    /// of 1/2/3 is both-modified, 1+3 is we-deleted, 1+2 is they-deleted,
    /// and 2+3 with no base is add/add.
    ///
    /// # Errors
    /// Outside a repository (exit 128).
    pub fn ls_files_unmerged(&self) -> Result<Vec<UnmergedEntry>, GitFailure> {
        self.exec(ls_files_unmerged())
    }

    /// Stage `paths` (`add [--all] [--update] [--intent-to-add] -- <paths>`).
    /// The paths follow `--`, so one that starts with `-` is a path.
    ///
    /// # Errors
    /// The classified failure: a pathspec that matches nothing, outside a
    /// repository.
    pub fn add(&self, paths: &[&str], opts: &AddOptions) -> Result<(), GitFailure> {
        self.exec(add(paths, opts))
    }

    /// Stop tracking `paths` and keep the files
    /// (`rm --cached [-r] [--ignore-unmatch] [-q] -- <paths>`).
    ///
    /// # Errors
    /// Refused for an empty `paths`; a path that matches nothing, unless
    /// [`ignore_unmatch`](RmCachedOptions::ignore_unmatch); a folder without
    /// [`recursive`](RmCachedOptions::recursive).
    pub fn rm_cached(&self, paths: &[&str], opts: &RmCachedOptions) -> Result<(), GitFailure> {
        self.exec(rm_cached(paths, opts)?)
    }

    /// Put `paths` back as the index, or [`source`](RestoreOptions::source),
    /// has them (`restore [--source=<rev>] [--staged] [--worktree] --
    /// <paths>`).
    ///
    /// # Errors
    /// Refused for an empty `paths` (git refuses a restore with no path) or a
    /// refused source; a path in neither the source nor the index.
    pub fn restore(&self, paths: &[&str], opts: &RestoreOptions) -> Result<(), GitFailure> {
        self.exec(restore(paths, opts)?)
    }

    /// Write files from the index to the work tree, or under
    /// [`prefix`](CheckoutIndexOptions::prefix)
    /// (`checkout-index [-f] [--prefix=<p>] (-a | -- <paths>)`).
    ///
    /// # Errors
    /// Refused unless exactly one of `paths` and
    /// [`all`](CheckoutIndexOptions::all) is given; a path not in the index,
    /// or a file that exists and differs from the index without
    /// [`force`](CheckoutIndexOptions::force).
    pub fn checkout_index(
        &self,
        paths: &[&str],
        opts: &CheckoutIndexOptions,
    ) -> Result<(), GitFailure> {
        self.exec(checkout_index(paths, opts)?)
    }

    /// `git clean -f`, `-fd` with `directories`, and a second `-f` with
    /// `nested`. Ignored files are kept.
    ///
    /// # Errors
    /// The classified failure.
    pub fn clean(&self, opts: &CleanOptions) -> Result<(), GitFailure> {
        self.exec(clean(opts))
    }

    /// `git reset --hard <rev> --`.
    ///
    /// # Errors
    /// A rev that does not resolve, or a refused rev.
    pub fn reset_hard(&self, rev: &str) -> Result<(), GitFailure> {
        self.exec(reset_hard(rev)?)
    }

    /// `git reset --merge <rev> --`: what `merge --abort` does. The index and
    /// the files that differ between it and `rev` go back to `rev`, unmerged
    /// entries included, and a file with unstaged changes the reset need not
    /// touch keeps them.
    ///
    /// # Errors
    /// A rev that does not resolve, or a refused rev; a file the reset must
    /// touch that has unstaged changes (git exits 128 and changes nothing).
    pub fn reset_merge(&self, rev: &str) -> Result<(), GitFailure> {
        self.exec(reset_merge(rev)?)
    }

    /// Resolve conflicted `paths` to one side wholesale
    /// (`checkout --ours|--theirs -- <paths>`). An empty list returns without
    /// running git.
    ///
    /// On a path that is not conflicted git exits 0 and does nothing, so take
    /// the list from [`ls_files_unmerged`](Self::ls_files_unmerged) just
    /// before this call, not from an earlier one.
    ///
    /// # Errors
    /// The classified failure.
    pub fn checkout_side(&self, side: ConflictSide, paths: &[&str]) -> Result<(), GitFailure> {
        if paths.is_empty() {
            return Ok(());
        }
        self.exec(checkout_side(side, paths))
    }

    /// `git checkout [--force] [-b|-B <branch> [--no-track]] <ref> --`.
    /// `--no-track` is passed only with a branch.
    ///
    /// # Errors
    /// An unknown ref, a checkout local changes would overwrite, or a refused
    /// ref or branch (one that starts with `-`, such as `--orphan=x`).
    pub fn checkout(&self, reference: &str, opts: &CheckoutOptions) -> Result<(), GitFailure> {
        self.exec(checkout(reference, opts)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{CallOptions, GitFailureKind};
    use command_seam::EnvMode;
    use command_seam::testing::{FakeRunner, key_of};
    use std::ffi::OsStr;
    use std::sync::Arc;

    fn git(answers: &[(&str, CommandResult)]) -> (Git, Arc<FakeRunner>) {
        let mut runner = FakeRunner::new();
        for (key, result) in answers {
            runner = runner.answer(key, result.clone());
        }
        let runner = Arc::new(runner);
        (Git::new("/r").with_runner(runner.clone()), runner)
    }

    fn ok(stdout: &str) -> CommandResult {
        CommandResult::exited(0).stdout(stdout)
    }

    const NOT_A_REPO: &str =
        "fatal: not a git repository (or any of the parent directories): .git\n";

    fn keys(r: &FakeRunner) -> Vec<String> {
        r.calls().iter().map(|c| key_of(&c.args)).collect()
    }

    fn input(r: &FakeRunner, i: usize) -> Vec<u8> {
        r.calls()[i].opts.input.clone().unwrap_or_default()
    }

    // ── status ──────────────────────────────────────────────────────────────

    #[test]
    fn status_porcelain_keeps_the_columns_and_gains_pathspecs() {
        let bare = "status --porcelain --untracked-files=normal";
        let (g, r) = git(&[
            (bare, ok(" M changed.ts\nM  staged.ts\n?? new.ts\n")),
            (&format!("{bare} -- docs 'a b.md'"), ok("")),
        ]);
        assert_eq!(
            g.status_porcelain(&[]).unwrap(),
            [" M changed.ts", "M  staged.ts", "?? new.ts"]
        );
        assert!(g.status_porcelain(&["docs", "a b.md"]).unwrap().is_empty());
        assert!(!g.is_dirty(&["docs", "a b.md"]).unwrap());
        assert!(g.is_dirty(&[]).unwrap());
        assert_eq!(
            keys(&r),
            [
                bare,
                &format!("{bare} -- docs 'a b.md'"),
                &format!("{bare} -- docs 'a b.md'"),
                bare,
            ]
        );
    }

    #[test]
    fn status_porcelain_strips_a_trailing_cr_and_fails_outside_a_repository() {
        let bare = "status --porcelain --untracked-files=normal";
        let (g, _) = git(&[(bare, ok(" M a.ts\r\n?? b.ts\r\n"))]);
        assert_eq!(g.status_porcelain(&[]).unwrap(), [" M a.ts", "?? b.ts"]);
        let (g, _) = git(&[(bare, CommandResult::exited(128).stderr(NOT_A_REPO))]);
        assert_eq!(
            g.is_dirty(&[]).unwrap_err().kind(),
            GitFailureKind::NotARepo
        );
    }

    #[test]
    fn status_porcelain_keeps_the_callers_locale() {
        let (g, r) = git(&[("status --porcelain --untracked-files=normal", ok(""))]);
        g.with_env("LC_ALL", "de_DE.UTF-8")
            .status_porcelain(&[])
            .unwrap();
        let EnvMode::Extend(env) = &r.calls()[0].opts.env else {
            panic!("expected Extend")
        };
        assert_eq!(env[OsStr::new("LC_ALL")], Some("de_DE.UTF-8".into()));
    }

    #[test]
    fn status_entries_reads_nul_records_and_drops_a_rename_source() {
        let all = "status --porcelain -z --untracked-files=all";
        let (g, r) = git(&[(
            all,
            ok(" M a.ts\0?? dir/new file.ts\0R  new.ts\0old.ts\0A  b.ts\0"),
        )]);
        let e = |x, y, path: &str| StatusEntry {
            x,
            y,
            path: path.into(),
        };
        assert_eq!(
            g.status_entries(false).unwrap(),
            [
                e(' ', 'M', "a.ts"),
                e('?', '?', "dir/new file.ts"),
                e('R', ' ', "new.ts"),
                e('A', ' ', "b.ts"),
            ]
        );
        assert_eq!(keys(&r), [all]);
        // `mv a b && git add -N b` reports ` R b\0a\0`: Y is R.
        let (g, _) = git(&[(all, ok(" R newname.txt\0oldname.txt\0 M a.ts\0"))]);
        assert_eq!(
            g.status_entries(false).unwrap(),
            [e(' ', 'R', "newname.txt"), e(' ', 'M', "a.ts")]
        );
        // Ignored records, with `--ignored`.
        let (g, r) = git(&[(
            &format!("{all} --ignored"),
            ok(" M a.ts\0?? new.ts\0!! build/out.o\0!! debug.log\0"),
        )]);
        assert_eq!(
            g.status_entries(true).unwrap(),
            [
                e(' ', 'M', "a.ts"),
                e('?', '?', "new.ts"),
                e('!', '!', "build/out.o"),
                e('!', '!', "debug.log"),
            ]
        );
        assert_eq!(keys(&r), [format!("{all} --ignored")]);
    }

    #[test]
    fn status_entries_is_empty_on_a_clean_tree_and_fails_outside_a_repository() {
        let all = "status --porcelain -z --untracked-files=all";
        let (g, _) = git(&[(all, ok(""))]);
        assert!(g.status_entries(false).unwrap().is_empty());
        let (g, _) = git(&[(all, CommandResult::exited(128).stderr(NOT_A_REPO))]);
        assert_eq!(
            g.status_entries(false).unwrap_err().kind(),
            GitFailureKind::NotARepo
        );
    }

    /// Joins records the way `-z` does: each NUL-terminated.
    fn v2(records: &[&str]) -> String {
        records.iter().map(|r| format!("{r}\0")).collect()
    }

    #[test]
    fn status_report_reads_the_branch_headers() {
        let sha = "1".repeat(40);
        let report = parse_status_v2(&v2(&[
            &format!("# branch.oid {sha}"),
            "# branch.head main",
            "# branch.upstream origin/main",
            "# branch.ab +2 -3",
        ]))
        .unwrap();
        assert_eq!(report.head, Some(sha));
        assert_eq!(report.branch.as_deref(), Some("main"));
        assert_eq!(report.upstream.as_deref(), Some("origin/main"));
        assert_eq!((report.ahead, report.behind), (Some(2), Some(3)));
        assert!(report.entries.is_empty());
    }

    #[test]
    fn status_report_reads_an_unborn_and_a_detached_head() {
        let report =
            parse_status_v2(&v2(&["# branch.oid (initial)", "# branch.head trunk"])).unwrap();
        assert_eq!(report.head, None);
        assert_eq!(report.branch.as_deref(), Some("trunk"));
        // No upstream: unknown, not zero.
        assert_eq!((report.ahead, report.behind), (None, None));
        let report = parse_status_v2(&v2(&["# branch.head (detached)"])).unwrap();
        assert_eq!(report.branch, None);
    }

    #[test]
    fn status_report_keeps_every_state_of_a_path_together() {
        let report = parse_status_v2(&v2(&[
            "1 .M N... 100644 100644 100644 aaa bbb worktree.md",
            "1 M. N... 100644 100644 100644 aaa bbb staged.md",
            "1 MM N... 100644 100644 100644 aaa bbb staged then edited.md",
            "1 .A N... 000000 000000 100644 000 000 intent.md",
            "1 D. N... 100644 000000 000000 aaa 000 gone.md",
            "1 .T N... 100644 100644 120000 aaa aaa link",
            "2 R. N... 100644 100644 100644 aaa aaa R100 after.md",
            "before.md",
            "2 .R N... 000000 000000 100644 000 000 R100 moved.md",
            "intent-source.md",
            "u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict.md",
            "u DU N... 100644 000000 100644 100644 aaa 000 ccc deleted by us.md",
            "? untracked dir/",
            "? untracked.md",
        ]))
        .unwrap();
        let row = |path: &str| {
            report
                .entries
                .iter()
                .find(|e| e.path == path)
                .unwrap_or_else(|| panic!("{path}"))
                .clone()
        };
        use StatusChange::*;
        let states = |p: &str| {
            let e = row(p);
            (e.staged, e.unstaged, e.untracked, e.unmerged)
        };
        assert_eq!(states("worktree.md"), (None, Some(Modified), false, None));
        assert_eq!(states("staged.md"), (Some(Modified), None, false, None));
        assert_eq!(
            states("staged then edited.md"),
            (Some(Modified), Some(Modified), false, None)
        );
        assert_eq!(states("intent.md"), (None, Some(Added), false, None));
        assert_eq!(states("gone.md"), (Some(Deleted), None, false, None));
        assert_eq!(states("link"), (None, Some(TypeChanged), false, None));
        assert_eq!(states("after.md"), (Some(Renamed), None, false, None));
        assert_eq!(row("after.md").from.as_deref(), Some("before.md"));
        assert_eq!(states("moved.md"), (None, Some(Renamed), false, None));
        assert_eq!(row("moved.md").from.as_deref(), Some("intent-source.md"));
        assert_eq!(
            states("conflict.md"),
            (None, None, false, Some(StatusConflict::BothModified))
        );
        assert_eq!(
            states("deleted by us.md"),
            (None, None, false, Some(StatusConflict::DeletedByUs))
        );
        assert_eq!(states("untracked dir/"), (None, None, true, None));
        assert_eq!(states("untracked.md"), (None, None, true, None));
        assert_eq!(report.entries.len(), 12);
        assert_eq!(row("worktree.md").from, None);
    }

    #[test]
    fn status_report_refuses_output_it_cannot_read() {
        for bad in [
            v2(&["1 MM N... 100644"]),
            v2(&["1 Z. N... 100644 100644 100644 aaa bbb x"]),
            v2(&["u XY N... 1 2 3 4 a b c x"]),
            // A rename whose source record never came.
            v2(&["2 R. N... 100644 100644 100644 aaa aaa R100 after.md"]),
        ] {
            assert!(parse_status_v2(&bad).is_none(), "{bad:?}");
        }
    }

    #[test]
    fn status_report_argv_and_the_callers_literal_pathspecs() {
        let base = "status --porcelain=v2 --branch -z";
        let (g, r) = git(&[
            (
                &format!("{base} --untracked-files=all --renames --ahead-behind"),
                ok("# branch.head main\0"),
            ),
            (
                &format!("{base} --untracked-files=all --renames --ahead-behind -- :a.md 'b c.md'"),
                ok("# branch.head main\0? :a.md\0"),
            ),
            (
                &format!(
                    "{base} --untracked-files=no --no-renames --ahead-behind --ignored \
                     --ignore-submodules=dirty"
                ),
                ok("# branch.head main\0"),
            ),
            (
                &format!("{base} --untracked-files=normal --renames --ahead-behind"),
                ok("# branch.head main\0"),
            ),
        ]);
        let report = g.status_report(&StatusReportOptions::new()).unwrap();
        assert_eq!(report.branch.as_deref(), Some("main"));
        let literal = CallOptions::new().env("GIT_LITERAL_PATHSPECS", "1");
        let report = g
            .with_call(&literal)
            .status_report(&StatusReportOptions::new().paths([":a.md", "b c.md"]))
            .unwrap();
        assert_eq!(report.entries[0].path, ":a.md");
        let EnvMode::Extend(env) = &r.calls()[1].opts.env else {
            panic!("expected Extend")
        };
        assert_eq!(env[OsStr::new("GIT_LITERAL_PATHSPECS")], Some("1".into()));
        g.status_report(
            &StatusReportOptions::new()
                .untracked_files(UntrackedFiles::No)
                .no_renames(true)
                .ignored(true)
                .ignore_submodules(crate::DiffIgnoreSubmodules::Dirty),
        )
        .unwrap();
        g.status_report(&StatusReportOptions::new().untracked_files(UntrackedFiles::Normal))
            .unwrap();
        assert_eq!(r.calls().len(), 4);
    }

    #[test]
    fn repo_state_reads_the_markers_and_a_detached_head() {
        let dir = tempfile::tempdir().unwrap();
        let p = |name: &str| dir.path().join(name);
        std::fs::write(p("MERGE_HEAD"), "").unwrap();
        std::fs::create_dir(p("rebase-apply")).unwrap();
        std::fs::write(p("REVERT_HEAD"), "").unwrap();
        let listing: String = MARKERS
            .iter()
            .map(|m| format!("{}\n", p(m).display()))
            .collect();
        let paths = "rev-parse --path-format=absolute --git-path MERGE_HEAD --git-path \
                     rebase-merge --git-path rebase-apply --git-path rebase-apply/applying \
                     --git-path CHERRY_PICK_HEAD --git-path REVERT_HEAD --git-path BISECT_LOG";
        let (g, _) = git(&[
            (paths, ok(&listing)),
            ("symbolic-ref HEAD", CommandResult::exited(128)),
        ]);
        let state = g.repo_state().unwrap();
        assert!(state.merging && state.rebasing && state.reverting && state.detached);
        assert!(!state.cherry_picking && !state.applying_mailbox && !state.bisecting);
        // `rebase-apply/applying` is `git am`, not a rebase.
        std::fs::write(p("rebase-apply/applying"), "").unwrap();
        std::fs::write(p("BISECT_LOG"), "").unwrap();
        let (g, _) = git(&[
            (paths, ok(&listing)),
            ("symbolic-ref HEAD", ok("refs/heads/main\n")),
        ]);
        let state = g.repo_state().unwrap();
        assert!(!state.detached && !state.rebasing);
        assert!(state.applying_mailbox && state.bisecting);
        let (g, _) = git(&[(paths, ok("/x\n"))]);
        assert_eq!(g.repo_state().unwrap_err().kind(), GitFailureKind::Exit);
        let (g, _) = git(&[(paths, CommandResult::exited(128).stderr(NOT_A_REPO))]);
        assert_eq!(g.repo_state().unwrap_err().kind(), GitFailureKind::NotARepo);
    }

    #[test]
    fn has_staged_changes_can_count_every_submodule_and_intent_to_add_entries() {
        let key =
            "diff --no-relative --cached --quiet --ignore-submodules=none --ita-visible-in-index";
        let (g, _) = git(&[(key, CommandResult::exited(1))]);
        let all = HasStagedChangesOptions::new()
            .all_submodules(true)
            .intent_to_add(true);
        assert!(g.has_staged_changes(&all).unwrap());
    }

    #[test]
    fn has_staged_changes_reads_exit_1_as_true_and_129_as_a_failure() {
        let key = "diff --no-relative --cached --quiet";
        let (g, _) = git(&[(key, CommandResult::exited(1))]);
        assert!(
            g.has_staged_changes(&HasStagedChangesOptions::new())
                .unwrap()
        );
        let (g, _) = git(&[(key, CommandResult::exited(0))]);
        assert!(
            !g.has_staged_changes(&HasStagedChangesOptions::new())
                .unwrap()
        );
        let (g, _) = git(&[(key, CommandResult::exited(129))]);
        assert!(
            g.has_staged_changes(&HasStagedChangesOptions::new())
                .is_err()
        );
    }

    // ── ignore and attributes ───────────────────────────────────────────────

    #[test]
    fn check_ignore_sends_nul_stdin_and_reads_nul_output() {
        let (g, r) = git(&[("check-ignore --stdin -z", ok("a/b.md\0c d.md\0"))]);
        let ignored = g.check_ignore(&["a/b.md", "c d.md", "kept.md"]).unwrap();
        assert_eq!(keys(&r), ["check-ignore --stdin -z"]);
        assert_eq!(input(&r, 0), b"a/b.md\0c d.md\0kept.md\0");
        assert_eq!(
            ignored.into_iter().collect::<Vec<_>>(),
            ["a/b.md", "c d.md"]
        );
        // Exit 1: none ignored. An empty list runs nothing.
        let (g, r) = git(&[("check-ignore --stdin -z", CommandResult::exited(1))]);
        assert!(g.check_ignore(&["a"]).unwrap().is_empty());
        assert!(g.check_ignore(&[]).unwrap().is_empty());
        assert_eq!(r.calls().len(), 1);
        let (g, _) = git(&[(
            "check-ignore --stdin -z",
            CommandResult::exited(128).stderr(NOT_A_REPO),
        )]);
        assert_eq!(
            g.check_ignore(&["a"]).unwrap_err().kind(),
            GitFailureKind::NotARepo
        );
    }

    #[test]
    fn check_ignore_verbose_reads_four_fields_per_match() {
        let key = "check-ignore -v --stdin -z";
        let (g, r) = git(&[(key, ok(".gitignore\x003\x00build/log/\x00build/log/x\x00"))]);
        let got = g.check_ignore_verbose(&["build/log/x", "kept.md"]).unwrap();
        assert_eq!(input(&r, 0), b"build/log/x\0kept.md\0");
        assert_eq!(
            got,
            [IgnoreMatch {
                source: ".gitignore".into(),
                line: 3,
                pattern: "build/log/".into(),
                path: "build/log/x".into(),
            }]
        );
        let (g, r) = git(&[(key, CommandResult::exited(1))]);
        assert!(g.check_ignore_verbose(&["a"]).unwrap().is_empty());
        assert!(g.check_ignore_verbose(&[]).unwrap().is_empty());
        assert_eq!(r.calls().len(), 1);
        let (g, _) = git(&[(key, ok("x\0NaN\0p\0q\0"))]);
        assert_eq!(
            g.check_ignore_verbose(&["q"]).unwrap_err().kind(),
            GitFailureKind::Exit
        );
    }

    #[test]
    fn check_attr_reads_three_fields_per_row_and_refuses_an_option_like_name() {
        let key = "check-attr --stdin -z conflict-marker-size";
        let (g, r) = git(&[(
            key,
            ok(
                "odd\nname.txt\0conflict-marker-size\x009\0b.txt\0conflict-marker-size\0unspecified\0",
            ),
        )]);
        let got = g
            .check_attr(&["conflict-marker-size"], &["odd\nname.txt", "b.txt"])
            .unwrap();
        assert_eq!(input(&r, 0), b"odd\nname.txt\0b.txt\0");
        let row = |path: &str, value: &str| AttrValue {
            path: path.into(),
            attr: "conflict-marker-size".into(),
            value: value.into(),
        };
        assert_eq!(
            got,
            [row("odd\nname.txt", "9"), row("b.txt", "unspecified")]
        );
        assert!(g.check_attr(&["x"], &[]).unwrap().is_empty());
        assert!(g.check_attr(&[], &["a"]).unwrap().is_empty());
        assert_eq!(r.calls().len(), 1);
        assert_eq!(
            g.check_attr(&["--all"], &["a.md"]).unwrap_err().kind(),
            GitFailureKind::Refused
        );
    }

    // ── the index ───────────────────────────────────────────────────────────

    #[test]
    fn ls_files_always_passes_z_and_pathspecs_go_after_the_dashes() {
        let (g, r) = git(&[
            ("ls-files -z", ok("a.ts\0b/c d.ts\0")),
            (
                "ls-files -z --cached --others --exclude-standard -- docs x",
                ok(""),
            ),
            ("ls-files -z --others --directory", ok("")),
        ]);
        assert_eq!(
            g.ls_files(&LsFilesOptions::new()).unwrap(),
            ["a.ts", "b/c d.ts"]
        );
        let all = LsFilesOptions::new()
            .cached(true)
            .others(true)
            .exclude_standard(true)
            .paths(["docs", "x"]);
        assert!(g.ls_files(&all).unwrap().is_empty());
        g.ls_files(&LsFilesOptions::new().others(true).directory(true))
            .unwrap();
        assert_eq!(r.calls().len(), 3);
        let (g, _) = git(&[("ls-files -z", CommandResult::exited(128).stderr(NOT_A_REPO))]);
        assert!(g.ls_files(&LsFilesOptions::new()).is_err());
    }

    #[test]
    fn ls_files_tagged_splits_the_tag_from_the_path() {
        let (g, r) = git(&[("ls-files -v -z", ok("H a.ts\0S b/c d.ts\0h e.ts\0x\0Hy\0"))]);
        let t = |tag, path: &str| TaggedFile {
            tag,
            path: path.into(),
        };
        assert_eq!(
            g.ls_files_tagged().unwrap(),
            [t('H', "a.ts"), t('S', "b/c d.ts"), t('h', "e.ts")]
        );
        assert_eq!(keys(&r), ["ls-files -v -z"]);
    }

    #[test]
    fn submodules_keeps_the_gitlink_rows_one_per_path() {
        let (sha, other, blob) = ("a".repeat(40), "b".repeat(40), "c".repeat(40));
        let out = [
            format!("100644 {blob} 0\tREADME.md"),
            format!("160000 {sha} 0\tvendor/lib"),
            format!("160000 {sha} 1\tvendor/two words"),
            format!("160000 {other} 2\tvendor/two words"),
            format!("160000 {sha} 0\tline\nbreak"),
            format!("160000 {} 0\tupper", "A".repeat(40)),
            String::new(),
        ]
        .join("\0");
        let (g, r) = git(&[("ls-files --stage -z", ok(&out))]);
        let s = |path: &str, commit: &str| IndexSubmodule {
            path: path.into(),
            commit: commit.into(),
        };
        assert_eq!(
            g.submodules().unwrap(),
            [
                s("vendor/lib", &sha),
                s("vendor/two words", &sha),
                s("line\nbreak", &sha)
            ]
        );
        assert_eq!(keys(&r), ["ls-files --stage -z"]);
    }

    #[test]
    fn ls_files_unmerged_keeps_a_path_with_a_newline_or_a_carriage_return() {
        let sha = "a".repeat(40);
        let out = [
            format!("100644 {sha} 2\ta\nb.txt"),
            format!("100644 {sha} 3\tc\rd.txt"),
            format!("100644 {sha} 0\tstage-zero.txt"),
            String::new(),
        ]
        .join("\0");
        let (g, r) = git(&[("ls-files -u -z", ok(&out))]);
        let rows = g.ls_files_unmerged().unwrap();
        assert_eq!(keys(&r), ["ls-files -u -z"]);
        assert_eq!(
            rows.iter().map(|e| e.path.as_str()).collect::<Vec<_>>(),
            ["a\nb.txt", "c\rd.txt"]
        );
        assert_eq!(rows[0].stage, 2);
        assert_eq!(rows[1].stage, 3);
        assert_eq!(rows[0].mode, "100644");
        assert_eq!(rows[0].sha, sha);
    }

    // ── mutations ───────────────────────────────────────────────────────────

    #[test]
    fn add_separates_paths_with_dashes_and_builds_its_flags() {
        let (g, r) = git(&[
            ("add -- -f a.ts", ok("")),
            ("add --all --update --intent-to-add -- b.ts", ok("")),
            ("add --intent-to-add -- a.ts b.ts", ok("")),
        ]);
        g.add(&["-f", "a.ts"], &AddOptions::new()).unwrap();
        let every = AddOptions::new().all(true).update(true).intent_to_add(true);
        g.add(&["b.ts"], &every).unwrap();
        // `add_intent` as docs/guide/from-typescript.md composes it.
        let literal = CallOptions::new().env("GIT_LITERAL_PATHSPECS", "1");
        g.with_call(&literal)
            .add(&["a.ts", "b.ts"], &AddOptions::new().intent_to_add(true))
            .unwrap();
        assert_eq!(r.calls().len(), 3);
        let EnvMode::Extend(env) = &r.calls()[2].opts.env else {
            panic!("expected Extend")
        };
        assert_eq!(env[OsStr::new("GIT_LITERAL_PATHSPECS")], Some("1".into()));
        assert_eq!(r.calls()[0].opts.env, EnvMode::Inherit);
        let (g, _) = git(&[("add -- x", CommandResult::exited(1))]);
        assert!(g.add(&["x"], &AddOptions::new()).is_err());
    }

    #[test]
    fn clean_is_f_or_fd_and_a_second_f_for_nested_repositories() {
        let (g, r) = git(&[
            ("clean -f", ok("")),
            ("clean -fd", ok("")),
            ("clean -ff", ok("")),
            ("clean -ffd", ok("")),
        ]);
        g.clean(&CleanOptions::new()).unwrap();
        g.clean(&CleanOptions::new().directories(true)).unwrap();
        g.clean(&CleanOptions::new().nested(true)).unwrap();
        g.clean(&CleanOptions::new().nested(true).directories(true))
            .unwrap();
        assert_eq!(
            keys(&r),
            ["clean -f", "clean -fd", "clean -ff", "clean -ffd"]
        );
    }

    #[test]
    fn reset_merge_ends_the_rev_with_dashes_and_refuses_an_option() {
        let (g, r) = git(&[("reset --merge HEAD --", ok(""))]);
        g.reset_merge("HEAD").unwrap();
        assert_eq!(keys(&r), ["reset --merge HEAD --"]);
        assert_eq!(
            g.reset_merge("-x").unwrap_err().kind(),
            GitFailureKind::Refused
        );
        assert_eq!(r.calls().len(), 1);
    }

    #[test]
    fn reset_hard_ends_the_rev_with_dashes_and_refuses_an_option() {
        let (g, r) = git(&[("reset --hard next --", ok(""))]);
        g.reset_hard("next").unwrap();
        assert_eq!(keys(&r), ["reset --hard next --"]);
        assert_eq!(
            g.reset_hard("-x").unwrap_err().kind(),
            GitFailureKind::Refused
        );
        assert_eq!(r.calls().len(), 1);
    }

    #[test]
    fn checkout_side_separates_paths_and_runs_nothing_for_none() {
        let (g, r) = git(&[
            ("checkout --theirs -- a.ts b.ts", ok("")),
            ("checkout --ours -- -dash.ts", ok("")),
        ]);
        g.checkout_side(ConflictSide::Theirs, &["a.ts", "b.ts"])
            .unwrap();
        g.checkout_side(ConflictSide::Ours, &["-dash.ts"]).unwrap();
        g.checkout_side(ConflictSide::Ours, &[]).unwrap();
        assert_eq!(r.calls().len(), 2);
    }

    #[test]
    fn checkout_picks_b_or_capital_b_and_no_track_only_with_a_branch() {
        let (g, r) = git(&[
            ("checkout -b x origin/x --", ok("")),
            ("checkout --force -B x origin/x --", ok("")),
            ("checkout -B x --no-track origin/x --", ok("")),
            ("checkout origin/x --", ok("")),
            ("checkout feature-x --", ok("")),
        ]);
        g.checkout("origin/x", &CheckoutOptions::new().branch("x"))
            .unwrap();
        g.checkout(
            "origin/x",
            &CheckoutOptions::new()
                .branch("x")
                .reset_branch(true)
                .force(true),
        )
        .unwrap();
        g.checkout(
            "origin/x",
            &CheckoutOptions::new()
                .branch("x")
                .reset_branch(true)
                .no_track(true),
        )
        .unwrap();
        g.checkout("origin/x", &CheckoutOptions::new().no_track(true))
            .unwrap();
        g.checkout("feature-x", &CheckoutOptions::new()).unwrap();
        assert_eq!(r.calls().len(), 5);
        for (reference, opts) in [
            ("--orphan=probe", CheckoutOptions::new()),
            ("main", CheckoutOptions::new().branch("-x")),
        ] {
            assert_eq!(
                g.checkout(reference, &opts).unwrap_err().kind(),
                GitFailureKind::Refused
            );
        }
        assert_eq!(r.calls().len(), 5);
    }
}
