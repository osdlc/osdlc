//! Diff, log and history: what changed (`diff`, `diff-tree`), the commits
//! (`log`, `cherry`, `rev-list --count`), how two revisions relate
//! (`merge-base`), a file's content at a revision (`show`), and `grep`.
//!
//! Where git reads a revision and a pathspec from the same arguments (`diff`,
//! `diff-tree`, `log`, `rev-list`, `show`), the verbs end the revisions with
//! `--`, also when no paths follow, so a branch named like a directory is
//! read as the branch: without it git fails with "ambiguous argument: both
//! revision and filename". `merge-base` and `cherry` take revisions only and
//! read `--` as the end of their options, so they get none.
//!
//! Repository-relative paths come back as [`PathBuf`] in git's spelling
//! (forward slashes on every platform). On unix the bytes are kept, so a name
//! that is not UTF-8 survives, and a path from one verb can be passed back as
//! a pathspec to another.

use std::ffi::{OsStr, OsString};
use std::path::PathBuf;

use command_seam::CommandResult;

use crate::Git;
use crate::failure::GitFailure;
use crate::verb::{
    GitVerb, Unreadable, answered, nul_fields, positional, split_lines, trimmed_lines,
    trimmed_or_none,
};

// ── public types ────────────────────────────────────────────────────────────

/// One row of a `--name-status` diff ([`Git::diff_name_status`],
/// [`Git::diff_tree`]).
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct DiffEntry {
    /// The status token, verbatim: `M`, `A`, `D`, and the similarity-scored
    /// `R100` / `C085` a rename or copy carries. [`kind`](Self::kind) gives
    /// the letter as an enum and [`score`](Self::score) the number.
    pub status: String,
    /// The path the status is about, relative to the repository root. For a
    /// rename or copy, the destination: where the file is now.
    pub path: PathBuf,
    /// The source path of a rename or copy; `None` on every other status.
    /// An `R`/`C` record is three fields, so the source is there to report.
    pub from: Option<PathBuf>,
}

impl DiffEntry {
    /// The status letter, as an enum.
    pub fn kind(&self) -> DiffEntryKind {
        match self.status.chars().next() {
            Some('A') => DiffEntryKind::Added,
            Some('M') => DiffEntryKind::Modified,
            Some('D') => DiffEntryKind::Deleted,
            Some('R') => DiffEntryKind::Renamed,
            Some('C') => DiffEntryKind::Copied,
            Some('T') => DiffEntryKind::TypeChanged,
            Some('U') => DiffEntryKind::Unmerged,
            Some(other) => DiffEntryKind::Other(other),
            None => DiffEntryKind::Other('?'),
        }
    }

    /// The similarity percentage git scored a rename or copy with (`R085` is
    /// `85`); `None` for every other status.
    pub fn score(&self) -> Option<u8> {
        matches!(self.kind(), DiffEntryKind::Renamed | DiffEntryKind::Copied)
            .then(|| self.status.get(1..)?.parse().ok())
            .flatten()
    }
}

/// How git classifies one changed path in a `--name-status` diff: the first
/// letter of [`DiffEntry::status`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum DiffEntryKind {
    /// The path is new (`A`).
    Added,
    /// The content or mode changed (`M`).
    Modified,
    /// The path is gone (`D`).
    Deleted,
    /// The path was moved; [`DiffEntry::from`] holds the old path (`R`).
    Renamed,
    /// The path was copied; [`DiffEntry::from`] holds the source (`C`).
    Copied,
    /// The file type changed, such as a file replaced by a symlink (`T`).
    TypeChanged,
    /// The path is unmerged (`U`). A diff of the working tree can list an
    /// unmerged path twice: a content conflict gives this row and then a
    /// [`Modified`](Self::Modified) row for the same path, so a caller that
    /// keys rows by path must keep both.
    Unmerged,
    /// A status letter with no variant here, as git printed it.
    Other(char),
}

/// One row of a `--numstat` diff ([`Git::diff_tree_numstat`]).
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct NumstatEntry {
    /// The path, relative to the repository root.
    pub path: PathBuf,
    /// Added lines, or `None` for a binary file, where git prints `-`.
    pub lines_added: Option<u64>,
    /// Deleted lines, or `None` for a binary file.
    pub lines_deleted: Option<u64>,
}

/// What [`Git::diff_check`] found.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct DiffCheckResult {
    /// The diff has no whitespace errors or conflict markers.
    pub ok: bool,
    /// git's report of the offending lines; empty when `ok`.
    pub output: String,
}

/// Commits each side of a fork point has that the other does not
/// ([`Git::ahead_behind`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub struct AheadBehind {
    /// Commits on `tip` that are not on `base`.
    pub ahead: u64,
    /// Commits on `base` that are not on `tip`.
    pub behind: u64,
}

/// One line of `git cherry`: a commit on the head side, and whether the
/// upstream has its patch.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct CherryEntry {
    /// The full sha of the commit that is on the head side only.
    pub sha: String,
    /// `true` for `-`: a commit on the upstream side has the same patch id.
    /// `false` for `+`.
    pub equivalent: bool,
}

/// Which submodule changes [`Git::diff_name_status`] leaves out
/// (`--ignore-submodules=<when>`), whatever `diff.ignoreSubmodules` and
/// `submodule.<name>.ignore` say.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum DiffIgnoreSubmodules {
    /// `none`: a submodule is listed when it has untracked or modified files
    /// or a different commit.
    None,
    /// `untracked`: untracked content in a submodule does not count.
    Untracked,
    /// `dirty`: only a change of the recorded commit counts.
    Dirty,
    /// `all`: submodules are never listed.
    All,
}

impl DiffIgnoreSubmodules {
    /// The flag: `--ignore-submodules=all`, and so on.
    pub const fn flag(self) -> &'static str {
        match self {
            Self::None => "--ignore-submodules=none",
            Self::Untracked => "--ignore-submodules=untracked",
            Self::Dirty => "--ignore-submodules=dirty",
            Self::All => "--ignore-submodules=all",
        }
    }
}

/// `paths` as owned argv entries.
fn os_strings<I, P>(paths: I) -> Vec<OsString>
where
    I: IntoIterator<Item = P>,
    P: AsRef<OsStr>,
{
    paths
        .into_iter()
        .map(|p| p.as_ref().to_os_string())
        .collect()
}

/// Options for [`Git::diff_name_only`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DiffNameOnlyOptions {
    cached: bool,
    diff_filter: Option<String>,
    no_renames: bool,
    rename_threshold: Option<u8>,
    range_args: Vec<String>,
    paths: Vec<OsString>,
}

impl DiffNameOnlyOptions {
    /// The working tree against the index, every path.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--cached`: diff the index against HEAD rather than the working tree.
    #[must_use]
    pub fn cached(mut self, cached: bool) -> Self {
        self.cached = cached;
        self
    }

    /// `--diff-filter=<filter>`, such as `ACMR`.
    #[must_use]
    pub fn diff_filter(mut self, filter: impl Into<String>) -> Self {
        self.diff_filter = Some(filter.into());
        self
    }

    /// `--no-renames`: a renamed file lists both its old and its new path.
    /// Without it rename detection is pinned on (`--find-renames`), whatever
    /// `diff.renames` says.
    #[must_use]
    pub fn no_renames(mut self, no_renames: bool) -> Self {
        self.no_renames = no_renames;
        self
    }

    /// `--find-renames=<n>%`, as in
    /// [`DiffNameStatusOptions::rename_threshold`].
    #[must_use]
    pub fn rename_threshold(mut self, percent: u8) -> Self {
        self.rename_threshold = Some(percent);
        self
    }

    /// The diff range, as argv tokens rather than one string: the two-dot
    /// form is two tokens (`[base, "HEAD"]`) and the three-dot form one
    /// (`["base...HEAD"]`). A token that starts with `-` is refused.
    #[must_use]
    pub fn range_args<I, S>(mut self, tokens: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.range_args = tokens.into_iter().map(Into::into).collect();
        self
    }

    /// Pathspecs, passed after `--`.
    #[must_use]
    pub fn paths<I, P>(mut self, paths: I) -> Self
    where
        I: IntoIterator<Item = P>,
        P: AsRef<OsStr>,
    {
        self.paths = os_strings(paths);
        self
    }
}

/// Options for [`Git::diff_stat`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DiffStatOptions {
    range_args: Vec<String>,
    paths: Vec<OsString>,
}

impl DiffStatOptions {
    /// The working tree against the index, every path.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// The diff range as argv tokens, as in
    /// [`DiffNameOnlyOptions::range_args`]: `[from, to]` diffs two commits.
    #[must_use]
    pub fn range_args<I, S>(mut self, tokens: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.range_args = tokens.into_iter().map(Into::into).collect();
        self
    }

    /// Pathspecs, passed after `--`.
    #[must_use]
    pub fn paths<I, P>(mut self, paths: I) -> Self
    where
        I: IntoIterator<Item = P>,
        P: AsRef<OsStr>,
    {
        self.paths = os_strings(paths);
        self
    }
}

/// Options for [`Git::diff_check`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DiffCheckOptions {
    paths: Vec<OsString>,
}

impl DiffCheckOptions {
    /// Every path.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Pathspecs, passed after `--`.
    #[must_use]
    pub fn paths<I, P>(mut self, paths: I) -> Self
    where
        I: IntoIterator<Item = P>,
        P: AsRef<OsStr>,
    {
        self.paths = os_strings(paths);
        self
    }
}

/// Options for [`Git::diff_name_status`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DiffNameStatusOptions {
    cached: bool,
    range: Option<String>,
    no_renames: bool,
    rename_threshold: Option<u8>,
    ignore_submodules: Option<DiffIgnoreSubmodules>,
    paths: Vec<OsString>,
}

impl DiffNameStatusOptions {
    /// The working tree against the index, every path, renames detected,
    /// submodules as the user's git configuration sets them.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--cached`: diff the index against HEAD, or against the range when it
    /// is a single revision. git refuses `--cached` with two revisions.
    #[must_use]
    pub fn cached(mut self, cached: bool) -> Self {
        self.cached = cached;
        self
    }

    /// The diff range as one token, such as `origin/main..HEAD`. A range
    /// that starts with `-` is refused.
    #[must_use]
    pub fn range(mut self, range: impl Into<String>) -> Self {
        self.range = Some(range.into());
        self
    }

    /// `--no-renames`: report a rename as a delete plus an add. Without it
    /// rename detection is pinned on (`--find-renames`), whatever
    /// `diff.renames` says; it also overrides `diff.renames=copies`, so a
    /// copy reads as an add.
    #[must_use]
    pub fn no_renames(mut self, no_renames: bool) -> Self {
        self.no_renames = no_renames;
        self
    }

    /// The rename similarity threshold, a percentage from 0 to 100:
    /// `--find-renames=<n>%`. Refused above 100 and together with
    /// [`no_renames`](Self::no_renames).
    #[must_use]
    pub fn rename_threshold(mut self, percent: u8) -> Self {
        self.rename_threshold = Some(percent);
        self
    }

    /// `--ignore-submodules=<when>`, whatever `diff.ignoreSubmodules` and
    /// `submodule.<name>.ignore` say.
    #[must_use]
    pub fn ignore_submodules(mut self, when: DiffIgnoreSubmodules) -> Self {
        self.ignore_submodules = Some(when);
        self
    }

    /// Pathspecs, passed after `--`. git reads them as pathspecs, so `*.md`
    /// is a glob; prefix a path with `:(literal)` to match it as a name.
    #[must_use]
    pub fn paths<I, P>(mut self, paths: I) -> Self
    where
        I: IntoIterator<Item = P>,
        P: AsRef<OsStr>,
    {
        self.paths = os_strings(paths);
        self
    }
}

/// Options for [`Git::diff_no_index`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DiffNoIndexOptions {
    context: Option<u32>,
    binary: bool,
    find_renames: bool,
    stat: bool,
    numstat: bool,
}

impl DiffNoIndexOptions {
    /// A patch with three lines of context.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--unified=<lines>`: lines of context around each change; 3 when
    /// unset. Not with [`stat`](Self::stat) or [`numstat`](Self::numstat),
    /// since git prints a patch for it.
    #[must_use]
    pub fn context(mut self, lines: u32) -> Self {
        self.context = Some(lines);
        self
    }

    /// `--binary`: a binary diff `git apply` can take. Not with `stat` or
    /// `numstat`.
    #[must_use]
    pub fn binary(mut self, binary: bool) -> Self {
        self.binary = binary;
        self
    }

    /// `-M`: detect renames, for two directories.
    #[must_use]
    pub fn find_renames(mut self, find_renames: bool) -> Self {
        self.find_renames = find_renames;
        self
    }

    /// `--stat` in place of the patch: git's per-file summary.
    #[must_use]
    pub fn stat(mut self, stat: bool) -> Self {
        self.stat = stat;
        self
    }

    /// `--numstat` in place of the patch: `<added>\t<deleted>\t<path>` per
    /// file.
    #[must_use]
    pub fn numstat(mut self, numstat: bool) -> Self {
        self.numstat = numstat;
        self
    }
}

/// Options for [`Git::diff_text`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DiffTextOptions {
    staged: bool,
    binary: bool,
    context: Option<u32>,
    find_renames: bool,
    paths: Vec<OsString>,
}

impl DiffTextOptions {
    /// The working tree, three lines of context.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--cached`: diff the index against the rev (or HEAD) rather than the
    /// working tree. git refuses it with a rev of two revisions (`a..b`).
    #[must_use]
    pub fn staged(mut self, staged: bool) -> Self {
        self.staged = staged;
        self
    }

    /// `--binary`: write a binary file's change as a `GIT binary patch` that
    /// `git apply` can replay, instead of one `Binary files … differ` line.
    /// The patch is ASCII (base85), so the text keeps it intact.
    #[must_use]
    pub fn binary(mut self, binary: bool) -> Self {
        self.binary = binary;
        self
    }

    /// `--unified=<lines>`: lines of context around each change. Default 3,
    /// whatever `diff.context` or `GIT_DIFF_OPTS` says; 0 gives the changed
    /// lines alone (`--inter-hunk-context=0` keeps `diff.interHunkContext`
    /// from merging nearby hunks with the lines between them).
    #[must_use]
    pub fn context(mut self, lines: u32) -> Self {
        self.context = Some(lines);
        self
    }

    /// `-M`: detect renames, whatever `diff.renames` says, so a moved file
    /// reads as one `rename from`/`rename to` patch. It also overrides
    /// `diff.renames=copies`: a new file that copies a changed one is a plain
    /// add. Off by default, so `diff.renames` applies. `diff.renameLimit`
    /// still applies: past it git stops looking and only warns on stderr.
    #[must_use]
    pub fn find_renames(mut self, find_renames: bool) -> Self {
        self.find_renames = find_renames;
        self
    }

    /// Pathspecs, passed after `--`. git reads them as pathspecs, so `*.md`
    /// and `pages/[slug].astro` are globs and a name that begins with `:` is
    /// pathspec magic; prefix a path with `:(literal)` to match it as a name.
    #[must_use]
    pub fn paths<I, P>(mut self, paths: I) -> Self
    where
        I: IntoIterator<Item = P>,
        P: AsRef<OsStr>,
    {
        self.paths = os_strings(paths);
        self
    }
}

/// Options for [`Git::diff_tree`] and [`Git::diff_tree_numstat`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DiffTreeOptions {
    root: bool,
    no_renames: bool,
    find_renames: bool,
    paths: Vec<OsString>,
}

impl DiffTreeOptions {
    /// The commit against its parent, every path.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--root`: report a root commit's contents as adds. Without it
    /// `diff-tree` on the first commit exits 0 with nothing, because a root
    /// commit has no parent to diff against, so a caller walking a whole
    /// history loses the first commit.
    #[must_use]
    pub fn root(mut self, root: bool) -> Self {
        self.root = root;
        self
    }

    /// `--no-renames`: report a rename as a delete plus an add.
    #[must_use]
    pub fn no_renames(mut self, no_renames: bool) -> Self {
        self.no_renames = no_renames;
        self
    }

    /// `-M`: detect renames. Plumbing `diff-tree` does not read
    /// `diff.renames`, so without it a move is a delete plus an add. Read by
    /// [`Git::diff_tree`] only; [`Git::diff_tree_numstat`] ignores it.
    #[must_use]
    pub fn find_renames(mut self, find_renames: bool) -> Self {
        self.find_renames = find_renames;
        self
    }

    /// Pathspecs, passed after `--`.
    #[must_use]
    pub fn paths<I, P>(mut self, paths: I) -> Self
    where
        I: IntoIterator<Item = P>,
        P: AsRef<OsStr>,
    {
        self.paths = os_strings(paths);
        self
    }
}

/// One of git's ref-set selectors: every ref of the kind, or those matching
/// a pattern.
#[derive(Debug, Clone, PartialEq, Eq)]
enum RefSet {
    All,
    Matching(String),
}

/// git's ref-set selectors, for [`RevSelection::ref_sets`] and
/// [`RevSelection::not_ref_sets`]. A pattern is
/// matched under `refs/remotes/`, `refs/heads/` or `refs/tags/` and, when it
/// has no `?`, `*` or `[`, read as a prefix (`/*` appended). An empty
/// pattern is refused when the verb runs, since it names no ref set.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RefSets {
    remotes: Option<RefSet>,
    branches: Option<RefSet>,
    tags: Option<RefSet>,
    glob: Vec<String>,
}

impl RefSets {
    /// No ref sets.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--remotes`: every remote-tracking ref.
    #[must_use]
    pub fn all_remotes(mut self) -> Self {
        self.remotes = Some(RefSet::All);
        self
    }

    /// `--remotes=<pattern>`.
    #[must_use]
    pub fn remotes_matching(mut self, pattern: impl Into<String>) -> Self {
        self.remotes = Some(RefSet::Matching(pattern.into()));
        self
    }

    /// `--branches`: every local branch.
    #[must_use]
    pub fn all_branches(mut self) -> Self {
        self.branches = Some(RefSet::All);
        self
    }

    /// `--branches=<pattern>`.
    #[must_use]
    pub fn branches_matching(mut self, pattern: impl Into<String>) -> Self {
        self.branches = Some(RefSet::Matching(pattern.into()));
        self
    }

    /// `--tags`: every tag.
    #[must_use]
    pub fn all_tags(mut self) -> Self {
        self.tags = Some(RefSet::All);
        self
    }

    /// `--tags=<pattern>`.
    #[must_use]
    pub fn tags_matching(mut self, pattern: impl Into<String>) -> Self {
        self.tags = Some(RefSet::Matching(pattern.into()));
        self
    }

    /// `--glob=<pattern>`, added to those already set: refs under `refs/`
    /// matching it.
    #[must_use]
    pub fn glob(mut self, pattern: impl Into<String>) -> Self {
        self.glob.push(pattern.into());
        self
    }
}

/// Which commits a history verb walks: the revision part of [`LogOptions`],
/// and what [`Git::rev_list_count`] counts.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RevSelection {
    rev: Option<String>,
    range: Option<String>,
    ref_sets: RefSets,
    not_refs: Vec<String>,
    not_ref_sets: RefSets,
    paths: Vec<OsString>,
}

impl RevSelection {
    /// No revision: HEAD for `log`; [`Git::rev_list_count`] refuses it.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// A single starting rev.
    #[must_use]
    pub fn rev(mut self, rev: impl Into<String>) -> Self {
        self.rev = Some(rev.into());
        self
    }

    /// A range expression as one token, such as `origin/main..HEAD`.
    #[must_use]
    pub fn range(mut self, range: impl Into<String>) -> Self {
        self.range = Some(range.into());
        self
    }

    /// Ref sets to walk from, after `rev` and `range` and before `--not`:
    /// `RefSets::new().all_branches()` is `--branches`, every local branch.
    /// With only these, `log` starts from them rather than HEAD.
    #[must_use]
    pub fn ref_sets(mut self, sets: RefSets) -> Self {
        self.ref_sets = sets;
        self
    }

    /// Revs to exclude, after `--not` (so after the positive revs). A rev
    /// that starts with `-` is refused.
    #[must_use]
    pub fn not_refs<I, S>(mut self, refs: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.not_refs = refs.into_iter().map(Into::into).collect();
        self
    }

    /// Ref sets to exclude, after the same `--not` as
    /// [`not_refs`](Self::not_refs): `RefSets::new().all_remotes()` is
    /// `--not --remotes`, the commits no remote-tracking ref contains.
    #[must_use]
    pub fn not_ref_sets(mut self, sets: RefSets) -> Self {
        self.not_ref_sets = sets;
        self
    }

    /// Pathspecs, passed after `--`.
    #[must_use]
    pub fn paths<I, P>(mut self, paths: I) -> Self
    where
        I: IntoIterator<Item = P>,
        P: AsRef<OsStr>,
    {
        self.paths = os_strings(paths);
        self
    }
}

/// Options for [`Git::log`], [`Git::log_lines`] and [`Git::log_oneline`]:
/// a [`RevSelection`] (the same builder methods) and the output shape.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LogOptions {
    selection: RevSelection,
    format: Option<String>,
    max_count: Option<usize>,
    no_merges: bool,
    reverse: bool,
    no_renames: bool,
    name_status: bool,
    numstat: bool,
    relative: bool,
    patch: bool,
    context: Option<u32>,
}

impl LogOptions {
    /// HEAD's history, in git's default format.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// A single starting rev.
    #[must_use]
    pub fn rev(mut self, rev: impl Into<String>) -> Self {
        self.selection = self.selection.rev(rev);
        self
    }

    /// A range expression as one token, such as `origin/main..HEAD`.
    #[must_use]
    pub fn range(mut self, range: impl Into<String>) -> Self {
        self.selection = self.selection.range(range);
        self
    }

    /// Ref sets to walk from, after `rev` and `range` and before `--not`:
    /// `RefSets::new().all_branches()` is `--branches`. With only these,
    /// the walk starts from them rather than HEAD.
    #[must_use]
    pub fn ref_sets(mut self, sets: RefSets) -> Self {
        self.selection = self.selection.ref_sets(sets);
        self
    }

    /// The `--format=` value, passed through verbatim. git reads a
    /// placeholder string as `tformat:`, which ends each record with a
    /// newline; pass `format:%H…` for the separator semantics a caller
    /// framing its own records with `%x1e` usually wants.
    #[must_use]
    pub fn format(mut self, format: impl Into<String>) -> Self {
        self.format = Some(format.into());
        self
    }

    /// `--max-count=<n>`. A `usize`, so never the `-1` git reads as no
    /// limit; the twin refuses a value that is not a non-negative integer.
    #[must_use]
    pub fn max_count(mut self, n: usize) -> Self {
        self.max_count = Some(n);
        self
    }

    /// `--no-merges`.
    #[must_use]
    pub fn no_merges(mut self, no_merges: bool) -> Self {
        self.no_merges = no_merges;
        self
    }

    /// `--reverse`: oldest first.
    #[must_use]
    pub fn reverse(mut self, reverse: bool) -> Self {
        self.reverse = reverse;
        self
    }

    /// `--no-renames`: no rename detection in `name_status` / `numstat`
    /// output.
    #[must_use]
    pub fn no_renames(mut self, no_renames: bool) -> Self {
        self.no_renames = no_renames;
        self
    }

    /// `--name-status`: append each commit's changed paths and statuses.
    #[must_use]
    pub fn name_status(mut self, name_status: bool) -> Self {
        self.name_status = name_status;
        self
    }

    /// `--numstat`: append each commit's per-file added/deleted line counts.
    #[must_use]
    pub fn numstat(mut self, numstat: bool) -> Self {
        self.numstat = numstat;
        self
    }

    /// `--relative`: report paths relative to the client's cwd, and leave out
    /// changes outside it. The user's `diff.relative=true` does the same for
    /// `name_status` and `numstat`.
    #[must_use]
    pub fn relative(mut self, relative: bool) -> Self {
        self.relative = relative;
        self
    }

    /// `--patch`: each commit's diff after its header, in the same plain
    /// form as [`Git::diff_text`]: the flags it pins (`--no-color`,
    /// `--no-ext-diff`, `--no-textconv`, `--src-prefix=a/`, `--dst-prefix=b/`,
    /// `--no-relative`, `--submodule=short`, `--inter-hunk-context=0`) and
    /// `GIT_DIFF_OPTS` removed. With [`relative`](Self::relative),
    /// `--no-relative` is left out.
    #[must_use]
    pub fn patch(mut self, patch: bool) -> Self {
        self.patch = patch;
        self
    }

    /// Lines of context around each change with [`patch`](Self::patch); 3
    /// when not set. Refused without `patch`.
    #[must_use]
    pub fn context(mut self, lines: u32) -> Self {
        self.context = Some(lines);
        self
    }

    /// Revs to exclude, after `--not` (so after the positive revs). A rev
    /// that starts with `-` is refused.
    #[must_use]
    pub fn not_refs<I, S>(mut self, refs: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.selection = self.selection.not_refs(refs);
        self
    }

    /// Ref sets to exclude, after the same `--not` as
    /// [`not_refs`](Self::not_refs): `RefSets::new().all_remotes()` is
    /// `--not --remotes`, the commits no remote-tracking ref contains.
    #[must_use]
    pub fn not_ref_sets(mut self, sets: RefSets) -> Self {
        self.selection = self.selection.not_ref_sets(sets);
        self
    }

    /// Pathspecs, passed after `--`.
    #[must_use]
    pub fn paths<I, P>(mut self, paths: I) -> Self
    where
        I: IntoIterator<Item = P>,
        P: AsRef<OsStr>,
    {
        self.selection = self.selection.paths(paths);
        self
    }
}

/// Options for [`Git::reflog`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ReflogOptions {
    max_count: Option<usize>,
}

impl ReflogOptions {
    /// Every entry.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--max-count=<n>`: the newest `n` entries. A `usize`, so never the
    /// `-1` git reads as no limit; the twin refuses a value that is not a
    /// non-negative integer.
    #[must_use]
    pub fn max_count(mut self, n: usize) -> Self {
        self.max_count = Some(n);
        self
    }
}

/// One reflog entry ([`Git::reflog`]).
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct ReflogEntry {
    /// The commit the ref moved to.
    pub sha: String,
    /// The entry's name, `HEAD@{0}`, newest first.
    pub selector: String,
    /// What moved it: `commit: fix typo`, `checkout: moving from main to x`.
    pub message: String,
}

/// Options for [`Git::grep`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GrepOptions {
    extended_regexp: bool,
    line_number: bool,
    no_color: bool,
    rev: Option<String>,
    paths: Vec<OsString>,
}

impl GrepOptions {
    /// Basic regular expressions, every tracked file.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `-E`: extended POSIX regular expressions.
    #[must_use]
    pub fn extended_regexp(mut self, extended: bool) -> Self {
        self.extended_regexp = extended;
        self
    }

    /// `-n`: prefix each hit with its line number.
    #[must_use]
    pub fn line_number(mut self, line_number: bool) -> Self {
        self.line_number = line_number;
        self
    }

    /// `--no-color`: never emit SGR escapes, whatever the config says.
    #[must_use]
    pub fn no_color(mut self, no_color: bool) -> Self {
        self.no_color = no_color;
        self
    }

    /// Search this tree-ish instead of the working tree. A rev that starts
    /// with `-` is refused.
    #[must_use]
    pub fn rev(mut self, rev: impl Into<String>) -> Self {
        self.rev = Some(rev.into());
        self
    }

    /// Pathspecs, passed after `--`.
    #[must_use]
    pub fn paths<I, P>(mut self, paths: I) -> Self
    where
        I: IntoIterator<Item = P>,
        P: AsRef<OsStr>,
    {
        self.paths = os_strings(paths);
        self
    }
}

// ── parse helpers ───────────────────────────────────────────────────────────

/// A repository-relative path git printed, in git's spelling. On unix the
/// bytes are kept as they are; elsewhere invalid UTF-8 is replaced. Not
/// [`native_path`](crate::verb::native_path): a pathspec keeps its `/`.
fn repo_path(bytes: &[u8]) -> PathBuf {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        PathBuf::from(OsStr::from_bytes(bytes))
    }
    #[cfg(not(unix))]
    {
        PathBuf::from(String::from_utf8_lossy(bytes).into_owned())
    }
}

/// Stdout as text, verbatim, invalid UTF-8 replaced.
fn text(r: &CommandResult) -> String {
    r.stdout_lossy().into_owned()
}

/// Non-blank stdout lines, verbatim; empty on a declared absence.
fn lines(r: &CommandResult) -> Vec<String> {
    if !answered(r) {
        return Vec::new();
    }
    split_lines(&r.stdout_lossy())
}

/// `--name-status -z` records into [`DiffEntry`] rows.
///
/// A plain record is two fields (`M`, path) but a rename or copy is three
/// (`R100`, old path, new path), so a parser that pairs fields two at a time
/// loses its place at the first rename. A truncated trailing record has no
/// path to report and is dropped.
fn name_status_entries(r: &CommandResult) -> Vec<DiffEntry> {
    let fields: Vec<&[u8]> = nul_fields(r).collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < fields.len() {
        let status = String::from_utf8_lossy(fields[i]).into_owned();
        let renamed = status.starts_with('R') || status.starts_with('C');
        let Some(path) = fields.get(i + if renamed { 2 } else { 1 }) else {
            break;
        };
        out.push(DiffEntry {
            status,
            path: repo_path(path),
            from: renamed.then(|| repo_path(fields[i + 1])),
        });
        i += if renamed { 3 } else { 2 };
    }
    out
}

/// A count git printed: `-` (a binary file) is `None`.
fn count(field: &[u8]) -> Result<Option<u64>, Unreadable> {
    if field == b"-" {
        return Ok(None);
    }
    // Digits only, as the twin reads them: `parse` alone would take `+5`.
    std::str::from_utf8(field)
        .ok()
        .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|s| s.parse().ok())
        .map(Some)
        .ok_or_else(Unreadable::output)
}

/// `--numstat -z` records into [`NumstatEntry`] rows.
///
/// A record is `<added>\t<deleted>\t<path>`. Only the first two tabs
/// separate: `-z` turns off git's quoting, so the rest is the path, tabs
/// included. A record without two tabs is skipped.
fn numstat_entries(r: &CommandResult) -> Result<Vec<NumstatEntry>, Unreadable> {
    let mut out = Vec::new();
    for record in nul_fields(r) {
        let mut parts = record.splitn(3, |b| *b == b'\t');
        let (Some(added), Some(deleted), Some(path)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        out.push(NumstatEntry {
            path: repo_path(path),
            lines_added: count(added)?,
            lines_deleted: count(deleted)?,
        });
    }
    Ok(out)
}

/// Whether git's stderr holds a line that starts with `error:` or `fatal:`.
fn has_error_line(stderr: &[u8]) -> bool {
    String::from_utf8_lossy(stderr)
        .lines()
        .any(|line| line.starts_with("error:") || line.starts_with("fatal:"))
}

/// `<left>\s+<right>` at the start of `rev-list --left-right --count`
/// output.
fn left_right(out: &str) -> Option<(u64, u64)> {
    let digits = |s: &str| s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len());
    let left_end = digits(out);
    let rest = &out[left_end..];
    let gap = rest.len() - rest.trim_start().len();
    let right = &rest[gap..];
    let right_end = digits(right);
    if left_end == 0 || gap == 0 || right_end == 0 {
        return None;
    }
    Some((
        out[..left_end].parse().ok()?,
        right[..right_end].parse().ok()?,
    ))
}

/// One `git cherry` line: `+ <sha>` or `- <sha>`, a full sha-1 or sha-256.
fn cherry_entry(line: &str) -> Option<CherryEntry> {
    let (sign, sha) = line.split_at_checked(2)?;
    let equivalent = match sign {
        "- " => true,
        "+ " => false,
        _ => return None,
    };
    let full =
        matches!(sha.len(), 40 | 64) && sha.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    full.then(|| CherryEntry {
        sha: sha.to_string(),
        equivalent,
    })
}

// ── argv helpers ────────────────────────────────────────────────────────────

/// Appends the revisions, then `--` when there is a revision or a path, then
/// the paths. `--` follows a revision even with no paths, so git never reads
/// it as a path: a branch named like a directory is the branch.
fn push_revs_and_paths(argv: &mut Vec<OsString>, revs: Vec<OsString>, paths: &[OsString]) {
    let separate = !revs.is_empty() || !paths.is_empty();
    argv.extend(revs);
    if separate {
        argv.push("--".into());
    }
    argv.extend(paths.iter().cloned());
}

/// `<rev>:<path>`, the rev guarded.
fn rev_path(method: &str, rev: &str, rel_path: &OsStr) -> Result<OsString, GitFailure> {
    let mut spec = positional(method, "rev", rev)?;
    spec.push(":");
    spec.push(rel_path);
    Ok(spec)
}

/// The `git diff` flags that pin patch text against the user's settings: no
/// colour codes, no external diff tool, no textconv conversion, the `a/` and
/// `b/` prefixes, paths not cut to the cwd, a submodule change as a
/// `Subproject commit` patch, and no context lines between hunks
/// (`diff.interHunkContext`), so nearby hunks are not merged.
const PLAIN_PATCH: [&str; 8] = [
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--no-relative",
    "--submodule=short",
    "--inter-hunk-context=0",
];

/// The lines of context [`Git::diff_text`] and [`Git::diff_added_file`]
/// print by default.
const DEFAULT_CONTEXT: u32 = 3;

/// `diff`, [`PLAIN_PATCH`] and `--unified=<context>`.
fn plain_patch_argv(context: Option<u32>) -> Vec<OsString> {
    let mut argv = vec![OsString::from("diff")];
    argv.extend(PLAIN_PATCH.iter().map(OsString::from));
    argv.push(format!("--unified={}", context.unwrap_or(DEFAULT_CONTEXT)).into());
    argv
}

/// git reads a `-u<n>` or `--unified=<n>` in `GIT_DIFF_OPTS` over the
/// `--unified` flag, so the patch verbs remove it from git's environment.
const GIT_DIFF_OPTS: &str = "GIT_DIFF_OPTS";

// ── verbs ───────────────────────────────────────────────────────────────────

/// A file's content at a rev (`git show <rev>:<path> --`), `None` if absent.
///
/// The `--` makes `<rev>:<path>` a revision only: without it, a work-tree
/// path spelled the same (a folder `HEAD:docs` holding `a.md`) makes git
/// stop on "both revision and filename", exit 128, which would read as
/// absent. The cost: git then reports a missing path as `bad revision`
/// rather than "path does not exist".
///
/// `absent: [128]` is the closest git allows: it exits 128 both for "no such
/// path in that tree" and for "not a repository", so this verb cannot tell
/// absence from breakage. The content is verbatim, trailing newline
/// included, because a caller round-tripping a file must get its text.
fn show_at_rev(rev: &str, rel_path: &OsStr) -> Result<GitVerb<Option<String>>, GitFailure> {
    Ok(GitVerb::new(
        [
            "show".into(),
            rev_path("show_at_rev", rev, rel_path)?,
            "--".into(),
        ],
        &[128],
        |r| Ok(answered(r).then(|| text(r))),
    ))
}

/// [`show_at_rev`]'s argv with `absent: []`: a path not in that tree fails,
/// as does a rev that does not resolve or a broken repository.
fn show_at_rev_checked(rev: &str, rel_path: &OsStr) -> Result<GitVerb<String>, GitFailure> {
    Ok(GitVerb::new(
        [
            "show".into(),
            rev_path("show_at_rev_checked", rev, rel_path)?,
            "--".into(),
        ],
        &[],
        |r| Ok(text(r)),
    ))
}

/// Merge base of two revs, or `None` when the histories are unrelated
/// (exit 1). A rev that does not resolve exits 128 and fails.
///
/// Exit 1 with a line on stderr that starts with `error:` or `fatal:` is a
/// failure, not an answer: some git versions also exit 1 when they cannot
/// read a commit. `LC_ALL=C` keeps those two words in English.
fn merge_base(a: &str, b: &str) -> Result<GitVerb<Option<String>>, GitFailure> {
    Ok(GitVerb::new(
        [
            OsString::from("merge-base"),
            positional("merge_base", "a", a)?,
            positional("merge_base", "b", b)?,
        ],
        &[1],
        |r| {
            if !answered(r) && has_error_line(&r.stderr) {
                return Err(Unreadable::output());
            }
            Ok(trimmed_or_none(r))
        },
    )
    .env("LC_ALL", "C"))
}

/// Keeps a signature check out of `log`'s stdout: under `log.showSignature`
/// git prints gpg's or ssh's words before each signed commit's own output,
/// also with a `--format`.
const NO_SHOW_SIGNATURE: &str = "--no-show-signature";

/// Subject line of a rev's commit
/// (`log --no-show-signature -1 --format=%s <rev> --`), or `None`.
///
/// `absent: [128]`, which git also uses for a broken repository, the same
/// overload as [`show_at_rev`]. Only trailing newlines are removed: a
/// subject's own leading whitespace is content.
fn log_subject(rev: &str) -> Result<GitVerb<Option<String>>, GitFailure> {
    Ok(GitVerb::new(
        [
            OsString::from("log"),
            NO_SHOW_SIGNATURE.into(),
            "-1".into(),
            "--format=%s".into(),
            positional("log_subject", "rev", rev)?,
            "--".into(),
        ],
        &[128],
        |r| {
            if !answered(r) {
                return Ok(None);
            }
            let out = r.stdout_lossy();
            let out = out.trim_end_matches('\n');
            Ok((!out.is_empty()).then(|| out.to_string()))
        },
    ))
}

/// The range tokens, each guarded.
fn range_tokens(method: &str, tokens: &[String]) -> Result<Vec<OsString>, GitFailure> {
    tokens
        .iter()
        .map(|t| positional(method, "range_args", t))
        .collect()
}

/// `--find-renames` (the default here), `--no-renames`, or
/// `--find-renames=<n>%`: rename detection pinned, whatever `diff.renames`
/// says. A threshold above 100, or with `no_renames`, is refused.
fn rename_arg(
    method: &str,
    no_renames: bool,
    threshold: Option<u8>,
) -> Result<OsString, GitFailure> {
    match threshold {
        Some(_) if no_renames => Err(GitFailure::refused(format!(
            "typed-git: {method}: rename_threshold and no_renames cannot both be set"
        ))),
        Some(n) if n > 100 => Err(GitFailure::refused(format!(
            "typed-git: {method}: rename_threshold must be an integer from 0 to 100 (got {n})"
        ))),
        Some(n) => Ok(format!("--find-renames={n}%").into()),
        None if no_renames => Ok("--no-renames".into()),
        None => Ok("--find-renames".into()),
    }
}

/// Changed paths (`git diff --name-only -z`).
///
/// `absent: []`: no changes is exit 0 with empty stdout. Outside a
/// repository `git diff` exits 129 (a usage error), which fails.
fn diff_name_only(opts: &DiffNameOnlyOptions) -> Result<GitVerb<Vec<PathBuf>>, GitFailure> {
    let mut argv: Vec<OsString> = vec!["diff".into(), "--name-only".into(), "-z".into()];
    if opts.cached {
        argv.push("--cached".into());
    }
    if let Some(filter) = &opts.diff_filter {
        argv.push(format!("--diff-filter={filter}").into());
    }
    argv.push(rename_arg(
        "diff_name_only",
        opts.no_renames,
        opts.rename_threshold,
    )?);
    let revs = range_tokens("diff_name_only", &opts.range_args)?;
    push_revs_and_paths(&mut argv, revs, &opts.paths);
    Ok(GitVerb::new(argv, &[], |r| {
        Ok(nul_fields(r).map(repo_path).collect())
    }))
}

/// The per-file change summary (`git diff --stat`), as raw stdout.
fn diff_stat(opts: &DiffStatOptions) -> Result<GitVerb<String>, GitFailure> {
    let mut argv: Vec<OsString> = vec!["diff".into(), "--stat".into()];
    let revs = range_tokens("diff_stat", &opts.range_args)?;
    push_revs_and_paths(&mut argv, revs, &opts.paths);
    Ok(GitVerb::new(argv, &[], |r| Ok(text(r))))
}

/// `git diff --check`. `absent: [1, 2]`: git signals findings through its
/// exit code (2 on current git), so they are an answer, not a failure.
fn diff_check(opts: &DiffCheckOptions) -> GitVerb<DiffCheckResult> {
    let mut argv: Vec<OsString> = vec!["diff".into(), "--check".into()];
    push_revs_and_paths(&mut argv, Vec::new(), &opts.paths);
    GitVerb::new(argv, &[1, 2], |r| {
        Ok(DiffCheckResult {
            ok: answered(r),
            output: text(r),
        })
    })
}

/// Changed paths with their status
/// (`git diff --no-color --no-relative --name-status -z`).
///
/// `--no-relative` keeps paths relative to the repository root, and changes
/// outside the cwd listed, whatever `diff.relative` says. `--no-color` is a
/// guard. `absent: []`: no changes is exit 0 with empty stdout, also before
/// the first commit, where `--cached` diffs against the empty tree.
fn diff_name_status(opts: &DiffNameStatusOptions) -> Result<GitVerb<Vec<DiffEntry>>, GitFailure> {
    let mut argv: Vec<OsString> = ["diff", "--no-color", "--no-relative", "--name-status", "-z"]
        .map(OsString::from)
        .into();
    if opts.cached {
        argv.push("--cached".into());
    }
    argv.push(rename_arg(
        "diff_name_status",
        opts.no_renames,
        opts.rename_threshold,
    )?);
    if let Some(when) = opts.ignore_submodules {
        argv.push(when.flag().into());
    }
    let mut revs = Vec::new();
    if let Some(range) = &opts.range {
        revs.push(positional("diff_name_status", "range", range)?);
    }
    push_revs_and_paths(&mut argv, revs, &opts.paths);
    Ok(GitVerb::new(argv, &[], |r| Ok(name_status_entries(r))))
}

/// The unified diff text, pinned against the user's diff settings (see
/// [`PLAIN_PATCH`]), with `GIT_DIFF_OPTS` removed from git's environment.
///
/// `absent: []`: a rev that does not resolve exits 128, and outside a
/// repository `git diff` exits 129. Both fail, so "git failed" never reads
/// as "no diff".
fn diff_text(rev: Option<&str>, opts: &DiffTextOptions) -> Result<GitVerb<String>, GitFailure> {
    let mut argv = plain_patch_argv(opts.context);
    if opts.staged {
        argv.push("--cached".into());
    }
    if opts.binary {
        argv.push("--binary".into());
    }
    if opts.find_renames {
        argv.push("-M".into());
    }
    let revs = match rev {
        Some(rev) => vec![positional("diff_text", "rev", rev)?],
        None => Vec::new(),
    };
    push_revs_and_paths(&mut argv, revs, &opts.paths);
    Ok(GitVerb::new(argv, &[], |r| Ok(text(r))).env_remove(GIT_DIFF_OPTS))
}

/// One untracked file as an all-added diff (`diff <PLAIN_PATCH>
/// --unified=<n> --no-index -- /dev/null <path>`), `GIT_DIFF_OPTS` removed.
///
/// `--no-index` exits 1 whenever the inputs differ, which for a real file is
/// always, so exit 1 is the success case. git also exits 1, with empty
/// stdout, for a path it cannot read: that fails. Exit 2 fails too.
fn diff_added_file(rel_path: &OsStr, context: Option<u32>) -> GitVerb<String> {
    let mut argv = plain_patch_argv(context);
    argv.extend(["--no-index", "--", "/dev/null"].map(OsString::from));
    argv.push(rel_path.to_os_string());
    GitVerb::new(argv, &[1], |r| {
        if !answered(r) && r.stdout.is_empty() {
            return Err(Unreadable::output());
        }
        Ok(text(r))
    })
    .env_remove(GIT_DIFF_OPTS)
}

/// `diff <PLAIN_PATCH> (--unified=<n> | --stat | --numstat) [--binary] [-M]
/// --no-index -- <a> <b>`, `GIT_DIFF_OPTS` removed, under `LC_ALL=C`.
fn diff_no_index(
    a: &OsStr,
    b: &OsStr,
    opts: &DiffNoIndexOptions,
) -> Result<GitVerb<String>, GitFailure> {
    let path = |param: &str, value: &OsStr| {
        if value == "-" {
            return Err(GitFailure::refused(format!(
                "typed-git: diff_no_index: {param} is \"-\", which git reads as stdin; pass \"./-\" for a file named -"
            )));
        }
        Ok(value.to_os_string())
    };
    if opts.stat && opts.numstat {
        return Err(GitFailure::refused(
            "typed-git: diff_no_index: stat and numstat are exclusive".to_string(),
        ));
    }
    if (opts.stat || opts.numstat) && (opts.context.is_some() || opts.binary) {
        return Err(GitFailure::refused(
            "typed-git: diff_no_index: context and binary make a patch; not with stat or numstat"
                .to_string(),
        ));
    }
    let mut argv = vec![OsString::from("diff")];
    argv.extend(PLAIN_PATCH.iter().map(OsString::from));
    if opts.stat {
        argv.push("--stat".into());
    } else if opts.numstat {
        argv.push("--numstat".into());
    } else {
        argv.push(format!("--unified={}", opts.context.unwrap_or(DEFAULT_CONTEXT)).into());
    }
    if opts.binary {
        argv.push("--binary".into());
    }
    if opts.find_renames {
        argv.push("-M".into());
    }
    argv.extend(["--no-index", "--"].map(OsString::from));
    argv.push(path("a", a)?);
    argv.push(path("b", b)?);
    Ok(GitVerb::new(argv, &[1], |r| {
        if !answered(r) && (r.stdout.is_empty() || has_error_line(&r.stderr)) {
            return Err(Unreadable::output());
        }
        Ok(text(r))
    })
    .env_remove(GIT_DIFF_OPTS)
    .env("LC_ALL", "C"))
}

/// The selector tokens for `sets`. Each pattern is part of its `--flag=`
/// token, so it cannot be read as an option; an empty one is refused.
fn ref_set_args(method: &str, param: &str, sets: &RefSets) -> Result<Vec<OsString>, GitFailure> {
    let pattern = |key: &str, value: &str| {
        if value.is_empty() {
            Err(GitFailure::refused(format!(
                "typed-git: {method}: {param}.{key} is empty"
            )))
        } else {
            Ok(())
        }
    };
    let mut argv = Vec::new();
    for (key, set) in [
        ("remotes", &sets.remotes),
        ("branches", &sets.branches),
        ("tags", &sets.tags),
    ] {
        match set {
            Some(RefSet::All) => argv.push(format!("--{key}").into()),
            Some(RefSet::Matching(value)) => {
                pattern(key, value)?;
                argv.push(format!("--{key}={value}").into());
            }
            None => {}
        }
    }
    for glob in &sets.glob {
        pattern("glob", glob)?;
        argv.push(format!("--glob={glob}").into());
    }
    Ok(argv)
}

/// The revisions of `sel`: `rev`, `range` and the positive ref sets, then one
/// `--not` and what it excludes. `--not` negates every rev after it, so the
/// positive revs come first, and a second `--not` would flip the rest back.
fn log_revs(method: &str, sel: &RevSelection) -> Result<Vec<OsString>, GitFailure> {
    let mut revs = Vec::new();
    if let Some(rev) = &sel.rev {
        revs.push(positional(method, "rev", rev)?);
    }
    if let Some(range) = &sel.range {
        revs.push(positional(method, "range", range)?);
    }
    revs.extend(ref_set_args(method, "ref_sets", &sel.ref_sets)?);
    let mut excluded = sel
        .not_refs
        .iter()
        .map(|r| positional(method, "not_refs", r))
        .collect::<Result<Vec<_>, _>>()?;
    excluded.extend(ref_set_args(method, "not_ref_sets", &sel.not_ref_sets)?);
    if !excluded.is_empty() {
        revs.push("--not".into());
        revs.extend(excluded);
    }
    Ok(revs)
}

fn log_argv(method: &str, opts: &LogOptions) -> Result<Vec<OsString>, GitFailure> {
    let mut argv = vec![OsString::from("log"), NO_SHOW_SIGNATURE.into()];
    if let Some(format) = &opts.format {
        argv.push(format!("--format={format}").into());
    }
    if let Some(n) = opts.max_count {
        argv.push(format!("--max-count={n}").into());
    }
    for (on, flag) in [
        (opts.no_merges, "--no-merges"),
        (opts.reverse, "--reverse"),
        (opts.no_renames, "--no-renames"),
        (opts.name_status, "--name-status"),
        (opts.numstat, "--numstat"),
        (opts.relative, "--relative"),
    ] {
        if on {
            argv.push(flag.into());
        }
    }
    if opts.patch {
        argv.push("--patch".into());
        argv.extend(
            PLAIN_PATCH
                .iter()
                .filter(|f| !(opts.relative && **f == "--no-relative"))
                .map(OsString::from),
        );
        argv.push(format!("--unified={}", opts.context.unwrap_or(DEFAULT_CONTEXT)).into());
    } else if opts.context.is_some() {
        return Err(GitFailure::refused(format!(
            "typed-git: {method}: context needs patch"
        )));
    }
    let revs = log_revs(method, &opts.selection)?;
    push_revs_and_paths(&mut argv, revs, &opts.selection.paths);
    Ok(argv)
}

/// `git log`, as raw stdout: the caller's format decides where a record
/// ends, so the text is neither split nor trimmed.
///
/// `absent: []`, deliberately. An empty repository exits 128, the same code
/// a corrupt one gives and a rev that does not resolve, so declaring 128
/// would hand back `""` for a broken store. Probe
/// [`has_history`](Git::has_history) first.
fn log(opts: &LogOptions) -> Result<GitVerb<String>, GitFailure> {
    let argv = log_argv("log", opts)?;
    let verb = GitVerb::new(argv, &[], |r| Ok(text(r)));
    Ok(if opts.patch {
        verb.env_remove(GIT_DIFF_OPTS)
    } else {
        verb
    })
}

/// `<short sha> <subject>` lines
/// (`log --no-show-signature --format=tformat:%h %s`).
/// A format, `name_status` or `numstat` would change the line shape, and a
/// patch (`patch`, `context`, `relative`) would put diff text among the
/// lines, so each is refused.
fn log_oneline(opts: &LogOptions) -> Result<GitVerb<Vec<String>>, GitFailure> {
    if opts.format.is_some()
        || opts.name_status
        || opts.numstat
        || opts.patch
        || opts.context.is_some()
        || opts.relative
    {
        return Err(GitFailure::refused(
            "typed-git: log_oneline: takes no format, name_status, numstat, patch, context or relative"
                .to_string(),
        ));
    }
    let opts = opts.clone().format("tformat:%h %s");
    let argv = log_argv("log_oneline", &opts)?;
    Ok(GitVerb::new(argv, &[], |r| Ok(lines(r))))
}

/// `rev-list --count <revs> -- [paths]`.
fn rev_list_count(sel: &RevSelection) -> Result<GitVerb<u64>, GitFailure> {
    let revs = log_revs("rev_list_count", sel)?;
    if sel.rev.is_none()
        && sel.range.is_none()
        && ref_set_args("rev_list_count", "ref_sets", &sel.ref_sets)?.is_empty()
    {
        return Err(GitFailure::refused(
            "typed-git: rev_list_count: needs rev, range or ref_sets".to_string(),
        ));
    }
    let mut argv: Vec<OsString> = vec!["rev-list".into(), "--count".into()];
    push_revs_and_paths(&mut argv, revs, &sel.paths);
    Ok(GitVerb::new(argv, &[], |r| {
        let out = r.stdout_lossy();
        let n = out.trim();
        if n.is_empty() || !n.bytes().all(|b| b.is_ascii_digit()) {
            return Err(Unreadable::output());
        }
        n.parse().map_err(|_| Unreadable::output())
    }))
}

/// `log --no-show-signature -g -z --format=%H%x1f%gD%x1f%gs
/// [--max-count=<n>] <ref> --`.
fn reflog(reference: &str, opts: &ReflogOptions) -> Result<GitVerb<Vec<ReflogEntry>>, GitFailure> {
    let mut argv: Vec<OsString> = [
        "log",
        NO_SHOW_SIGNATURE,
        "-g",
        "-z",
        "--format=%H%x1f%gD%x1f%gs",
    ]
    .map(OsString::from)
    .into();
    if let Some(n) = opts.max_count {
        argv.push(format!("--max-count={n}").into());
    }
    argv.push(positional("reflog", "ref", reference)?);
    argv.push("--".into());
    Ok(GitVerb::new(argv, &[], |r| {
        Ok(r.stdout_lossy()
            .split('\0')
            .filter(|record| !record.is_empty())
            .map(|record| {
                let mut parts = record.splitn(3, '\x1f');
                ReflogEntry {
                    sha: parts.next().unwrap_or_default().to_string(),
                    selector: parts.next().unwrap_or_default().to_string(),
                    message: parts.next().unwrap_or_default().to_string(),
                }
            })
            .collect())
    }))
}

/// The revs of a `merge-base` mode that needs at least `min` of them.
fn merge_base_revs(method: &str, revs: &[&str], min: usize) -> Result<Vec<OsString>, GitFailure> {
    if revs.len() < min {
        return Err(GitFailure::refused(format!(
            "typed-git: {method}: needs at least {min} revs (got {})",
            revs.len()
        )));
    }
    revs.iter()
        .map(|rev| positional(method, "revs", rev))
        .collect()
}

fn merge_base_independent(revs: &[&str]) -> Result<GitVerb<Vec<String>>, GitFailure> {
    let mut argv: Vec<OsString> = vec!["merge-base".into(), "--independent".into()];
    argv.extend(merge_base_revs("merge_base_independent", revs, 1)?);
    Ok(GitVerb::new(argv, &[], |r| Ok(trimmed_lines(r))))
}

fn merge_base_octopus(revs: &[&str]) -> Result<GitVerb<Option<String>>, GitFailure> {
    let mut argv: Vec<OsString> = vec!["merge-base".into(), "--octopus".into()];
    argv.extend(merge_base_revs("merge_base_octopus", revs, 2)?);
    Ok(GitVerb::new(argv, &[1], |r| {
        Ok(trimmed_lines(r).into_iter().next())
    }))
}

fn diff_tree_argv(opts: &DiffTreeOptions) -> Vec<OsString> {
    let mut argv: Vec<OsString> = ["diff-tree", "-r", "--no-commit-id"]
        .map(OsString::from)
        .into();
    if opts.root {
        argv.push("--root".into());
    }
    if opts.no_renames {
        argv.push("--no-renames".into());
    }
    argv
}

/// The paths and statuses one commit changed
/// (`git diff-tree --name-status -z`). `--no-commit-id` keeps the sha out of
/// the records. `absent: []`: a rev that does not resolve exits 128.
fn diff_tree(rev: &str, opts: &DiffTreeOptions) -> Result<GitVerb<Vec<DiffEntry>>, GitFailure> {
    let mut argv = diff_tree_argv(opts);
    if opts.find_renames {
        argv.push("-M".into());
    }
    argv.extend(["--name-status", "-z"].map(OsString::from));
    let revs = vec![positional("diff_tree", "rev", rev)?];
    push_revs_and_paths(&mut argv, revs, &opts.paths);
    Ok(GitVerb::new(argv, &[], |r| Ok(name_status_entries(r))))
}

/// Per-file line counts for one commit (`git diff-tree --numstat -z`). git
/// rejects `--numstat` with `--name-status` (exit 129), so it is its own
/// verb. `absent: []`.
fn diff_tree_numstat(
    rev: &str,
    opts: &DiffTreeOptions,
) -> Result<GitVerb<Vec<NumstatEntry>>, GitFailure> {
    let mut argv = diff_tree_argv(opts);
    argv.extend(["--numstat", "-z"].map(OsString::from));
    let revs = vec![positional("diff_tree_numstat", "rev", rev)?];
    push_revs_and_paths(&mut argv, revs, &opts.paths);
    Ok(GitVerb::new(argv, &[], numstat_entries))
}

/// Matching lines from the working tree (`git grep`), verbatim.
///
/// `absent: [1]`: no matches. 128 (not a repository, a bad regex) and 129 (a
/// usage error) fail. A pathspec that matches no file also exits 1, so a
/// mistyped path reads as "no matches"; git gives no way to tell them apart.
/// `-e` marks the pattern as one, so a pattern that starts with `-` is
/// searched for.
fn grep(pattern: &str, opts: &GrepOptions) -> Result<GitVerb<Vec<String>>, GitFailure> {
    let mut argv = vec![OsString::from("grep")];
    for (on, flag) in [
        (opts.line_number, "-n"),
        (opts.extended_regexp, "-E"),
        (opts.no_color, "--no-color"),
    ] {
        if on {
            argv.push(flag.into());
        }
    }
    // `-e` marks the pattern as a pattern, so one that starts with `-` is
    // searched for.
    argv.extend(["-e", pattern].map(OsString::from));
    let revs = match &opts.rev {
        Some(rev) => vec![positional("grep", "rev", rev)?],
        None => Vec::new(),
    };
    push_revs_and_paths(&mut argv, revs, &opts.paths);
    Ok(GitVerb::new(argv, &[1], |r| Ok(lines(r))))
}

/// Whether `a` is an ancestor of `b` (`git merge-base --is-ancestor`).
/// `absent: [1]`: diverged or unrelated. A rev that does not resolve exits
/// 128 and fails: a typo must never read as "not an ancestor".
fn is_ancestor(a: &str, b: &str) -> Result<GitVerb<bool>, GitFailure> {
    Ok(GitVerb::new(
        [
            OsString::from("merge-base"),
            "--is-ancestor".into(),
            positional("is_ancestor", "a", a)?,
            positional("is_ancestor", "b", b)?,
        ],
        &[1],
        |r| Ok(answered(r)),
    ))
}

/// How far `tip` has diverged from `base`
/// (`git rev-list --left-right --count <base>...<tip> --`). git prints the
/// left count first, and left is `base`, so the first number is *behind*.
/// Output it cannot read fails: 0/0 would read as "in sync".
fn ahead_behind(base: &str, tip: &str) -> Result<GitVerb<AheadBehind>, GitFailure> {
    positional("ahead_behind", "tip", tip)?;
    let mut range = positional("ahead_behind", "base", base)?;
    range.push("...");
    range.push(tip);
    Ok(GitVerb::new(
        [
            OsString::from("rev-list"),
            "--left-right".into(),
            "--count".into(),
            range,
            "--".into(),
        ],
        &[],
        |r| {
            let (behind, ahead) = left_right(&r.stdout_lossy()).ok_or_else(Unreadable::output)?;
            Ok(AheadBehind { ahead, behind })
        },
    ))
}

/// Which commits `head` has that `upstream` lacks, oldest first, and for
/// each whether `upstream` has the same patch (`git cherry`). A line that is
/// not `+ <sha>` or `- <sha>` fails rather than being skipped.
fn cherry(upstream: &str, head: Option<&str>) -> Result<GitVerb<Vec<CherryEntry>>, GitFailure> {
    let mut argv = vec![
        OsString::from("cherry"),
        positional("cherry", "upstream", upstream)?,
    ];
    if let Some(head) = head {
        argv.push(positional("cherry", "head", head)?);
    }
    Ok(GitVerb::new(argv, &[], |r| {
        r.stdout_lossy()
            .split('\n')
            .filter(|l| !l.is_empty())
            .map(|l| cherry_entry(l).ok_or_else(Unreadable::output))
            .collect()
    }))
}

/// The paths one commit changed, a rename as its old and its new path, and a
/// submodule commit whatever its `ignore` setting (`git diff-tree -r -z
/// --no-commit-id --root --no-renames --ignore-submodules=none --name-only
/// <rev> --`).
fn commit_paths(rev: &str) -> Result<GitVerb<Vec<PathBuf>>, GitFailure> {
    let mut argv: Vec<OsString> = [
        "diff-tree",
        "-r",
        "-z",
        "--no-commit-id",
        "--root",
        "--no-renames",
        "--ignore-submodules=none",
        "--name-only",
    ]
    .map(OsString::from)
    .into();
    let revs = vec![positional("commit_paths", "rev", rev)?];
    push_revs_and_paths(&mut argv, revs, &[]);
    Ok(GitVerb::new(argv, &[], |r| {
        Ok(nul_fields(r).map(repo_path).collect())
    }))
}

/// The abbreviated sha git would print for `rev`
/// (`git rev-parse --verify --quiet --short[=<n>] <rev>`). `absent: [1]`:
/// a rev that does not resolve.
fn short_sha(rev: &str, length: Option<usize>) -> Result<GitVerb<Option<String>>, GitFailure> {
    let mut argv: Vec<OsString> = vec!["rev-parse".into(), "--verify".into(), "--quiet".into()];
    match length {
        None => argv.push("--short".into()),
        Some(n) if n < 4 => {
            return Err(GitFailure::refused(format!(
                "typed-git: short_sha: length must be an integer of at least 4 (got {n})"
            )));
        }
        Some(n) => argv.push(format!("--short={n}").into()),
    }
    argv.push(positional("short_sha", "rev", rev)?);
    Ok(GitVerb::new(argv, &[1], |r| Ok(trimmed_or_none(r))))
}

impl Git {
    /// A file's content at a rev (`git show <rev>:<path> --`), or `None` when
    /// git exits 128: the path is not in that tree, the rev does not resolve,
    /// or the repository is broken. The text is verbatim, trailing newline
    /// included, with invalid UTF-8 replaced.
    ///
    /// # Errors
    /// A refused rev, or a run that did not end with 0 or 128.
    pub fn show_at_rev(
        &self,
        rev: &str,
        rel_path: impl AsRef<OsStr>,
    ) -> Result<Option<String>, GitFailure> {
        self.exec(show_at_rev(rev, rel_path.as_ref())?)
    }

    /// [`show_at_rev`](Self::show_at_rev) for when a missing file is an
    /// error: a path not in that tree fails, as does a rev that does not
    /// resolve or a broken repository. It has no absence value.
    ///
    /// # Errors
    /// Any non-zero exit (128 for a missing path), or a refused rev.
    pub fn show_at_rev_checked(
        &self,
        rev: &str,
        rel_path: impl AsRef<OsStr>,
    ) -> Result<String, GitFailure> {
        self.exec(show_at_rev_checked(rev, rel_path.as_ref())?)
    }

    /// The merge base of two revs, a full sha, or `None` when git finds no
    /// common ancestor (exit 1): unrelated histories, or in a shallow clone
    /// an ancestor past the boundary. With several best common ancestors git
    /// prints one of them.
    ///
    /// # Errors
    /// A rev that does not resolve (exit 128), exit 1 with an `error:` or
    /// `fatal:` line on stderr (a commit git could not read; the verb runs
    /// with `LC_ALL=C`), or a refused rev.
    pub fn merge_base(&self, a: &str, b: &str) -> Result<Option<String>, GitFailure> {
        self.exec(merge_base(a, b)?)
    }

    /// The subject line of `rev`'s commit
    /// (`log --no-show-signature -1 --format=%s <rev> --`), or `None` on exit
    /// 128 (no commits yet, a rev that does not resolve, or a broken
    /// repository). Only trailing newlines are removed. To tell an
    /// empty history from a broken one, probe
    /// [`resolve_ref("HEAD")`](Self::resolve_ref) first.
    ///
    /// # Errors
    /// A refused rev, or a run that did not end with 0 or 128.
    pub fn log_subject(&self, rev: &str) -> Result<Option<String>, GitFailure> {
        self.exec(log_subject(rev)?)
    }

    /// Changed paths (`diff --name-only -z [--cached] [--diff-filter=]
    /// --find-renames|--no-renames|--find-renames=<n>% [range…] [--]
    /// [paths]`); empty when nothing changed. Rename detection is pinned on
    /// unless [`no_renames`](DiffNameOnlyOptions::no_renames). `--` follows
    /// the range even with no paths.
    ///
    /// Paths are relative to the repository root, unless the user's
    /// `diff.relative` is on: then, from a directory below the root, they are
    /// relative to that directory and changes outside it are left out.
    /// [`diff_name_status`](Self::diff_name_status) does not follow that
    /// setting.
    ///
    /// # Errors
    /// A range that does not resolve (128), a cwd outside a repository
    /// (`git diff` exits 129 there), a refused range token, or a refused
    /// rename threshold.
    pub fn diff_name_only(&self, opts: &DiffNameOnlyOptions) -> Result<Vec<PathBuf>, GitFailure> {
        self.exec(diff_name_only(opts)?)
    }

    /// The `diff --stat [range…] [--] [paths]` summary as raw stdout; empty
    /// when nothing changed. It follows the user's `color.ui`, `color.diff`
    /// and `diff.relative`.
    ///
    /// # Errors
    /// A range that does not resolve, a cwd outside a repository, or a
    /// refused range token.
    pub fn diff_stat(&self, opts: &DiffStatOptions) -> Result<String, GitFailure> {
        self.exec(diff_stat(opts)?)
    }

    /// `diff --check`: whitespace errors and leftover conflict markers in
    /// the unstaged changes. Findings (exit 1 or 2) are a result with `ok:
    /// false` and git's report, not a failure. It follows the user's
    /// `color.ui`, `color.diff` and `diff.relative`, which from a directory
    /// below the root leaves the changes outside it unchecked.
    ///
    /// # Errors
    /// Any other non-zero exit, such as 129 outside a repository.
    pub fn diff_check(&self, opts: &DiffCheckOptions) -> Result<DiffCheckResult, GitFailure> {
        self.exec(diff_check(opts))
    }

    /// Changed paths with their status (`diff --no-color --no-relative
    /// --name-status -z [--cached] --find-renames|--no-renames|--find-renames=<n>%
    /// [--ignore-submodules=…]
    /// [range] [--] [paths]`); empty when nothing differs, also before the
    /// first commit with `cached`. A rename reports its destination as
    /// `path` and its source as `from`. A path can be in more than one row:
    /// see [`DiffEntryKind::Unmerged`].
    ///
    /// `--no-relative` keeps paths relative to the repository root, and
    /// changes outside a cwd below it listed, whatever `diff.relative` says.
    /// The range is followed by `--`, so a range that names a file but no
    /// revision fails, and a branch that shares its name with a directory
    /// works. Rename detection is pinned on (turn it off with
    /// [`no_renames`](DiffNameStatusOptions::no_renames)); pin submodules
    /// with [`ignore_submodules`](DiffNameStatusOptions::ignore_submodules)
    /// for the same answer on every machine.
    ///
    /// # Errors
    /// A range that does not resolve, a cwd outside a repository (exit 129),
    /// a refused range, or a refused rename threshold.
    pub fn diff_name_status(
        &self,
        opts: &DiffNameStatusOptions,
    ) -> Result<Vec<DiffEntry>, GitFailure> {
        self.exec(diff_name_status(opts)?)
    }

    /// The unified diff (`diff --no-color --no-ext-diff --no-textconv
    /// --src-prefix=a/ --dst-prefix=b/ --no-relative --submodule=short
    /// --inter-hunk-context=0 --unified=<context> [--cached] [--binary] [-M]
    /// [rev] [--] [paths]`, with `GIT_DIFF_OPTS` removed from git's
    /// environment); empty when nothing differs. `--` is passed when there
    /// is a rev or a path.
    ///
    /// With no `rev` it is the working tree against the index, or the index
    /// against HEAD with [`staged`](DiffTextOptions::staged); with a `rev`,
    /// the working tree (or the index) against it. The text is not trimmed.
    ///
    /// The flags always passed turn off colour codes, an external diff tool
    /// (`diff.external`, a `diff.<driver>.command`), textconv, other
    /// prefixes (`diff.noprefix`, `diff.mnemonicPrefix`, `diff.srcPrefix`,
    /// `diff.dstPrefix`) and `diff.relative`. They keep a submodule change as
    /// a `Subproject commit` patch whatever `diff.submodule` says, and the
    /// context at [`context`](DiffTextOptions::context) lines whatever
    /// `diff.context`, `diff.interHunkContext` or `GIT_DIFF_OPTS` says.
    ///
    /// Other settings still change the text: rename detection
    /// (`diff.renames`, unless [`find_renames`](DiffTextOptions::find_renames)
    /// pins it, and `diff.renameLimit`), `diff.algorithm`,
    /// `diff.indentHeuristic`, `diff.ignoreSubmodules` and
    /// `submodule.<name>.ignore`, `core.quotePath`, `diff.orderFile`,
    /// `diff.suppressBlankEmpty`, `core.abbrev`, a `diff.<driver>.xfuncname`,
    /// and a `-diff` or `binary` attribute (`Binary files … differ` unless
    /// [`binary`](DiffTextOptions::binary) is set). Clean filters and
    /// end-of-line conversion change the working-tree content git compares.
    ///
    /// The text is decoded as UTF-8 with invalid bytes replaced, so a patch
    /// of a file that is not UTF-8 may not apply. For a patch that must
    /// replay byte for byte, run the same argv through
    /// [`raw_checked`](Self::raw_checked) with `GIT_DIFF_OPTS` removed.
    ///
    /// # Errors
    /// A rev that does not resolve (128), even one that names a file; a cwd
    /// outside a repository (129); a refused rev.
    pub fn diff_text(
        &self,
        rev: Option<&str>,
        opts: &DiffTextOptions,
    ) -> Result<String, GitFailure> {
        self.exec(diff_text(rev, opts)?)
    }

    /// One untracked file as an all-added diff (`diff <the diff_text flags>
    /// --unified=<context> --no-index -- /dev/null <path>`, `GIT_DIFF_OPTS`
    /// removed), so a new file reaches a consumer in the same shape as a
    /// modified one. An empty file still gives a diff header. `context`
    /// (default 3) does not change the text, since a diff from `/dev/null`
    /// has no context lines; it is taken so a caller can pass the same value
    /// to both verbs.
    ///
    /// # Errors
    /// A path git cannot read (exit 1 with no output), or exit 2.
    pub fn diff_added_file(
        &self,
        rel_path: impl AsRef<OsStr>,
        context: Option<u32>,
    ) -> Result<String, GitFailure> {
        self.exec(diff_added_file(rel_path.as_ref(), context))
    }

    /// The diff between two paths on disk, files or directories, inside a
    /// repository or not: it needs no repository at all (`diff <the
    /// diff_text flags> (--unified=<context> | --stat | --numstat)
    /// [--binary] [-M] --no-index -- <a> <b>`, `GIT_DIFF_OPTS` removed,
    /// `LC_ALL=C`). A relative path is read from this client's directory.
    /// Empty when the two are the same (exit 0); the diff text when they
    /// differ (exit 1, an answer, not a failure).
    ///
    /// # Errors
    /// A path git cannot read (exit 1 with no output or an `error:` line); a
    /// usage error (129). Refused: a path that is exactly `-`, which git
    /// reads as stdin (pass `./-` for a file named `-`); `stat` with
    /// `numstat`; either with `context` or `binary`.
    pub fn diff_no_index(
        &self,
        a: impl AsRef<OsStr>,
        b: impl AsRef<OsStr>,
        opts: &DiffNoIndexOptions,
    ) -> Result<String, GitFailure> {
        self.exec(diff_no_index(a.as_ref(), b.as_ref(), opts)?)
    }

    /// `git log` as raw stdout: the caller's format, unsplit and untrimmed.
    /// `log.showSignature` adds nothing to it (`--no-show-signature`). The
    /// argv is flags, then the revs, then `--not` and the exclusions,
    /// then `--` (when there is a rev or a path) and the paths.
    ///
    /// # Errors
    /// An empty repository (exit 128, the same code as a corrupt one, so
    /// probe [`has_history`](Self::has_history) first), a rev that does not
    /// resolve, a refused rev, or an empty ref-set pattern.
    pub fn log(&self, opts: &LogOptions) -> Result<String, GitFailure> {
        self.exec(log(opts)?)
    }

    /// [`log`](Self::log), split into non-blank lines. For a
    /// one-record-per-line format only: a format that frames its own
    /// records with `%x1e`, or interleaves `--name-status` blocks, reads the
    /// text from `log`.
    ///
    /// # Errors
    /// As [`log`](Self::log).
    pub fn log_lines(&self, opts: &LogOptions) -> Result<Vec<String>, GitFailure> {
        Ok(split_lines(&self.log(opts)?))
    }

    /// `<short sha> <subject>` lines, newest first
    /// (`log --no-show-signature --format=tformat:%h %s … --`), as
    /// `log --oneline` prints them without decorations, so `log.decorate`
    /// cannot add ref names. Takes
    /// [`log`](Self::log)'s revision, path and limit options.
    ///
    /// # Errors
    /// As [`log`](Self::log); refused when `opts` sets a format,
    /// `name_status` or `numstat`, which this verb decides, or `patch`,
    /// `context` or `relative`, whose diff text would land among the lines.
    pub fn log_oneline(&self, opts: &LogOptions) -> Result<Vec<String>, GitFailure> {
        self.exec(log_oneline(opts)?)
    }

    /// How many commits `selection` walks (`rev-list --count <revs> --
    /// [paths]`). [`ref_sets`](RevSelection::ref_sets) add starting points;
    /// [`not_refs`](RevSelection::not_refs) and
    /// [`not_ref_sets`](RevSelection::not_ref_sets) exclude, as for
    /// [`log`](Self::log). `HEAD --branches --not --remotes` (the commits on
    /// HEAD or a local branch that no remote-tracking ref has) is
    /// `RevSelection::new().rev("HEAD").ref_sets(RefSets::new().all_branches())
    /// .not_ref_sets(RefSets::new().all_remotes())`.
    ///
    /// # Errors
    /// Refused without a rev, a range or a ref set; a rev that does not
    /// resolve (128).
    pub fn rev_list_count(&self, selection: &RevSelection) -> Result<u64, GitFailure> {
        self.exec(rev_list_count(selection)?)
    }

    /// The reflog of `reference` (`HEAD` for HEAD's own), newest first
    /// (`log --no-show-signature -g -z --format=%H%x1f%gD%x1f%gs
    /// [--max-count=<n>] <ref> --`). A ref with no reflog is empty.
    ///
    /// # Errors
    /// A ref that does not exist, HEAD on an unborn branch included; a
    /// refused ref.
    pub fn reflog(
        &self,
        reference: &str,
        opts: &ReflogOptions,
    ) -> Result<Vec<ReflogEntry>, GitFailure> {
        self.exec(reflog(reference, opts)?)
    }

    /// The revs no other rev given can reach (`merge-base --independent
    /// <revs>`): the tips that are not ancestors of another. Full shas, in
    /// git's order. No `--` follows: `merge-base` takes no paths.
    ///
    /// # Errors
    /// Refused for no revs or a refused rev; a rev that does not resolve.
    pub fn merge_base_independent(&self, revs: &[&str]) -> Result<Vec<String>, GitFailure> {
        self.exec(merge_base_independent(revs)?)
    }

    /// The best common ancestor of all `revs` at once, for an octopus merge
    /// (`merge-base --octopus <revs>`), or `None` when they share none
    /// (exit 1).
    ///
    /// # Errors
    /// Refused for fewer than two revs or a refused rev; a rev that does not
    /// resolve.
    pub fn merge_base_octopus(&self, revs: &[&str]) -> Result<Option<String>, GitFailure> {
        self.exec(merge_base_octopus(revs)?)
    }

    /// The paths and statuses one commit changed (`diff-tree -r
    /// --no-commit-id [--root] [--no-renames] [-M] --name-status -z <rev> --
    /// [paths]`). Pass [`root`](DiffTreeOptions::root) for a commit that may
    /// be the first: without it a root commit reports nothing.
    ///
    /// # Errors
    /// A rev that does not resolve (128), or a refused rev.
    pub fn diff_tree(
        &self,
        rev: &str,
        opts: &DiffTreeOptions,
    ) -> Result<Vec<DiffEntry>, GitFailure> {
        self.exec(diff_tree(rev, opts)?)
    }

    /// Per-file line counts for one commit (`diff-tree --numstat -z`), with
    /// `None` counts for a binary file. Same options as
    /// [`diff_tree`](Self::diff_tree), except `find_renames`.
    ///
    /// # Errors
    /// A rev that does not resolve, a count that is neither a number nor
    /// `-`, or a refused rev.
    pub fn diff_tree_numstat(
        &self,
        rev: &str,
        opts: &DiffTreeOptions,
    ) -> Result<Vec<NumstatEntry>, GitFailure> {
        self.exec(diff_tree_numstat(rev, opts)?)
    }

    /// Matching lines (`grep [-n] [-E] [--no-color] -e <pattern> [<rev>]
    /// [-- paths]`), verbatim; empty for no matches (exit 1), which is also
    /// the answer for a pathspec that matches no file. The pattern may start
    /// with `-`. With a [`rev`](GrepOptions::rev), `--` ends it, so a branch
    /// named like a directory is searched as the branch.
    ///
    /// # Errors
    /// 128 (not a repository, a bad regex, a rev that does not resolve) or
    /// 129; a refused rev.
    pub fn grep(&self, pattern: &str, opts: &GrepOptions) -> Result<Vec<String>, GitFailure> {
        self.exec(grep(pattern, opts)?)
    }

    /// Whether `a` is an ancestor of `b` (`merge-base --is-ancestor`); `false`
    /// for diverged and unrelated alike (exit 1).
    ///
    /// # Errors
    /// A rev that does not resolve (128), so a typo never reads as "no", or
    /// a refused rev.
    pub fn is_ancestor(&self, a: &str, b: &str) -> Result<bool, GitFailure> {
        self.exec(is_ancestor(a, b)?)
    }

    /// How far `tip` has diverged from `base`
    /// (`rev-list --left-right --count <base>...<tip> --`). Unrelated
    /// histories are still counted.
    ///
    /// # Errors
    /// A rev that does not resolve, output that is not two counts, or a
    /// refused rev.
    pub fn ahead_behind(&self, base: &str, tip: &str) -> Result<AheadBehind, GitFailure> {
        self.exec(ahead_behind(base, tip)?)
    }

    /// Commits on `head` (HEAD when `None`) that `upstream` lacks, oldest
    /// first, each marked by whether `upstream` has the same patch
    /// (`cherry <upstream> [head]`). Merge commits are not listed. Empty is
    /// an answer.
    ///
    /// # Errors
    /// A rev that does not resolve (128), a line that is not `+ <sha>` or
    /// `- <sha>`, or a refused rev.
    pub fn cherry(
        &self,
        upstream: &str,
        head: Option<&str>,
    ) -> Result<Vec<CherryEntry>, GitFailure> {
        self.exec(cherry(upstream, head)?)
    }

    /// The paths one commit changed, relative to the repository root; a
    /// rename lists both its old and its new path, a root commit lists its
    /// whole tree, and a submodule commit is listed even when
    /// `submodule.<name>.ignore` or `diff.ignoreSubmodules` says `all`
    /// (`diff-tree -r -z --no-commit-id --root --no-renames
    /// --ignore-submodules=none --name-only <rev> --`). A merge commit lists
    /// nothing, as `diff-tree` with one rev does. Read from NUL-separated
    /// output, so a path that starts or ends with a space is exact.
    ///
    /// # Errors
    /// A rev that does not resolve, or a refused rev.
    pub fn commit_paths(&self, rev: &str) -> Result<Vec<PathBuf>, GitFailure> {
        self.exec(commit_paths(rev)?)
    }

    /// The abbreviated object name git would print for `rev`
    /// (`rev-parse --verify --quiet --short[=<n>] <rev>`): long enough to be
    /// unique in this repository, and at least `length` hex digits when
    /// given (git's default follows `core.abbrev`). `None` when `rev` does
    /// not resolve (exit 1).
    ///
    /// # Errors
    /// A refused rev, or a `length` below 4.
    pub fn short_sha(
        &self,
        rev: &str,
        length: Option<usize>,
    ) -> Result<Option<String>, GitFailure> {
        self.exec(short_sha(rev, length)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::GitFailureKind;
    use crate::soft::SoftResult;
    use command_seam::EnvMode;
    use command_seam::testing::{FakeRunner, key_of};
    use std::sync::Arc;

    const SHA_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const SHA_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    fn git(answers: &[(&str, CommandResult)]) -> (Git, Arc<FakeRunner>) {
        let mut runner = FakeRunner::new();
        for (key, result) in answers {
            runner = runner.answer(key, result.clone());
        }
        let runner = Arc::new(runner);
        (Git::new("/r").with_runner(runner.clone()), runner)
    }

    /// A client whose every call answers `result`.
    fn answering(result: CommandResult) -> (Git, Arc<FakeRunner>) {
        let runner = Arc::new(FakeRunner::from_fn(move |_, _| Some(result.clone())));
        (Git::new("/r").with_runner(runner.clone()), runner)
    }

    fn ok(stdout: &str) -> CommandResult {
        CommandResult::exited(0).stdout(stdout)
    }

    fn keys(r: &FakeRunner) -> Vec<String> {
        r.calls().iter().map(|c| key_of(&c.args)).collect()
    }

    const PLAIN: &str = "diff --no-color --no-ext-diff --no-textconv --src-prefix=a/ \
                         --dst-prefix=b/ --no-relative --submodule=short --inter-hunk-context=0";

    #[test]
    fn show_at_rev_reads_128_as_none_and_keeps_the_text() {
        let (g, r) = git(&[
            ("show origin/main:docs/x.md --", ok("content\n")),
            (
                "show HEAD:gone.md --",
                CommandResult::exited(128).stderr("fatal: path 'gone.md' does not exist\n"),
            ),
            ("show HEAD:empty.md --", ok("")),
        ]);
        assert_eq!(
            g.show_at_rev("origin/main", "docs/x.md")
                .unwrap()
                .as_deref(),
            Some("content\n")
        );
        assert_eq!(g.show_at_rev("HEAD", "gone.md").unwrap(), None);
        assert_eq!(
            g.show_at_rev("HEAD", "empty.md").unwrap().as_deref(),
            Some("")
        );
        assert_eq!(g.show_at_rev_checked("HEAD", "empty.md").unwrap(), "");
        let err = g.show_at_rev_checked("HEAD", "gone.md").unwrap_err();
        assert_eq!(err.exit_code(), Some(128));
        assert_eq!(r.calls()[0].opts.cwd.as_deref(), Some("/r".as_ref()));
        for err in [
            g.show_at_rev("-x", "a.md").unwrap_err(),
            g.show_at_rev_checked("-x", "a.md").unwrap_err(),
        ] {
            assert_eq!(err.kind(), GitFailureKind::Refused);
        }
    }

    #[test]
    fn merge_base_reads_1_as_none_unless_git_could_not_read() {
        let (g, r) = git(&[
            ("merge-base main topic", ok(&format!("{SHA_A}\n"))),
            ("merge-base main other", CommandResult::exited(1)),
            (
                "merge-base main warned",
                CommandResult::exited(1).stderr("warning: refname 'warned' is ambiguous.\n"),
            ),
            (
                "merge-base main broken",
                CommandResult::exited(1).stderr("error: Could not read 1234\n"),
            ),
            (
                "merge-base main nope",
                CommandResult::exited(128).stderr("fatal: Not a valid object name nope\n"),
            ),
        ]);
        assert_eq!(
            g.merge_base("main", "topic").unwrap().as_deref(),
            Some(SHA_A)
        );
        assert_eq!(g.merge_base("main", "other").unwrap(), None);
        assert_eq!(g.merge_base("main", "warned").unwrap(), None);
        let broken = g.merge_base("main", "broken").unwrap_err();
        assert_eq!(broken.exit_code(), Some(1));
        assert_eq!(
            g.merge_base("main", "nope").unwrap_err().exit_code(),
            Some(128)
        );
        let EnvMode::Extend(env) = &r.calls()[0].opts.env else {
            panic!("merge-base sets LC_ALL")
        };
        assert_eq!(env.get(OsStr::new("LC_ALL")), Some(&Some("C".into())));
        for (a, b) in [("-x", "main"), ("main", "-x")] {
            assert_eq!(
                g.merge_base(a, b).unwrap_err().kind(),
                GitFailureKind::Refused
            );
        }
    }

    #[test]
    fn log_subject_trims_only_trailing_newlines() {
        let (g, _) = git(&[
            (
                "log --no-show-signature -1 --format=%s HEAD --",
                ok("  indented subject\n\n"),
            ),
            ("log --no-show-signature -1 --format=%s empty --", ok("\n")),
            (
                "log --no-show-signature -1 --format=%s nope --",
                CommandResult::exited(128),
            ),
        ]);
        assert_eq!(
            g.log_subject("HEAD").unwrap().as_deref(),
            Some("  indented subject")
        );
        assert_eq!(g.log_subject("empty").unwrap(), None);
        assert_eq!(g.log_subject("nope").unwrap(), None);
        assert_eq!(
            g.log_subject("-x").unwrap_err().kind(),
            GitFailureKind::Refused
        );
    }

    #[test]
    fn diff_name_only_takes_its_range_as_tokens_and_ends_it_with_dashes() {
        let (g, r) = answering(ok("a b.md\0docs/c.md\0"));
        assert_eq!(
            g.diff_name_only(&DiffNameOnlyOptions::new()).unwrap(),
            [PathBuf::from("a b.md"), PathBuf::from("docs/c.md")]
        );
        g.diff_name_only(&DiffNameOnlyOptions::new().range_args(["origin/main", "HEAD"]))
            .unwrap();
        g.diff_name_only(&DiffNameOnlyOptions::new().range_args(["origin/main...HEAD"]))
            .unwrap();
        g.diff_name_only(
            &DiffNameOnlyOptions::new()
                .cached(true)
                .diff_filter("ACMR")
                .paths(["docs"]),
        )
        .unwrap();
        assert_eq!(
            keys(&r),
            [
                "diff --name-only -z --find-renames",
                "diff --name-only -z --find-renames origin/main HEAD --",
                "diff --name-only -z --find-renames origin/main...HEAD --",
                "diff --name-only -z --cached --diff-filter=ACMR --find-renames -- docs",
            ]
        );
        for tokens in [vec!["--output=FILE"], vec!["main", "-x"]] {
            let err = g
                .diff_name_only(&DiffNameOnlyOptions::new().range_args(tokens))
                .unwrap_err();
            assert_eq!(err.kind(), GitFailureKind::Refused);
        }
        assert_eq!(r.calls().len(), 4);
    }

    #[test]
    fn diff_stat_returns_stdout_verbatim() {
        let stat = " a.ts | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)\n";
        let (g, r) = answering(ok(stat));
        let got = g
            .diff_stat(&DiffStatOptions::new().range_args(["origin/x", "HEAD"]))
            .unwrap();
        assert_eq!(got, stat);
        g.diff_stat(&DiffStatOptions::new().paths(["src"])).unwrap();
        g.diff_stat(&DiffStatOptions::new()).unwrap();
        assert_eq!(
            keys(&r),
            [
                "diff --stat origin/x HEAD --",
                "diff --stat -- src",
                "diff --stat"
            ]
        );
        let err = g
            .diff_stat(&DiffStatOptions::new().range_args(["HEAD", "--output=FILE"]))
            .unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Refused);
    }

    #[test]
    fn diff_check_reports_findings_as_a_result() {
        let found = "a.ts:1: trailing whitespace.\n";
        let (g, r) = git(&[
            (
                "diff --check -- a.ts",
                CommandResult::exited(2).stdout(found),
            ),
            ("diff --check", ok("")),
            (
                "diff --check -- b.ts",
                CommandResult::exited(1).stdout(found),
            ),
            ("diff --check -- c.ts", CommandResult::exited(128)),
        ]);
        let got = g
            .diff_check(&DiffCheckOptions::new().paths(["a.ts"]))
            .unwrap();
        assert!(!got.ok);
        assert_eq!(got.output, found);
        let clean = g.diff_check(&DiffCheckOptions::new()).unwrap();
        assert!(clean.ok && clean.output.is_empty());
        assert!(
            !g.diff_check(&DiffCheckOptions::new().paths(["b.ts"]))
                .unwrap()
                .ok
        );
        assert_eq!(
            g.diff_check(&DiffCheckOptions::new().paths(["c.ts"]))
                .unwrap_err()
                .exit_code(),
            Some(128)
        );
        assert_eq!(key_of(&r.calls()[0].args), "diff --check -- a.ts");
    }

    #[test]
    fn diff_name_status_argv_pins_what_it_is_asked_to() {
        let (g, r) = answering(ok(""));
        g.diff_name_status(
            &DiffNameStatusOptions::new()
                .cached(true)
                .no_renames(true)
                .range("origin/main..HEAD")
                .paths(["docs"]),
        )
        .unwrap();
        g.diff_name_status(&DiffNameStatusOptions::new().range("docs"))
            .unwrap();
        g.diff_name_status(&DiffNameStatusOptions::new()).unwrap();
        g.diff_name_status(
            &DiffNameStatusOptions::new()
                .rename_threshold(60)
                .ignore_submodules(DiffIgnoreSubmodules::All)
                .range("a..b"),
        )
        .unwrap();
        g.diff_name_status(
            &DiffNameStatusOptions::new()
                .no_renames(true)
                .ignore_submodules(DiffIgnoreSubmodules::Dirty),
        )
        .unwrap();
        let base = "diff --no-color --no-relative --name-status -z";
        assert_eq!(
            keys(&r),
            [
                format!("{base} --cached --no-renames origin/main..HEAD -- docs"),
                format!("{base} --find-renames docs --"),
                format!("{base} --find-renames"),
                format!("{base} --find-renames=60% --ignore-submodules=all a..b --"),
                format!("{base} --no-renames --ignore-submodules=dirty"),
            ]
        );
        for opts in [
            DiffNameStatusOptions::new().range("--output=FILE"),
            DiffNameStatusOptions::new().rename_threshold(101),
            DiffNameStatusOptions::new()
                .rename_threshold(50)
                .no_renames(true),
        ] {
            assert_eq!(
                g.diff_name_status(&opts).unwrap_err().kind(),
                GitFailureKind::Refused
            );
        }
        assert_eq!(r.calls().len(), 5);
    }

    #[test]
    fn diff_name_status_keeps_the_token_the_destination_and_from() {
        let out = [
            "M",
            "docs/kept.md",
            "R100",
            "docs/a.md",
            "docs/renamed.md",
            "A",
            "new.txt",
            "C075",
            "src/orig.ts",
            "src/copy.ts",
            "D",
            "gone.md",
            "U",
            "both.md",
            "T",
            "link",
            "X",
            "odd",
        ]
        .join("\0")
            + "\0";
        let (g, _) = answering(ok(&out));
        let rows = g.diff_name_status(&DiffNameStatusOptions::new()).unwrap();
        let shape: Vec<(&str, &str, Option<&str>)> = rows
            .iter()
            .map(|e| {
                (
                    e.status.as_str(),
                    e.path.to_str().unwrap(),
                    e.from.as_deref().map(|p| p.to_str().unwrap()),
                )
            })
            .collect();
        assert_eq!(
            shape,
            [
                ("M", "docs/kept.md", None),
                ("R100", "docs/renamed.md", Some("docs/a.md")),
                ("A", "new.txt", None),
                ("C075", "src/copy.ts", Some("src/orig.ts")),
                ("D", "gone.md", None),
                ("U", "both.md", None),
                ("T", "link", None),
                ("X", "odd", None),
            ]
        );
        let kinds: Vec<DiffEntryKind> = rows.iter().map(DiffEntry::kind).collect();
        assert_eq!(
            kinds,
            [
                DiffEntryKind::Modified,
                DiffEntryKind::Renamed,
                DiffEntryKind::Added,
                DiffEntryKind::Copied,
                DiffEntryKind::Deleted,
                DiffEntryKind::Unmerged,
                DiffEntryKind::TypeChanged,
                DiffEntryKind::Other('X'),
            ]
        );
        let scores: Vec<Option<u8>> = rows.iter().map(DiffEntry::score).collect();
        assert_eq!(
            scores,
            [None, Some(100), None, Some(75), None, None, None, None]
        );
    }

    #[test]
    fn a_truncated_trailing_record_is_dropped() {
        for (out, want) in [
            ("M\0a.md\0D\0", 1),
            ("R100\0old.md\0", 0),
            ("M\0a.md\0R100\0old.md\0", 1),
            ("", 0),
        ] {
            let (g, _) = answering(ok(out));
            let rows = g.diff_name_status(&DiffNameStatusOptions::new()).unwrap();
            assert_eq!(rows.len(), want, "{out:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_path_that_is_not_utf8_keeps_its_bytes() {
        use std::os::unix::ffi::OsStrExt;
        let (g, _) = answering(CommandResult::exited(0).stdout(b"M\0caf\xe9.md\0".to_vec()));
        let rows = g.diff_name_status(&DiffNameStatusOptions::new()).unwrap();
        assert_eq!(rows[0].path.as_os_str().as_bytes(), b"caf\xe9.md");
    }

    #[test]
    fn diff_text_pins_the_patch_and_removes_git_diff_opts() {
        let (g, r) = answering(ok("@@ -1 +1 @@\n"));
        assert_eq!(
            g.diff_text(Some("HEAD"), &DiffTextOptions::new()).unwrap(),
            "@@ -1 +1 @@\n"
        );
        g.diff_text(None, &DiffTextOptions::new()).unwrap();
        g.diff_text(
            Some("HEAD"),
            &DiffTextOptions::new()
                .staged(true)
                .binary(true)
                .find_renames(true)
                .context(0)
                .paths(["img.png"]),
        )
        .unwrap();
        g.diff_text(None, &DiffTextOptions::new().paths(["a", "b"]))
            .unwrap();
        assert_eq!(
            keys(&r),
            [
                format!("{PLAIN} --unified=3 HEAD --"),
                format!("{PLAIN} --unified=3"),
                format!("{PLAIN} --unified=0 --cached --binary -M HEAD -- img.png"),
                format!("{PLAIN} --unified=3 -- a b"),
            ]
        );
        let EnvMode::Extend(env) = &r.calls()[0].opts.env else {
            panic!("diff_text removes GIT_DIFF_OPTS")
        };
        assert_eq!(env.get(OsStr::new("GIT_DIFF_OPTS")), Some(&None));
        assert_eq!(
            g.diff_text(Some("-x"), &DiffTextOptions::new())
                .unwrap_err()
                .kind(),
            GitFailureKind::Refused
        );
    }

    #[test]
    fn diff_text_fails_on_a_failure() {
        let (g, _) = answering(CommandResult::exited(128).stderr("boom"));
        let err = g
            .diff_text(Some("HEAD"), &DiffTextOptions::new())
            .unwrap_err();
        assert_eq!(err.exit_code(), Some(128));
    }

    #[test]
    fn diff_added_file_reads_exit_1_with_output_as_the_answer() {
        let (g, r) = git(&[
            (
                &format!("{PLAIN} --unified=3 --no-index -- /dev/null src/new.ts"),
                CommandResult::exited(1).stdout("+++ b/src/new.ts\n"),
            ),
            (
                &format!("{PLAIN} --unified=0 --no-index -- /dev/null same.ts"),
                ok(""),
            ),
            (
                &format!("{PLAIN} --unified=3 --no-index -- /dev/null missing.ts"),
                CommandResult::exited(1).stderr("error: Could not access 'missing.ts'\n"),
            ),
            (
                &format!("{PLAIN} --unified=3 --no-index -- /dev/null usage.ts"),
                CommandResult::exited(2).stdout("x"),
            ),
        ]);
        assert!(
            g.diff_added_file("src/new.ts", None)
                .unwrap()
                .contains("+++ b/src/new.ts")
        );
        assert_eq!(g.diff_added_file("same.ts", Some(0)).unwrap(), "");
        let missing = g.diff_added_file("missing.ts", None).unwrap_err();
        assert_eq!(missing.exit_code(), Some(1));
        assert_eq!(missing.kind(), GitFailureKind::Exit);
        assert_eq!(
            g.diff_added_file("usage.ts", None).unwrap_err().exit_code(),
            Some(2)
        );
        let EnvMode::Extend(env) = &r.calls()[0].opts.env else {
            panic!("diff_added_file removes GIT_DIFF_OPTS")
        };
        assert_eq!(env.get(OsStr::new("GIT_DIFF_OPTS")), Some(&None));
    }

    #[test]
    fn log_emits_flags_then_revs_then_not_then_paths() {
        let (g, r) = answering(ok(""));
        g.log(
            &LogOptions::new()
                .format("%H")
                .max_count(32)
                .no_merges(true)
                .reverse(true)
                .rev("task/x")
                .not_refs(["main", "origin/main"]),
        )
        .unwrap();
        g.log(
            &LogOptions::new()
                .format("format:%x1e%H%x1f%s")
                .no_renames(true)
                .name_status(true)
                .numstat(true)
                .relative(true)
                .range("origin/main..HEAD")
                .paths(["."]),
        )
        .unwrap();
        g.log(&LogOptions::new()).unwrap();
        g.log_oneline(&LogOptions::new().max_count(5).range("a..b"))
            .unwrap();
        g.log(&LogOptions::new().patch(true).relative(true).rev("HEAD"))
            .unwrap();
        g.log(&LogOptions::new().patch(true).context(1)).unwrap();
        let calls = keys(&r);
        assert_eq!(
            calls[..4],
            [
                "log --no-show-signature --format=%H --max-count=32 --no-merges --reverse task/x --not main \
                 origin/main --",
                "log --no-show-signature --format=format:%x1e%H%x1f%s --no-renames --name-status --numstat \
                 --relative origin/main..HEAD -- .",
                "log --no-show-signature",
                "log --no-show-signature '--format=tformat:%h %s' --max-count=5 a..b --",
            ]
        );
        assert!(calls[4].starts_with("log --no-show-signature --relative --patch --no-color"));
        assert!(!calls[4].contains("--no-relative"));
        assert!(calls[4].ends_with("--unified=3 HEAD --"));
        assert!(calls[5].contains("--no-relative"));
        assert!(calls[5].ends_with("--unified=1"));
        for opts in [LogOptions::new().context(2), LogOptions::new().rev("-x")] {
            assert_eq!(g.log(&opts).unwrap_err().kind(), GitFailureKind::Refused);
        }
        for opts in [
            LogOptions::new().format("%H"),
            LogOptions::new().numstat(true),
            LogOptions::new().name_status(true),
            LogOptions::new().patch(true),
            LogOptions::new().context(1),
            LogOptions::new().relative(true),
        ] {
            assert_eq!(
                g.log_oneline(&opts).unwrap_err().kind(),
                GitFailureKind::Refused
            );
        }
        assert_eq!(r.calls().len(), 6);
    }

    #[test]
    fn log_emits_not_refs_and_not_ref_sets_after_a_single_not() {
        let (g, r) = answering(ok(""));
        g.log(
            &LogOptions::new()
                .rev("HEAD")
                .not_refs(["main"])
                .not_ref_sets(
                    RefSets::new()
                        .all_remotes()
                        .branches_matching("feature")
                        .glob("refs/notes/*"),
                )
                .paths(["."]),
        )
        .unwrap();
        g.log(
            &LogOptions::new()
                .rev("HEAD")
                .not_ref_sets(RefSets::new().remotes_matching("origin/*")),
        )
        .unwrap();
        g.log(&LogOptions::new().rev("HEAD").not_ref_sets(RefSets::new()))
            .unwrap();
        g.log(
            &LogOptions::new().not_ref_sets(
                RefSets::new()
                    .all_tags()
                    .all_branches()
                    .tags_matching("v*")
                    .glob("a")
                    .glob("b"),
            ),
        )
        .unwrap();
        assert_eq!(
            keys(&r),
            [
                "log --no-show-signature HEAD --not main --remotes --branches=feature '--glob=refs/notes/*' -- .",
                "log --no-show-signature HEAD --not '--remotes=origin/*' --",
                "log --no-show-signature HEAD --",
                "log --no-show-signature --not --branches '--tags=v*' --glob=a --glob=b --",
            ]
        );
    }

    #[test]
    fn log_refuses_an_empty_pattern_and_an_option_like_rev() {
        let (g, r) = answering(ok(""));
        let err = g
            .log(&LogOptions::new().not_ref_sets(RefSets::new().remotes_matching("")))
            .unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Refused);
        assert_eq!(
            err.message(),
            "typed-git: log: not_ref_sets.remotes is empty"
        );
        for opts in [
            LogOptions::new().not_ref_sets(RefSets::new().glob("refs/x/*").glob("")),
            LogOptions::new().rev("--output=FILE"),
            LogOptions::new().range("-x"),
            LogOptions::new()
                .rev("main")
                .not_refs(["origin/main", "-x"]),
        ] {
            assert_eq!(g.log(&opts).unwrap_err().kind(), GitFailureKind::Refused);
        }
        assert!(r.calls().is_empty());
    }

    #[test]
    fn positive_ref_sets_come_after_rev_and_range_and_before_the_one_not() {
        let (g, r) = answering(ok("0\n"));
        g.rev_list_count(
            &RevSelection::new()
                .rev("HEAD")
                .ref_sets(RefSets::new().all_branches())
                .not_ref_sets(RefSets::new().all_remotes()),
        )
        .unwrap();
        g.rev_list_count(
            &RevSelection::new()
                .ref_sets(RefSets::new().tags_matching("v1").glob("refs/x/*"))
                .not_refs(["a"]),
        )
        .unwrap();
        g.log(
            &LogOptions::new()
                .range("a..b")
                .ref_sets(RefSets::new().remotes_matching("origin"))
                .paths(["p"]),
        )
        .unwrap();
        assert_eq!(
            keys(&r),
            [
                "rev-list --count HEAD --branches --not --remotes --",
                "rev-list --count --tags=v1 '--glob=refs/x/*' --not a --",
                "log --no-show-signature a..b --remotes=origin -- p",
            ]
        );
    }

    #[test]
    fn rev_list_count_needs_a_starting_point_and_reads_digits_only() {
        let (g, r) = answering(ok("0\n"));
        for sel in [
            RevSelection::new(),
            RevSelection::new().ref_sets(RefSets::new()),
            RevSelection::new().not_refs(["a"]),
            RevSelection::new().ref_sets(RefSets::new().glob("")),
        ] {
            assert_eq!(
                g.rev_list_count(&sel).unwrap_err().kind(),
                GitFailureKind::Refused
            );
        }
        assert!(r.calls().is_empty());
        assert_eq!(
            g.log(&LogOptions::new().ref_sets(RefSets::new().branches_matching("")))
                .unwrap_err()
                .message(),
            "typed-git: log: ref_sets.branches is empty"
        );
        for stdout in ["1e3\n", "0x10\n", "+5\n", "\n", "-1\n"] {
            let (g, _) = answering(ok(stdout));
            assert!(
                g.rev_list_count(&RevSelection::new().rev("HEAD")).is_err(),
                "{stdout:?}"
            );
        }
        let (g, _) = answering(ok("12\n"));
        assert_eq!(
            g.rev_list_count(&RevSelection::new().rev("HEAD")).unwrap(),
            12
        );
    }

    #[test]
    fn diff_no_index_argv_and_what_it_refuses() {
        let (g, r) = answering(ok(""));
        g.diff_no_index(
            "-x",
            "b",
            &DiffNoIndexOptions::new()
                .context(1)
                .binary(true)
                .find_renames(true),
        )
        .unwrap();
        g.diff_no_index("a", "./-", &DiffNoIndexOptions::new().numstat(true))
            .unwrap();
        g.diff_no_index("a", "b", &DiffNoIndexOptions::new().stat(true))
            .unwrap();
        let pinned = "--no-color --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/ \
                      --no-relative --submodule=short --inter-hunk-context=0";
        assert_eq!(
            keys(&r),
            [
                format!("diff {pinned} --unified=1 --binary -M --no-index -- -x b"),
                format!("diff {pinned} --numstat --no-index -- a ./-"),
                format!("diff {pinned} --stat --no-index -- a b"),
            ]
        );
        let call = &r.calls()[0];
        let command_seam::EnvMode::Extend(env) = &call.opts.env else {
            panic!("expected Extend")
        };
        assert!(env.iter().any(|(k, v)| k == "GIT_DIFF_OPTS" && v.is_none()));
        assert!(
            env.iter()
                .any(|(k, v)| k == "LC_ALL" && v.as_deref() == Some("C".as_ref()))
        );

        for (a, b, opts) in [
            ("-", "b", DiffNoIndexOptions::new()),
            ("a", "-", DiffNoIndexOptions::new()),
            ("a", "b", DiffNoIndexOptions::new().stat(true).numstat(true)),
            ("a", "b", DiffNoIndexOptions::new().stat(true).context(1)),
            (
                "a",
                "b",
                DiffNoIndexOptions::new().numstat(true).binary(true),
            ),
        ] {
            assert_eq!(
                g.diff_no_index(a, b, &opts).unwrap_err().kind(),
                GitFailureKind::Refused
            );
        }
        assert_eq!(r.calls().len(), 3);
    }

    #[test]
    fn diff_no_index_reads_exit_1_as_a_difference_unless_git_says_error() {
        let (g, _) = answering(CommandResult::exited(1).stdout("diff --git a/x b/y\n"));
        assert_eq!(
            g.diff_no_index("x", "y", &DiffNoIndexOptions::new())
                .unwrap(),
            "diff --git a/x b/y\n"
        );
        for result in [
            CommandResult::exited(1).stderr("error: Could not access 'nope'\n"),
            CommandResult::exited(1)
                .stdout("diff --git a/x b/y\n")
                .stderr("error: Could not access 'd/f'\n"),
            CommandResult::exited(129).stderr("usage: git diff --no-index\n"),
        ] {
            let (g, _) = answering(result);
            assert_eq!(
                g.diff_no_index("x", "y", &DiffNoIndexOptions::new())
                    .unwrap_err()
                    .kind(),
                GitFailureKind::Exit
            );
        }
    }

    #[test]
    fn log_is_verbatim_and_log_lines_splits_it() {
        let raw = "\u{1e}abc\u{1f}2020-01-01\u{1f}subject\u{1f}body\nline two\n\n";
        let (g, _) = answering(ok(raw));
        assert_eq!(
            g.log(&LogOptions::new().format("format:%x1e%H")).unwrap(),
            raw
        );
        let (g, r) = answering(ok("abc\n\ndef\n"));
        assert_eq!(
            g.log_lines(&LogOptions::new().format("%H").max_count(2))
                .unwrap(),
            ["abc", "def"]
        );
        assert_eq!(
            keys(&r),
            ["log --no-show-signature --format=%H --max-count=2"]
        );
        let (g, _) = answering(CommandResult::exited(128));
        assert!(g.log(&LogOptions::new()).is_err());
        assert!(g.log_lines(&LogOptions::new()).soft().unwrap().is_empty());
    }

    #[test]
    fn diff_tree_shares_the_name_status_parser() {
        let out = ["R100", "old.md", "new.md", "A", "added.md"].join("\0") + "\0";
        let (g, r) = answering(ok(&out));
        let rows = g.diff_tree("HEAD", &DiffTreeOptions::new()).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].status, "R100");
        assert_eq!(rows[0].path, PathBuf::from("new.md"));
        assert_eq!(rows[0].from, Some(PathBuf::from("old.md")));
        assert_eq!(rows[1].from, None);
        g.diff_tree(
            "HEAD",
            &DiffTreeOptions::new()
                .root(true)
                .no_renames(true)
                .find_renames(true)
                .paths(["docs"]),
        )
        .unwrap();
        assert_eq!(
            keys(&r),
            [
                "diff-tree -r --no-commit-id --name-status -z HEAD --",
                "diff-tree -r --no-commit-id --root --no-renames -M --name-status -z HEAD -- docs",
            ]
        );
        assert_eq!(
            g.diff_tree("-x", &DiffTreeOptions::new())
                .unwrap_err()
                .kind(),
            GitFailureKind::Refused
        );
    }

    #[test]
    fn diff_tree_numstat_reads_dash_as_none_and_keeps_a_tab_in_a_path() {
        let (g, r) = answering(ok(
            "3\t1\tdocs/a b.md\0-\t-\timg/x.png\x001\t0\ta\tb.txt\0junk\0",
        ));
        let rows = g
            .diff_tree_numstat(
                "HEAD",
                &DiffTreeOptions::new()
                    .root(true)
                    .no_renames(true)
                    .find_renames(true),
            )
            .unwrap();
        let shape: Vec<(&str, Option<u64>, Option<u64>)> = rows
            .iter()
            .map(|e| (e.path.to_str().unwrap(), e.lines_added, e.lines_deleted))
            .collect();
        assert_eq!(
            shape,
            [
                ("docs/a b.md", Some(3), Some(1)),
                ("img/x.png", None, None),
                ("a\tb.txt", Some(1), Some(0)),
            ]
        );
        // `find_renames` is diff_tree's only.
        assert_eq!(
            keys(&r),
            ["diff-tree -r --no-commit-id --root --no-renames --numstat -z HEAD --"]
        );
        let (g, _) = answering(ok("x\t1\ta.md\0"));
        assert_eq!(
            g.diff_tree_numstat("HEAD", &DiffTreeOptions::new())
                .unwrap_err()
                .kind(),
            GitFailureKind::Exit
        );
    }

    #[test]
    fn grep_orders_its_flags_and_reads_exit_1_as_no_matches() {
        let (g, r) = git(&[
            ("grep -e TODO", ok("docs/b.md:1:TODO here\n")),
            (
                "grep -n -E --no-color -e 'TODO|FIXME' -- docs",
                ok("docs/b.md:1:TODO\n"),
            ),
            ("grep -e -foo", CommandResult::exited(1)),
            ("grep -e x", CommandResult::exited(128)),
            ("grep -e y", CommandResult::exited(129)),
        ]);
        assert_eq!(
            g.grep("TODO", &GrepOptions::new()).unwrap(),
            ["docs/b.md:1:TODO here"]
        );
        g.grep(
            "TODO|FIXME",
            &GrepOptions::new()
                .line_number(true)
                .extended_regexp(true)
                .no_color(true)
                .paths(["docs"]),
        )
        .unwrap();
        assert!(g.grep("-foo", &GrepOptions::new()).unwrap().is_empty());
        assert_eq!(
            g.grep("x", &GrepOptions::new()).unwrap_err().exit_code(),
            Some(128)
        );
        assert_eq!(
            g.grep("y", &GrepOptions::new()).unwrap_err().exit_code(),
            Some(129)
        );
        assert_eq!(
            key_of(&r.calls()[1].args),
            "grep -n -E --no-color -e 'TODO|FIXME' -- docs"
        );
    }

    #[test]
    fn is_ancestor_reads_the_exit_code() {
        let (g, r) = git(&[
            ("merge-base --is-ancestor main task/x", ok("")),
            (
                "merge-base --is-ancestor task/x main",
                CommandResult::exited(1),
            ),
            (
                "merge-base --is-ancestor nope main",
                CommandResult::exited(128),
            ),
        ]);
        assert!(g.is_ancestor("main", "task/x").unwrap());
        assert!(!g.is_ancestor("task/x", "main").unwrap());
        assert_eq!(
            g.is_ancestor("nope", "main").unwrap_err().exit_code(),
            Some(128)
        );
        assert_eq!(r.calls().len(), 3);
        for (a, b) in [("-x", "main"), ("main", "-x")] {
            assert_eq!(
                g.is_ancestor(a, b).unwrap_err().kind(),
                GitFailureKind::Refused
            );
        }
    }

    #[test]
    fn ahead_behind_gets_the_field_order_right() {
        let (g, r) = answering(ok("1\t2\n"));
        assert_eq!(
            g.ahead_behind("main", "task/x").unwrap(),
            AheadBehind {
                behind: 1,
                ahead: 2
            }
        );
        assert_eq!(keys(&r), ["rev-list --left-right --count main...task/x --"]);
        for out in ["garbage\n", "", "1\n", "1\t\n", "\t1\t2\n", "-1\t2\n"] {
            let (g, _) = answering(ok(out));
            assert_eq!(
                g.ahead_behind("main", "HEAD").unwrap_err().kind(),
                GitFailureKind::Exit,
                "{out:?}"
            );
        }
        let (g, _) = answering(ok("3 4 trailing"));
        assert_eq!(
            g.ahead_behind("a", "b").unwrap(),
            AheadBehind {
                behind: 3,
                ahead: 4
            }
        );
        for (base, tip) in [("main", "-x"), ("-x", "main")] {
            assert_eq!(
                g.ahead_behind(base, tip).unwrap_err().kind(),
                GitFailureKind::Refused
            );
        }
        // Both refused: the tip is named, as the twin checks it first.
        assert!(
            g.ahead_behind("-a", "-b")
                .unwrap_err()
                .message()
                .contains("tip must not")
        );
    }

    #[test]
    fn cherry_reads_plus_and_minus_lines() {
        let (g, r) = git(&[
            ("cherry main task/x", ok(&format!("- {SHA_A}\n+ {SHA_B}\n"))),
            ("cherry main", ok("")),
        ]);
        let rows = g.cherry("main", Some("task/x")).unwrap();
        assert_eq!(
            rows,
            [
                CherryEntry {
                    sha: SHA_A.into(),
                    equivalent: true
                },
                CherryEntry {
                    sha: SHA_B.into(),
                    equivalent: false
                },
            ]
        );
        assert!(g.cherry("main", None).unwrap().is_empty());
        assert_eq!(keys(&r), ["cherry main task/x", "cherry main"]);
        let sha256 = "c".repeat(64);
        let (g, _) = answering(ok(&format!("+ {sha256}\n")));
        assert_eq!(g.cherry("m", Some("h")).unwrap()[0].sha, sha256);
        for (upstream, head) in [("-x", None), ("main", Some("-x"))] {
            assert_eq!(
                g.cherry(upstream, head).unwrap_err().kind(),
                GitFailureKind::Refused
            );
        }
    }

    #[test]
    fn cherry_fails_on_a_line_it_cannot_read() {
        let a = "a".repeat(40);
        for out in [
            "garbage\n".to_string(),
            format!("? {a}\n"),
            format!("- {}\n", "a".repeat(39)),
            format!("-{a}\n"),
            format!("- {}\n", "A".repeat(40)),
            format!("- {a}\r\n"),
        ] {
            let (g, _) = answering(ok(&out));
            assert_eq!(
                g.cherry("m", Some("h")).unwrap_err().kind(),
                GitFailureKind::Exit,
                "{out:?}"
            );
        }
        let (g, _) = answering(CommandResult::exited(128).stderr("fatal: unknown commit"));
        assert!(g.cherry("m", Some("h")).is_err());
        assert!(g.cherry("m", Some("h")).soft().unwrap().is_empty());
    }

    #[test]
    fn commit_paths_reads_nul_fields_without_trimming() {
        let (g, r) = answering(ok(" lead.md\0docs/a.md\0trail \0"));
        assert_eq!(
            g.commit_paths("HEAD").unwrap(),
            [
                PathBuf::from(" lead.md"),
                PathBuf::from("docs/a.md"),
                PathBuf::from("trail ")
            ]
        );
        assert_eq!(
            keys(&r),
            [
                "diff-tree -r -z --no-commit-id --root --no-renames --ignore-submodules=none --name-only HEAD --"
            ]
        );
        assert_eq!(
            g.commit_paths("-x").unwrap_err().kind(),
            GitFailureKind::Refused
        );
    }

    #[test]
    fn short_sha_trims_and_answers_none_for_an_unknown_rev() {
        let (g, r) = answering(ok("abc1234\n"));
        assert_eq!(
            g.short_sha(SHA_A, None).unwrap().as_deref(),
            Some("abc1234")
        );
        g.short_sha("HEAD", Some(12)).unwrap();
        assert_eq!(
            keys(&r),
            [
                format!("rev-parse --verify --quiet --short {SHA_A}"),
                "rev-parse --verify --quiet --short=12 HEAD".to_string(),
            ]
        );
        let (g, _) = answering(CommandResult::exited(1));
        assert_eq!(g.short_sha("nope", None).unwrap(), None);
        let (g, _) = answering(ok("\n"));
        assert_eq!(g.short_sha("HEAD", None).unwrap(), None);
        assert_eq!(
            g.short_sha("-x", None).unwrap_err().kind(),
            GitFailureKind::Refused
        );
        assert_eq!(
            g.short_sha("HEAD", Some(3)).unwrap_err().kind(),
            GitFailureKind::Refused
        );
    }

    #[test]
    fn every_verb_without_an_absence_fails_on_any_exit() {
        let (g, _) = answering(CommandResult::exited(128).stderr("fatal: boom\n"));
        assert!(g.diff_name_only(&DiffNameOnlyOptions::new()).is_err());
        assert!(g.diff_stat(&DiffStatOptions::new()).is_err());
        assert!(g.diff_name_status(&DiffNameStatusOptions::new()).is_err());
        assert!(g.log(&LogOptions::new()).is_err());
        assert!(g.diff_tree("HEAD", &DiffTreeOptions::new()).is_err());
        assert!(
            g.diff_tree_numstat("HEAD", &DiffTreeOptions::new())
                .is_err()
        );
        assert!(g.ahead_behind("a", "b").is_err());
        assert!(g.commit_paths("HEAD").is_err());
        assert!(g.short_sha("HEAD", None).is_err());
        assert!(g.show_at_rev_checked("HEAD", "a").is_err());
        assert!(g.merge_base("a", "b").is_err());
    }
}
