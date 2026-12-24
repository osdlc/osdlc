//! Remotes and transport: the configured remotes and their URLs, what a
//! remote holds (`ls-remote`), `fetch`, `push` with its per-ref report,
//! `clone` and `init`, and the remote-tracking setup (`remote add`,
//! `set-head`, `set-branches`).
//!
//! Every verb here that talks to a remote runs under the client's timeout and
//! process group ([`Git::with_timeout`], [`Git::with_process_group`], or per
//! call through [`Git::with_call`]): a fetch that hangs on the network, or an
//! `upload-pack` that never answers, is stopped with everything it started.
//!
//! None of these git commands take revisions, so none ends its arguments
//! with `--`: a refspec, a remote and a pattern are never read as paths. The
//! cache checkout's own `checkout` does take one, and passes `--`.

use std::collections::{HashMap, VecDeque};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;

use crate::failure::GitFailure;
use crate::paths::anchored;
use crate::remote_url::{RemoteCoordinate, parse_remote_url};
use crate::verb::{
    GitVerb, Unreadable, answered, nothing, positional, split_lines, trimmed_lines, trimmed_or_none,
};
use crate::{Git, parse_ref_rows};

// ── shared helpers ──────────────────────────────────────────────────────────

/// `--depth=<n>`, refusing 0: git reads `--depth=0` as "no limit" on some
/// commands and refuses it on others, and the twin refuses anything but a
/// positive integer.
fn depth_arg(method: &str, depth: u32) -> Result<OsString, GitFailure> {
    if depth == 0 {
        return Err(GitFailure::refused(format!(
            "typed-git: {method}: depth must be a positive integer (got 0)"
        )));
    }
    Ok(format!("--depth={depth}").into())
}

/// [`positional`] for a path: refused when it starts with `-`, passed as the
/// platform's bytes otherwise.
fn path_arg(method: &str, param: &str, path: &Path) -> Result<OsString, GitFailure> {
    positional(method, param, &path.to_string_lossy())?;
    Ok(path.as_os_str().to_os_string())
}

/// One `sha<TAB>refname` row, as `ls-remote` and `for-each-ref` print them
/// (the twin's `RemoteRef`).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub struct RefRow {
    /// The object the ref points at.
    pub sha: String,
    /// The full refname, such as `refs/heads/main` or `HEAD` (the twin's
    /// `ref`, a Rust keyword).
    pub refname: String,
}

// ── queries ─────────────────────────────────────────────────────────────────

/// Options for [`Git::ls_remote`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct LsRemoteOptions {
    /// A pattern the refs must match, such as `main` or `refs/tags/v*`.
    pub pattern: Option<String>,
    /// `--heads`: branches only.
    pub heads: bool,
    /// `--tags`: tags only. Set with `heads` to ask for both.
    pub tags: bool,
}

impl LsRemoteOptions {
    /// Every ref the remote has.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Only refs matching `pattern`.
    #[must_use]
    pub fn pattern(mut self, pattern: impl Into<String>) -> Self {
        self.pattern = Some(pattern.into());
        self
    }

    /// `--heads`: branches only.
    #[must_use]
    pub fn heads(mut self, heads: bool) -> Self {
        self.heads = heads;
        self
    }

    /// `--tags`: tags only.
    #[must_use]
    pub fn tags(mut self, tags: bool) -> Self {
        self.tags = tags;
        self
    }
}

/// `ls-remote` rows for a remote (optionally pattern- and kind-filtered).
///
/// `absent: []`: a remote with no matching refs answers with exit 0 and no
/// output, so `[]` means "no refs". An unreachable remote exits 128 and
/// fails.
fn ls_remote(remote: &str, opts: &LsRemoteOptions) -> Result<GitVerb<Vec<RefRow>>, GitFailure> {
    let mut argv = vec![OsString::from("ls-remote")];
    if opts.heads {
        argv.push("--heads".into());
    }
    if opts.tags {
        argv.push("--tags".into());
    }
    argv.push(positional("ls_remote", "remote", remote)?);
    if let Some(pattern) = &opts.pattern {
        argv.push(positional("ls_remote", "pattern", pattern)?);
    }
    // The same sha-TAB-ref rows `for-each-ref` prints, so the same parser.
    Ok(GitVerb::new(argv, &[], |r| {
        Ok(parse_ref_rows(split_lines(&r.stdout_lossy())))
    }))
}

/// Configured remote names (`git remote`).
///
/// `absent: []`: a repository with no remotes is exit 0 with empty stdout.
/// Outside a repository git exits 128, which fails.
fn remotes() -> GitVerb<Vec<String>> {
    GitVerb::new(["remote"], &[], |r| Ok(trimmed_lines(r)))
}

/// Options for [`Git::remote_get_url`] and [`Git::remote_get_urls`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct RemoteGetUrlOptions {
    /// `--push`: the push URL. git falls back to the fetch URL when the
    /// remote sets no `pushurl`.
    pub push: bool,
}

impl RemoteGetUrlOptions {
    /// The fetch URL.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--push`: the push URL.
    #[must_use]
    pub fn push(mut self, push: bool) -> Self {
        self.push = push;
        self
    }
}

/// A remote's fetch URL (`git remote get-url <name>`), or `None` when no
/// remote by that name is configured. With `push`, its push URL.
///
/// `absent: [2]`, measured: git reports an unknown remote as exit 2, not 1
/// or 128. Outside a repository it exits 128, which fails.
fn remote_get_url(
    name: &str,
    opts: &RemoteGetUrlOptions,
) -> Result<GitVerb<Option<String>>, GitFailure> {
    let mut argv = vec![OsString::from("remote"), "get-url".into()];
    if opts.push {
        argv.push("--push".into());
    }
    argv.push(positional("remote_get_url", "name", name)?);
    Ok(GitVerb::new(argv, &[2], |r| Ok(trimmed_or_none(r))))
}

/// Every URL a remote has (`git remote get-url --all <name>`), or `[]` when
/// no remote by that name is configured (exit 2).
fn remote_get_urls(
    name: &str,
    opts: &RemoteGetUrlOptions,
) -> Result<GitVerb<Vec<String>>, GitFailure> {
    let mut argv = vec![OsString::from("remote"), "get-url".into(), "--all".into()];
    if opts.push {
        argv.push("--push".into());
    }
    argv.push(positional("remote_get_urls", "name", name)?);
    Ok(GitVerb::new(argv, &[2], |r| Ok(trimmed_lines(r))))
}

/// The `ref: <name>\tHEAD` row of `ls-remote --symref`, read as the
/// twin's `/^ref: (\S+)\tHEAD$/` reads it.
fn symref_row(line: &str) -> Option<&str> {
    let name = line.strip_prefix("ref: ")?.strip_suffix("\tHEAD")?;
    (!name.is_empty() && !name.chars().any(char::is_whitespace)).then_some(name)
}

/// The branch a remote's HEAD points at, as a full refname such as
/// `refs/heads/main` (`git ls-remote --symref <remote> HEAD`).
///
/// `absent: []`. `None` means the remote answered but names no default
/// branch: an empty repository, or a detached HEAD. An unreachable remote
/// exits 128 and fails.
fn remote_head(remote: &str) -> Result<GitVerb<Option<String>>, GitFailure> {
    Ok(GitVerb::new(
        [
            OsString::from("ls-remote"),
            "--symref".into(),
            positional("remote_head", "remote", remote)?,
            "HEAD".into(),
        ],
        &[],
        |r| {
            // `ref: refs/heads/main<TAB>HEAD`, then the `<sha><TAB>HEAD` row.
            let out = r.stdout_lossy();
            Ok(split_lines(&out)
                .iter()
                .find_map(|line| symref_row(line).map(str::to_string)))
        },
    ))
}

// ── fetch ───────────────────────────────────────────────────────────────────

/// Options for [`Git::fetch`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct FetchOptions {
    /// The refspecs to fetch, in order; none fetches what the remote's
    /// configured fetch lines name.
    pub refspecs: Vec<String>,
    /// `Some(true)`: `--prune`, drop remote-tracking refs the remote no
    /// longer has. `Some(false)`: `--no-prune`, which beats `fetch.prune` and
    /// `remote.<name>.prune` in the repository's config. `None`: neither
    /// flag, so that config decides.
    pub prune: Option<bool>,
    /// `--refmap=<refspec>`: the refspec that maps the refs named on the
    /// command line to the refs they update, in place of the remote's
    /// configured `remote.<name>.fetch` lines. `Some("")` gives `--refmap=`,
    /// an empty map: only the refspecs given are written. Without it, git
    /// also updates every ref a configured fetch line maps a fetched ref to,
    /// forced when the line starts with `+`, even when refspecs are given; a
    /// line such as `+refs/heads/x:refs/heads/x` then overwrites a local
    /// branch. Not on [`FetchManyOptions`]: git ignores `--refmap` with
    /// `--multiple`.
    pub refmap: Option<String>,
    /// `--quiet`: no progress report on stderr.
    pub quiet: bool,
    /// `--no-write-fetch-head`: do not touch `.git/FETCH_HEAD`.
    ///
    /// The flag a fetch running beside other work wants: FETCH_HEAD is one
    /// file per repository, so two concurrent fetches in the same store race
    /// over it.
    pub no_write_fetch_head: bool,
    /// `--depth=<n>`: limit the fetched history to `n` commits from each tip.
    /// 0 is refused.
    pub depth: Option<u32>,
    /// `--no-tags`: fetch no tags beyond those the refspecs name.
    pub no_tags: bool,
}

impl FetchOptions {
    /// The remote's configured refspecs, no flags.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds `refspec` to the refspecs fetched.
    #[must_use]
    pub fn refspec(mut self, refspec: impl Into<String>) -> Self {
        self.refspecs.push(refspec.into());
        self
    }

    /// Adds each of `refspecs` to the refspecs fetched.
    #[must_use]
    pub fn refspecs<I, S>(mut self, refspecs: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.refspecs.extend(refspecs.into_iter().map(Into::into));
        self
    }

    /// `--prune` (`true`) or `--no-prune` (`false`).
    #[must_use]
    pub fn prune(mut self, prune: bool) -> Self {
        self.prune = Some(prune);
        self
    }

    /// `--refmap=<refmap>`; `""` for an empty map.
    #[must_use]
    pub fn refmap(mut self, refmap: impl Into<String>) -> Self {
        self.refmap = Some(refmap.into());
        self
    }

    /// `--quiet`.
    #[must_use]
    pub fn quiet(mut self, quiet: bool) -> Self {
        self.quiet = quiet;
        self
    }

    /// `--no-write-fetch-head`.
    #[must_use]
    pub fn no_write_fetch_head(mut self, no_write_fetch_head: bool) -> Self {
        self.no_write_fetch_head = no_write_fetch_head;
        self
    }

    /// `--depth=<depth>`.
    #[must_use]
    pub fn depth(mut self, depth: u32) -> Self {
        self.depth = Some(depth);
        self
    }

    /// `--no-tags`.
    #[must_use]
    pub fn no_tags(mut self, no_tags: bool) -> Self {
        self.no_tags = no_tags;
        self
    }
}

/// The flags [`fetch`] and [`fetch_many`] share, after `--quiet`.
fn push_fetch_flags(
    argv: &mut Vec<OsString>,
    prune: Option<bool>,
    refmap: Option<&str>,
    no_write_fetch_head: bool,
) {
    match prune {
        Some(true) => argv.push("--prune".into()),
        Some(false) => argv.push("--no-prune".into()),
        None => {}
    }
    if let Some(refmap) = refmap {
        argv.push(format!("--refmap={refmap}").into());
    }
    if no_write_fetch_head {
        argv.push("--no-write-fetch-head".into());
    }
}

/// `git fetch <remote> [refspec…]`.
///
/// `absent: []`: nothing about a failed fetch is an answer.
fn fetch(remote: &str, opts: &FetchOptions) -> Result<GitVerb<()>, GitFailure> {
    let mut argv = vec![OsString::from("fetch")];
    if opts.quiet {
        argv.push("--quiet".into());
    }
    push_fetch_flags(
        &mut argv,
        opts.prune,
        opts.refmap.as_deref(),
        opts.no_write_fetch_head,
    );
    if let Some(depth) = opts.depth {
        argv.push(depth_arg("fetch", depth)?);
    }
    if opts.no_tags {
        argv.push("--no-tags".into());
    }
    argv.push(positional("fetch", "remote", remote)?);
    for spec in &opts.refspecs {
        argv.push(positional("fetch", "refspec", spec)?);
    }
    Ok(GitVerb::new(argv, &[], nothing))
}

/// Options for [`Git::fetch_many`]. No `refmap`: with `--multiple`, git
/// fetches each remote by its configured fetch lines and ignores `--refmap`.
/// No `depth` either, as in the twin.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct FetchManyOptions {
    /// As [`FetchOptions::prune`].
    pub prune: Option<bool>,
    /// `--quiet`.
    pub quiet: bool,
    /// `--no-write-fetch-head`.
    pub no_write_fetch_head: bool,
    /// `--no-tags`.
    pub no_tags: bool,
    /// `--jobs=<n>`: fetch up to `n` remotes at once. `None`: git's own
    /// (`fetch.parallel`, 1 unless set). 0 is refused.
    pub jobs: Option<u32>,
}

impl FetchManyOptions {
    /// No flags.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--prune` (`true`) or `--no-prune` (`false`).
    #[must_use]
    pub fn prune(mut self, prune: bool) -> Self {
        self.prune = Some(prune);
        self
    }

    /// `--quiet`.
    #[must_use]
    pub fn quiet(mut self, quiet: bool) -> Self {
        self.quiet = quiet;
        self
    }

    /// `--no-write-fetch-head`.
    #[must_use]
    pub fn no_write_fetch_head(mut self, no_write_fetch_head: bool) -> Self {
        self.no_write_fetch_head = no_write_fetch_head;
        self
    }

    /// `--no-tags`.
    #[must_use]
    pub fn no_tags(mut self, no_tags: bool) -> Self {
        self.no_tags = no_tags;
        self
    }

    /// `--jobs=<jobs>`.
    #[must_use]
    pub fn jobs(mut self, jobs: u32) -> Self {
        self.jobs = Some(jobs);
        self
    }
}

/// `git fetch --multiple <remote>…`: every remote in one invocation, in
/// parallel with `jobs`. git fetches each remote it can and exits non-zero
/// when any failed, naming it on stderr.
fn fetch_many<S: AsRef<str>>(
    remotes: &[S],
    opts: &FetchManyOptions,
) -> Result<GitVerb<()>, GitFailure> {
    if remotes.is_empty() {
        return Err(GitFailure::refused(
            "typed-git: fetch_many: no remote given".to_string(),
        ));
    }
    let mut argv = vec![OsString::from("fetch"), "--multiple".into()];
    if opts.quiet {
        argv.push("--quiet".into());
    }
    push_fetch_flags(&mut argv, opts.prune, None, opts.no_write_fetch_head);
    if opts.no_tags {
        argv.push("--no-tags".into());
    }
    if let Some(jobs) = opts.jobs {
        if jobs == 0 {
            return Err(GitFailure::refused(
                "typed-git: fetch_many: jobs must be a positive integer (got 0)".to_string(),
            ));
        }
        argv.push(format!("--jobs={jobs}").into());
    }
    for remote in remotes {
        argv.push(positional("fetch_many", "remote", remote.as_ref())?);
    }
    Ok(GitVerb::new(argv, &[], nothing))
}

// ── init and clone ──────────────────────────────────────────────────────────

/// Options for [`Git::init`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct InitOptions {
    /// Where to make the repository; the client's `cwd` when `None`. A
    /// relative path resolves against the `cwd`.
    pub path: Option<PathBuf>,
    /// `--bare`: a store with no working tree.
    pub bare: bool,
    /// `-b`: the initial branch name, rather than git's configured default.
    pub initial_branch: Option<String>,
    /// `--quiet`: no "Initialized empty repository" line.
    pub quiet: bool,
}

impl InitOptions {
    /// A repository in the client's `cwd`, on git's default branch.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Make the repository at `path`.
    #[must_use]
    pub fn path(mut self, path: impl Into<PathBuf>) -> Self {
        self.path = Some(path.into());
        self
    }

    /// `--bare`.
    #[must_use]
    pub fn bare(mut self, bare: bool) -> Self {
        self.bare = bare;
        self
    }

    /// `-b <branch>`.
    #[must_use]
    pub fn initial_branch(mut self, branch: impl Into<String>) -> Self {
        self.initial_branch = Some(branch.into());
        self
    }

    /// `--quiet`.
    #[must_use]
    pub fn quiet(mut self, quiet: bool) -> Self {
        self.quiet = quiet;
        self
    }
}

/// `git init [path]`.
fn init(opts: &InitOptions) -> Result<GitVerb<()>, GitFailure> {
    let mut argv = vec![OsString::from("init")];
    if opts.quiet {
        argv.push("--quiet".into());
    }
    if opts.bare {
        argv.push("--bare".into());
    }
    if let Some(branch) = &opts.initial_branch {
        // The value of `-b`, so git never reads it as an option.
        argv.push("-b".into());
        argv.push(branch.into());
    }
    if let Some(path) = &opts.path {
        argv.push(path_arg("init", "path", path)?);
    }
    Ok(GitVerb::new(argv, &[], nothing))
}

/// Options for [`Git::clone_repo`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct CloneOptions {
    /// The directory to clone into; git derives one from the URL when
    /// `None`. A relative path resolves against the client's `cwd`.
    pub dest: Option<PathBuf>,
    /// `--depth=<n>`: a shallow clone with that much history. 0 is refused.
    pub depth: Option<u32>,
    /// `--branch <ref>`: the branch or tag to land on.
    ///
    /// A commit sha is NOT a `--branch` argument: git refuses one. Clone
    /// without it and check the sha out afterwards, or use
    /// [`Git::clone_at_ref`], which does.
    pub branch: Option<String>,
    /// `--bare`: a store with no working tree.
    pub bare: bool,
    /// `--mirror`: a bare store that copies every ref of the source, and
    /// whose `fetch` overwrites them. Implies `bare`.
    ///
    /// Its refspec `+refs/*:refs/*` covers every ref, tags included. So with
    /// `mirror`, `no_tags` has no effect, and `single_branch` holds for the
    /// clone only: a later fetch gets every ref. git refuses `mirror` with
    /// `branch` (exit 128).
    pub mirror: bool,
    /// `--single-branch`: fetch only the branch the clone lands on.
    pub single_branch: bool,
    /// `--no-tags`: fetch no tags, now or on a later fetch.
    pub no_tags: bool,
    /// `--no-checkout`: no working tree checkout afterwards; HEAD names the
    /// branch, and the index and work tree stay empty.
    pub no_checkout: bool,
    /// `--quiet`: no progress lines.
    pub quiet: bool,
}

impl CloneOptions {
    /// A full clone into the directory git derives from the URL.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Clone into `dest`.
    #[must_use]
    pub fn dest(mut self, dest: impl Into<PathBuf>) -> Self {
        self.dest = Some(dest.into());
        self
    }

    /// `--depth=<depth>`.
    #[must_use]
    pub fn depth(mut self, depth: u32) -> Self {
        self.depth = Some(depth);
        self
    }

    /// `--branch <branch>`.
    #[must_use]
    pub fn branch(mut self, branch: impl Into<String>) -> Self {
        self.branch = Some(branch.into());
        self
    }

    /// `--bare`.
    #[must_use]
    pub fn bare(mut self, bare: bool) -> Self {
        self.bare = bare;
        self
    }

    /// `--mirror`.
    #[must_use]
    pub fn mirror(mut self, mirror: bool) -> Self {
        self.mirror = mirror;
        self
    }

    /// `--single-branch`.
    #[must_use]
    pub fn single_branch(mut self, single_branch: bool) -> Self {
        self.single_branch = single_branch;
        self
    }

    /// `--no-tags`.
    #[must_use]
    pub fn no_tags(mut self, no_tags: bool) -> Self {
        self.no_tags = no_tags;
        self
    }

    /// `--no-checkout`.
    #[must_use]
    pub fn no_checkout(mut self, no_checkout: bool) -> Self {
        self.no_checkout = no_checkout;
        self
    }

    /// `--quiet`.
    #[must_use]
    pub fn quiet(mut self, quiet: bool) -> Self {
        self.quiet = quiet;
        self
    }
}

/// `git clone [--quiet] [--bare] [--mirror] [--single-branch] [--no-tags]
/// [--no-checkout] [--depth=n] [--branch ref] <url> [dest]`.
///
/// It does not run inside a repository: it makes one. The client's `cwd` is
/// where a relative `dest` resolves.
fn clone(url: &str, opts: &CloneOptions) -> Result<GitVerb<()>, GitFailure> {
    let mut argv = vec![OsString::from("clone")];
    for (on, flag) in [
        (opts.quiet, "--quiet"),
        (opts.bare, "--bare"),
        (opts.mirror, "--mirror"),
        (opts.single_branch, "--single-branch"),
        (opts.no_tags, "--no-tags"),
        (opts.no_checkout, "--no-checkout"),
    ] {
        if on {
            argv.push(flag.into());
        }
    }
    if let Some(depth) = opts.depth {
        argv.push(depth_arg("clone", depth)?);
    }
    if let Some(branch) = &opts.branch {
        // The value of `--branch`, so git never reads it as an option.
        argv.push("--branch".into());
        argv.push(branch.into());
    }
    argv.push(positional("clone", "url", url)?);
    if let Some(dest) = &opts.dest {
        argv.push(path_arg("clone", "dest", dest)?);
    }
    Ok(GitVerb::new(argv, &[], nothing))
}

// ── push ────────────────────────────────────────────────────────────────────

/// A pinned `--force-with-lease`: `refname` must still be at `expect` for the
/// push to go through. `expect: None` pins "the ref does not exist", which is
/// what a create-only push wants.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub struct ForceLease {
    /// The full remote ref, such as `refs/heads/feature` (the twin's `ref`).
    pub refname: String,
    /// The object id the remote ref is expected to hold; `None` for
    /// "absent".
    pub expect: Option<String>,
}

impl ForceLease {
    /// A lease that `refname` is still at `sha`.
    #[must_use]
    pub fn at(refname: impl Into<String>, sha: impl Into<String>) -> Self {
        Self {
            refname: refname.into(),
            expect: Some(sha.into()),
        }
    }

    /// A lease that `refname` does not exist: a create-only push.
    #[must_use]
    pub fn absent(refname: impl Into<String>) -> Self {
        Self {
            refname: refname.into(),
            expect: None,
        }
    }
}

/// The `--force-with-lease=<ref>:<oid>` argument for `lease`. Pure, so
/// display text (a plan's command line) can share the exact spelling that is
/// executed.
///
/// ```
/// use typed_git::{ForceLease, force_with_lease_arg};
/// let arg = force_with_lease_arg(&ForceLease::absent("refs/heads/x")).unwrap();
/// assert_eq!(arg, "--force-with-lease=refs/heads/x:");
/// ```
///
/// # Errors
/// [`Refused`](crate::GitFailureKind::Refused) for an empty `refname` or an
/// empty `expect`: the empty-oid spelling means "ref must be absent", and
/// reaching it from a missing sha by accident would turn an intended pin
/// into the wrong check. Absence is only ever `expect: None`.
pub fn force_with_lease_arg(lease: &ForceLease) -> Result<String, GitFailure> {
    if lease.refname.is_empty() {
        return Err(GitFailure::refused(
            "force-with-lease: ref is empty".to_string(),
        ));
    }
    if lease.expect.as_deref() == Some("") {
        return Err(GitFailure::refused(format!(
            "force-with-lease: empty expected oid for {}; use None for \"absent\"",
            lease.refname
        )));
    }
    Ok(format!(
        "--force-with-lease={}:{}",
        lease.refname,
        lease.expect.as_deref().unwrap_or("")
    ))
}

/// The `--force-with-lease` a push carries.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum ForceWithLease {
    /// The bare `--force-with-lease`: the unsafe form. It trusts whatever the
    /// local remote-tracking ref says, and a background fetch can bring that
    /// up to date. The lease then blocks nothing, and a concurrent push is
    /// overwritten. Pin the lease whenever the expected remote sha is known.
    Unpinned,
    /// One pinned lease per ref. An empty list is refused: git would push
    /// with no lease at all.
    Pinned(Vec<ForceLease>),
}

impl From<ForceLease> for ForceWithLease {
    fn from(lease: ForceLease) -> Self {
        Self::Pinned(vec![lease])
    }
}

impl From<Vec<ForceLease>> for ForceWithLease {
    fn from(leases: Vec<ForceLease>) -> Self {
        Self::Pinned(leases)
    }
}

/// Options for [`Git::push`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct PushOptions {
    /// `--force-with-lease`: pinned leases, or the bare flag.
    pub force_with_lease: Option<ForceWithLease>,
    /// `--delete`: delete each refspec on the remote rather than pushing to
    /// it. Combines with `force_with_lease`, so a pinned lease deletes the
    /// remote ref only while it still holds the expected sha.
    pub delete: bool,
    /// `--atomic`: the remote updates every ref or none.
    pub atomic: bool,
}

impl PushOptions {
    /// A plain push.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--force-with-lease`: a [`ForceLease`], a `Vec` of them, or
    /// [`ForceWithLease::Unpinned`].
    #[must_use]
    pub fn force_with_lease(mut self, lease: impl Into<ForceWithLease>) -> Self {
        self.force_with_lease = Some(lease.into());
        self
    }

    /// `--delete`.
    #[must_use]
    pub fn delete(mut self, delete: bool) -> Self {
        self.delete = delete;
        self
    }

    /// `--atomic`.
    #[must_use]
    pub fn atomic(mut self, atomic: bool) -> Self {
        self.atomic = atomic;
        self
    }
}

/// The status character `git push --porcelain` prints for a ref.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum PushFlag {
    /// `' '`: a fast-forward.
    FastForward,
    /// `'+'`: a forced update.
    Forced,
    /// `'-'`: deleted.
    Deleted,
    /// `'*'`: a new ref.
    New,
    /// `'!'`: rejected; the ref carries its [`PushRejection`].
    Rejected,
    /// `'='`: already up to date.
    UpToDate,
}

impl PushFlag {
    /// The character git prints, the twin's `PushFlag` value.
    pub const fn as_char(self) -> char {
        match self {
            Self::FastForward => ' ',
            Self::Forced => '+',
            Self::Deleted => '-',
            Self::New => '*',
            Self::Rejected => '!',
            Self::UpToDate => '=',
        }
    }

    fn from_char(c: char) -> Option<Self> {
        Some(match c {
            ' ' => Self::FastForward,
            '+' => Self::Forced,
            '-' => Self::Deleted,
            '*' => Self::New,
            '!' => Self::Rejected,
            '=' => Self::UpToDate,
            _ => return None,
        })
    }
}

/// Why a ref was rejected, read from git's reason text. The wording each
/// value comes from, by git version, is in the README section "Pushing: a
/// rejected ref is a value". [`info`](Self::info) explains each one and
/// links git's documentation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum PushRejection {
    /// The lease check failed before anything was sent.
    Stale,
    /// The push needs a force (`non-fast-forward`, `fetch first`, `needs
    /// force`).
    NonFastForward,
    /// The tag is there already. A retry fails the same way.
    TagExists,
    /// A create the remote lost to another writer.
    AlreadyExists,
    /// The remote cannot hold this ref beside another, such as `<ref>`
    /// beside `<ref>/child`. Nothing raced.
    RefConflict,
    /// Another writer moved or deleted the ref at the remote after the lease
    /// check passed.
    LockFailed,
    /// A remote hook refused the ref.
    HookDeclined,
    /// Another ref of an `--atomic` push failed, so this one was not
    /// updated. The other ref carries the cause.
    AtomicFailed,
    /// Anything else, kept in `raw_reason` and `detail`. This includes a
    /// lock file in the way, an unwritable refs directory, and git's `new
    /// shallow roots not allowed`, `remote does not support deleting refs`
    /// and `remote failed to report status`.
    Other,
}

/// One entry of [`PushRejection::info`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub struct PushRejectionInfo {
    /// One line: what happened.
    pub message: &'static str,
    /// Why git refuses it, and how git words it by version.
    pub explanation: &'static str,
    /// What to do next.
    pub hint: &'static str,
    /// The section of git's documentation that covers it.
    pub docs: &'static str,
}

impl PushRejection {
    /// Every rejection.
    pub const ALL: [PushRejection; 9] = [
        Self::Stale,
        Self::NonFastForward,
        Self::TagExists,
        Self::AlreadyExists,
        Self::RefConflict,
        Self::LockFailed,
        Self::HookDeclined,
        Self::AtomicFailed,
        Self::Other,
    ];

    /// The kebab-case name, spelled as the twin spells it: `non-fast-forward`.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Stale => "stale",
            Self::NonFastForward => "non-fast-forward",
            Self::TagExists => "tag-exists",
            Self::AlreadyExists => "already-exists",
            Self::RefConflict => "ref-conflict",
            Self::LockFailed => "lock-failed",
            Self::HookDeclined => "hook-declined",
            Self::AtomicFailed => "atomic-failed",
            Self::Other => "other",
        }
    }

    /// A one-line `message`, a longer `explanation`, a `hint` and a link to
    /// git's documentation: the twin's `PUSH_REJECTIONS[rejection]`.
    ///
    /// ```
    /// use typed_git::PushRejection;
    /// let info = PushRejection::Stale.info();
    /// assert!(info.docs.starts_with("https://git-scm.com/docs/git-push#"));
    /// ```
    pub const fn info(self) -> PushRejectionInfo {
        match self {
            Self::Stale => PushRejectionInfo {
                message: "The remote ref is not where the lease expected it.",
                explanation: "With `--force-with-lease`, git compares the remote ref with the expected value before it sends anything. They differed, so someone else pushed to the ref since you last looked, and git refused rather than overwrite their work. A create-only lease fails this way when the ref exists. `remote ref updated since checkout` is the same check under `--force-if-includes`.",
                hint: "Fetch, look at what changed, and push again with the new expected value.",
                docs: const_format_docs::LEASE,
            },
            Self::NonFastForward => PushRejectionInfo {
                message: "The push would discard commits on the remote.",
                explanation: "The remote ref has commits that the pushed commit does not contain, and the push was not forced. `fetch first` says the same when this git does not have the remote commits at all; `needs force` when the remote ref or the pushed object is not a commit.",
                hint: "Fetch and integrate the remote commits, or force the push with a pinned lease.",
                docs: const_format_docs::FAST_FORWARDS,
            },
            Self::TagExists => PushRejectionInfo {
                message: "The tag already exists on the remote.",
                explanation: "git does not move an existing tag unless the push is forced, so a retry fails the same way.",
                hint: "Push a new tag name, or force the push if replacing the tag is intended.",
                docs: const_format_docs::PUSH_RULES,
            },
            Self::AlreadyExists => PushRejectionInfo {
                message: "Another push created the ref first.",
                explanation: "The push would have created the ref, but when the remote locked it, it already existed: another writer won a race on the remote. git before 2.51 reports this as `failed to update ref`, with `reference already exists` in a `remote: error:` line.",
                hint: "Fetch, look at the ref the other push created, and decide whether to push again.",
                docs: const_format_docs::LEASE,
            },
            Self::RefConflict => PushRejectionInfo {
                message: "The ref name collides with another ref on the remote.",
                explanation: "Ref names are paths, so `refs/heads/x` and `refs/heads/x/child` cannot both exist: one would have to be a file and a directory at once. The remote already has one of them. git before 2.51 reports this as `failed to update ref`, with the cause in a `remote: error:` line.",
                hint: "Pick a name that is not a prefix or an extension of an existing ref, or delete the other ref first.",
                docs: const_format_docs::OUTPUT,
            },
            Self::LockFailed => PushRejectionInfo {
                message: "The remote ref moved while the push was updating it.",
                explanation: "The lease check passed, but when the remote locked the ref to update it, the ref no longer held the expected value, or no longer existed. Another push won a race on the remote. git before 2.51 reports this as `failed to update ref`, with `is at … but expected …` in a `remote: error:` line.",
                hint: "Treat it like a stale lease: fetch, look at what changed, and push again.",
                docs: const_format_docs::LEASE,
            },
            Self::HookDeclined => PushRejectionInfo {
                message: "A hook on the remote refused the push.",
                explanation: "The remote's `pre-receive` hook refuses the whole push; its `update` hook refuses one ref. GitHub reports branch protection as `protected branch hook declined`. The hook's own message is in the `remote:` lines on stderr.",
                hint: "Read the hook's message on stderr, which says what the remote requires.",
                docs: "https://git-scm.com/docs/githooks#pre-receive",
            },
            Self::AtomicFailed => PushRejectionInfo {
                message: "Another ref in this atomic push failed, so this one was not updated.",
                explanation: "With `--atomic` the remote updates every ref or none. This ref was fine on its own; another ref in the same push carries the real reason. The client says `atomic push failed` when it refused locally, the remote `atomic transaction failed`.",
                hint: "Look at the other refs in the report for the cause.",
                docs: const_format_docs::ATOMIC,
            },
            Self::Other => PushRejectionInfo {
                message: "git refused the ref for a reason this library does not classify.",
                explanation: "The reason text is kept verbatim. Common ones are a stale lock file or an unwritable refs directory on the remote, and the remote's safety settings, such as `receive.denyCurrentBranch` or `receive.denyDeletes`.",
                hint: "Read the ref's raw reason and detail, and the remote lines on stderr.",
                docs: const_format_docs::OUTPUT,
            },
        }
    }
}

/// The git-push documentation links, spelled out: a `const fn` cannot
/// format.
mod const_format_docs {
    pub(super) const LEASE: &str =
        "https://git-scm.com/docs/git-push#Documentation/git-push.txt---force-with-lease";
    pub(super) const FAST_FORWARDS: &str =
        "https://git-scm.com/docs/git-push#_note_about_fast_forwards";
    pub(super) const PUSH_RULES: &str = "https://git-scm.com/docs/git-push#_push_rules";
    pub(super) const OUTPUT: &str = "https://git-scm.com/docs/git-push#_output";
    pub(super) const ATOMIC: &str =
        "https://git-scm.com/docs/git-push#Documentation/git-push.txt---atomic";
}

impl std::fmt::Display for PushRejection {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// One ref line of `git push --porcelain`. A rejected ref
/// ([`PushFlag::Rejected`]) carries its `rejection` and `detail`; any other
/// ref has neither.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct PushRefResult {
    /// The status character.
    pub flag: PushFlag,
    /// The local side as git printed it: a ref, `HEAD`, a sha, or `""` for a
    /// delete.
    pub src: String,
    /// The remote ref.
    pub dst: String,
    /// The summary without the reason: `[rejected]`, `[new branch]`,
    /// `abc..def`.
    pub summary: String,
    /// The text in parentheses after the summary, or `None` when there is
    /// none.
    pub raw_reason: Option<String>,
    /// Why the ref was rejected; `Some` exactly when `flag` is
    /// [`PushFlag::Rejected`].
    pub rejection: Option<PushRejection>,
    /// For a rejected ref, the remote's `cannot lock ref '<dst>': …` line
    /// for it, without the `remote: error: ` prefix, or `None` when the
    /// remote printed none. git prints it on stderr, apart from the ref line,
    /// and some versions not at all. With several push URLs, a ref's lines
    /// are handed out in the order the rejected refs appear.
    pub detail: Option<String>,
}

/// What [`Git::push`] returns.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct PushReport {
    /// One entry per ref line. A remote with several push URLs repeats its
    /// refs.
    pub refs: Vec<PushRefResult>,
    /// git's stderr, for the remote's own messages, such as a hook's reason.
    pub stderr: String,
}

/// JavaScript's `.`: anything but a line terminator, so the patterns below
/// read lines as the twin's do.
const ANY: &str = crate::remote_url::ANY;

/// `<flag>\t<src>:<dst>\t<summary>[ (<reason>)]`
static PUSH_REF_LINE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(r"^([ +\-*!=])\t([^\t]*)\t({ANY}*)$")).expect("valid regex")
});

/// A remote's per-ref lock error on stderr. git pads the line with spaces to
/// clear progress output; it uses an escape code only on a terminal, which
/// captured stderr never is. CRLF mode: like JavaScript's multiline `^`, a
/// line also starts after a lone `\r`, as git's progress output writes them.
static LOCK_DETAIL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?mR)^remote: (?:error: )?(cannot lock ref '([^']+)': {ANY}*?)\s*$"
    ))
    .expect("valid regex")
});

/// git could not create the ref's lock file: one is in the way, or the
/// directory is read-only. Not a race.
static LOCK_FILE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"unable to create '[^']*\.lock'").expect("valid regex"));

/// The rejection for a reason and its detail. Two rules hold it together.
/// It matches on text, never on the local git version, because a `[remote
/// rejected]` reason is written by the remote's git. And `failed to update
/// ref` alone is never a race: a ref clash, an unwritable refs directory and a
/// stale lock all end that way, so only the detail can say more. A host may
/// put the whole lock error in the reason, so the detail patterns are tried on
/// both.
fn push_rejection(reason: Option<&str>, detail: Option<&str>) -> PushRejection {
    let r = reason.unwrap_or("").to_lowercase();
    let d = detail.unwrap_or("").to_lowercase();
    match r.as_str() {
        "stale info" | "remote ref updated since checkout" => return PushRejection::Stale,
        "non-fast-forward" | "fetch first" | "needs force" => {
            return PushRejection::NonFastForward;
        }
        "already exists" => return PushRejection::TagExists,
        _ => {}
    }
    if r.contains("hook declined") {
        return PushRejection::HookDeclined;
    }
    match r.as_str() {
        "atomic push failed" | "atomic transaction failed" => return PushRejection::AtomicFailed,
        "refname conflict" => return PushRejection::RefConflict,
        "incorrect old value provided" | "reference does not exist" => {
            return PushRejection::LockFailed;
        }
        _ => {}
    }
    let text = format!("{r}\n{d}");
    if LOCK_FILE.is_match(&text) {
        return PushRejection::Other;
    }
    if text.contains("' exists; cannot create '") {
        return PushRejection::RefConflict;
    }
    if text.contains(" but expected ") || text.contains("unable to resolve reference") {
        return PushRejection::LockFailed;
    }
    if text.contains("reference already exists") {
        return PushRejection::AlreadyExists;
    }
    PushRejection::Other
}

/// `git push --porcelain` output read into per-ref results.
fn parse_push_report(stdout: &str, stderr: &str) -> PushReport {
    // Each dst's lock lines, in order: a remote with several push URLs prints
    // one per URL that rejected it.
    let mut details: HashMap<&str, VecDeque<&str>> = HashMap::new();
    for m in LOCK_DETAIL.captures_iter(stderr) {
        let (Some(line), Some(dst)) = (m.get(1), m.get(2)) else {
            continue;
        };
        details
            .entry(dst.as_str())
            .or_default()
            .push_back(line.as_str());
    }
    let mut refs = Vec::new();
    for line in stdout.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        let Some(m) = PUSH_REF_LINE.captures(line) else {
            continue;
        };
        let flag = m[1]
            .chars()
            .next()
            .and_then(PushFlag::from_char)
            .expect("the pattern admits flag characters only");
        let pair = &m[2];
        let status = &m[3];
        // A ref name cannot hold `:`, so the first one splits the pair. With
        // none, the twin's `slice` reads the whole pair as the destination
        // and all but its last character as the source.
        let (src, dst) = match pair.find(':') {
            Some(colon) => (&pair[..colon], &pair[colon + 1..]),
            None => {
                let mut src = pair.chars();
                src.next_back();
                (src.as_str(), pair)
            }
        };
        // A summary never holds ` (`, so the first one opens the reason.
        let open = status.find(" (").filter(|_| status.ends_with(')'));
        let (summary, raw_reason) = match open {
            Some(open) => (&status[..open], Some(&status[open + 2..status.len() - 1])),
            None => (status, None),
        };
        let (rejection, detail) = if flag == PushFlag::Rejected {
            let detail = details.get_mut(dst).and_then(VecDeque::pop_front);
            (Some(push_rejection(raw_reason, detail)), detail)
        } else {
            (None, None)
        };
        refs.push(PushRefResult {
            flag,
            src: src.to_string(),
            dst: dst.to_string(),
            summary: summary.to_string(),
            raw_reason: raw_reason.map(str::to_string),
            rejection,
            detail: detail.map(str::to_string),
        });
    }
    PushReport {
        refs,
        stderr: stderr.to_string(),
    }
}

/// The `--force-with-lease` arguments for a `force_with_lease` option: none,
/// the bare flag, or one per pinned lease.
fn force_with_lease_args(
    method: &str,
    lease: Option<&ForceWithLease>,
) -> Result<Vec<OsString>, GitFailure> {
    match lease {
        None => Ok(Vec::new()),
        Some(ForceWithLease::Unpinned) => Ok(vec!["--force-with-lease".into()]),
        Some(ForceWithLease::Pinned(leases)) => {
            if leases.is_empty() {
                return Err(GitFailure::refused(format!(
                    "typed-git: {method}: force_with_lease list is empty"
                )));
            }
            leases
                .iter()
                .map(|l| force_with_lease_arg(l).map(OsString::from))
                .collect()
        }
    }
}

/// `git push --porcelain [--delete] [--atomic] [--force-with-lease…]
/// <remote> <refspec…>`, read into one result per ref.
///
/// A rejected ref is a value, not a failure. git exits 1 when any ref is
/// rejected, so exit 1 is declared absent, and the parse fails unless a ref
/// line says `!`. A local pre-push hook decline and a refspec that matches
/// nothing exit 1 with no ref lines, so they fail. So does every transport
/// failure (exit 128: an unknown remote, auth, network, TLS), as the
/// classified failure.
///
/// Runs with `LC_ALL=C`, so the caller's locale does not change the reason
/// text. An empty refspec list is refused: git would push its default set.
fn push<S: AsRef<str>>(
    remote: &str,
    refspecs: &[S],
    opts: &PushOptions,
) -> Result<GitVerb<PushReport>, GitFailure> {
    if refspecs.is_empty() {
        return Err(GitFailure::refused(
            "typed-git: push: refspec list is empty".to_string(),
        ));
    }
    let mut argv = vec![OsString::from("push"), "--porcelain".into()];
    if opts.delete {
        argv.push("--delete".into());
    }
    if opts.atomic {
        argv.push("--atomic".into());
    }
    argv.extend(force_with_lease_args(
        "push",
        opts.force_with_lease.as_ref(),
    )?);
    argv.push(positional("push", "remote", remote)?);
    for spec in refspecs {
        argv.push(positional("push", "refspec", spec.as_ref())?);
    }
    Ok(GitVerb::new(argv, &[1], |r| {
        let report = parse_push_report(&r.stdout_lossy(), &r.stderr_lossy());
        if !answered(r) && !report.refs.iter().any(|x| x.flag == PushFlag::Rejected) {
            return Err(Unreadable::output());
        }
        Ok(report)
    })
    .env("LC_ALL", "C"))
}

// ── remote setup ────────────────────────────────────────────────────────────

/// `git remote add <name> <url>`.
fn remote_add(name: &str, url: &str) -> Result<GitVerb<()>, GitFailure> {
    Ok(GitVerb::new(
        [
            OsString::from("remote"),
            "add".into(),
            positional("remote_add", "name", name)?,
            positional("remote_add", "url", url)?,
        ],
        &[],
        nothing,
    ))
}

/// What [`Git::remote_set_head`] does to `refs/remotes/<remote>/HEAD`. The
/// twin takes exactly one of `branch`, `auto` and `delete` and refuses a mix
/// at run time; here the enum is that choice.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum RemoteSetHead {
    /// Point it at `refs/remotes/<remote>/<branch>`.
    Branch(String),
    /// `--auto`: ask the remote which branch its HEAD names.
    Auto,
    /// `--delete`: remove it.
    Delete,
}

/// `git remote set-head <remote> <branch> | --auto | --delete`.
///
/// `absent: []`. A `branch` with no remote-tracking ref `<remote>/<branch>`
/// exits 1 and fails, and so does an unknown remote with `branch`. `Auto`
/// asks the remote, so an unknown or unreachable one exits 128, and a remote
/// whose HEAD cannot be determined exits 1; both fail. `Delete` when the ref
/// is not set exits 0 (measured on git 2.34).
fn remote_set_head(remote: &str, how: &RemoteSetHead) -> Result<GitVerb<()>, GitFailure> {
    let mut argv = vec![
        OsString::from("remote"),
        "set-head".into(),
        positional("remote_set_head", "remote", remote)?,
    ];
    argv.push(match how {
        RemoteSetHead::Branch(branch) => positional("remote_set_head", "branch", branch)?,
        RemoteSetHead::Auto => "--auto".into(),
        RemoteSetHead::Delete => "--delete".into(),
    });
    Ok(GitVerb::new(argv, &[], nothing))
}

/// Options for [`Git::remote_set_branches`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct RemoteSetBranchesOptions {
    /// `--add`: add to the tracked branches rather than replacing them.
    pub add: bool,
}

impl RemoteSetBranchesOptions {
    /// Replace the tracked branches.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// `--add` (the field `add`; a method named `add` would read as
    /// [`std::ops::Add`]).
    #[must_use]
    pub fn add_branches(mut self, add: bool) -> Self {
        self.add = add;
        self
    }
}

/// `git remote set-branches [--add] <remote> <branch…>`.
///
/// An empty `branches` is refused: git would exit 0 and clear every fetch
/// refspec of the remote. `absent: []`: an unknown remote exits 2 and fails.
fn remote_set_branches<S: AsRef<str>>(
    remote: &str,
    branches: &[S],
    opts: &RemoteSetBranchesOptions,
) -> Result<GitVerb<()>, GitFailure> {
    if branches.is_empty() {
        return Err(GitFailure::refused(
            "typed-git: remote_set_branches: branches is empty".to_string(),
        ));
    }
    let mut argv = vec![OsString::from("remote"), "set-branches".into()];
    if opts.add {
        argv.push("--add".into());
    }
    argv.push(positional("remote_set_branches", "remote", remote)?);
    for branch in branches {
        argv.push(positional(
            "remote_set_branches",
            "branch",
            branch.as_ref(),
        )?);
    }
    Ok(GitVerb::new(argv, &[], nothing))
}

// ── composed: pull, remote URLs, the upstream push and the cache checkout ───

/// Options for [`Git::pull`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct PullOptions {
    /// The remote to pull from; the branch's upstream when `None`.
    pub remote: Option<String>,
    /// The refspecs to pull; each needs a `remote`.
    pub refspecs: Vec<String>,
    /// `--ff-only`: refuse unless HEAD can fast-forward.
    pub ff_only: bool,
    /// `--no-ff`: make a merge commit even when a fast-forward would do.
    pub no_ff: bool,
    /// `Some(true)`: `--rebase`; `Some(false)`: `--no-rebase`. `None`:
    /// `pull.rebase` and `pull.ff` decide, and a git from 2.33 refuses a pull
    /// of a branch that has diverged when neither is set.
    pub rebase: Option<bool>,
    /// `--autostash`: stash local changes first and reapply them after.
    pub autostash: bool,
    /// `--quiet`.
    pub quiet: bool,
}

impl PullOptions {
    /// Pull the branch's upstream, as `pull.rebase` and `pull.ff` say.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Pull from `remote`.
    #[must_use]
    pub fn remote(mut self, remote: impl Into<String>) -> Self {
        self.remote = Some(remote.into());
        self
    }

    /// Adds `refspec` to the refspecs pulled.
    #[must_use]
    pub fn refspec(mut self, refspec: impl Into<String>) -> Self {
        self.refspecs.push(refspec.into());
        self
    }

    /// `--ff-only`.
    #[must_use]
    pub fn ff_only(mut self, ff_only: bool) -> Self {
        self.ff_only = ff_only;
        self
    }

    /// `--no-ff`.
    #[must_use]
    pub fn no_ff(mut self, no_ff: bool) -> Self {
        self.no_ff = no_ff;
        self
    }

    /// `--rebase` (`true`) or `--no-rebase` (`false`).
    #[must_use]
    pub fn rebase(mut self, rebase: bool) -> Self {
        self.rebase = Some(rebase);
        self
    }

    /// `--autostash`.
    #[must_use]
    pub fn autostash(mut self, autostash: bool) -> Self {
        self.autostash = autostash;
        self
    }

    /// `--quiet`.
    #[must_use]
    pub fn quiet(mut self, quiet: bool) -> Self {
        self.quiet = quiet;
        self
    }
}

/// `git pull --no-edit [--ff-only] [--no-ff] [--rebase|--no-rebase]
/// [--autostash] [--quiet] [<remote> [<refspec>…]]`. No editor opens.
/// `absent: []`.
fn pull(opts: &PullOptions) -> Result<GitVerb<()>, GitFailure> {
    if !opts.refspecs.is_empty() && opts.remote.is_none() {
        return Err(GitFailure::refused(
            "typed-git: pull: a refspec needs a remote".to_string(),
        ));
    }
    let mut argv = vec![OsString::from("pull"), "--no-edit".into()];
    for (on, flag) in [(opts.ff_only, "--ff-only"), (opts.no_ff, "--no-ff")] {
        if on {
            argv.push(flag.into());
        }
    }
    match opts.rebase {
        Some(true) => argv.push("--rebase".into()),
        Some(false) => argv.push("--no-rebase".into()),
        None => {}
    }
    for (on, flag) in [(opts.autostash, "--autostash"), (opts.quiet, "--quiet")] {
        if on {
            argv.push(flag.into());
        }
    }
    if let Some(remote) = &opts.remote {
        argv.push(positional("pull", "remote", remote)?);
    }
    for spec in &opts.refspecs {
        argv.push(positional("pull", "refspec", spec)?);
    }
    Ok(GitVerb::new(argv, &[], nothing))
}

/// A remote with its URLs, from [`Git::remotes_with_urls`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub struct RemoteUrls {
    /// The remote's name.
    pub name: String,
    /// The URL `fetch` uses: the first `remote.<name>.url`, the only one
    /// `remote -v` prints as fetch even when it is set more than once. Empty
    /// for a remote with no `url`.
    pub fetch_urls: Vec<String>,
    /// The URLs `push` uses: the `pushurl` values, or every `url` value when
    /// there are none. Empty for a remote with neither `url` nor `pushurl`.
    pub push_urls: Vec<String>,
}

/// `<name>\t<url> (fetch|push)`, with git's optional ` [<filter>]` after a
/// partial clone's fetch line, or `<name>\t` alone for a remote with no
/// `url`.
static REMOTE_V_LINE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"^([^\t]+)\t(?:({ANY}*) \((fetch|push)\)(?: \[[^\]]*\])?)?$"
    ))
    .expect("valid regex")
});

/// Every remote with its fetch and push URLs (`git remote -v`), in git's
/// order. `absent: []`.
fn remotes_with_urls() -> GitVerb<Vec<RemoteUrls>> {
    GitVerb::new(["remote", "-v"], &[], |r| {
        let mut out: Vec<RemoteUrls> = Vec::new();
        for line in split_lines(&r.stdout_lossy()) {
            let line = line.strip_suffix('\r').unwrap_or(&line);
            let Some(m) = REMOTE_V_LINE.captures(line) else {
                continue;
            };
            let name = &m[1];
            let at = match out.iter().position(|e| e.name == name) {
                Some(at) => at,
                None => {
                    out.push(RemoteUrls {
                        name: name.to_string(),
                        ..RemoteUrls::default()
                    });
                    out.len() - 1
                }
            };
            // `<name>\t` alone: the remote has no `url`.
            let (Some(url), Some(kind)) = (m.get(2), m.get(3)) else {
                continue;
            };
            let urls = if kind.as_str() == "fetch" {
                &mut out[at].fetch_urls
            } else {
                &mut out[at].push_urls
            };
            urls.push(url.as_str().to_string());
        }
        Ok(out)
    })
}

/// Where the current branch pushes and pulls: `branch.<name>.remote` and
/// `.merge`.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub struct Upstream {
    /// The remote's name (`origin`), or `.` for a local branch upstream.
    pub remote: String,
    /// The full ref on the remote (`refs/heads/main`).
    pub merge: String,
}

/// `git checkout [--force] <rev> --`: the work tree at `rev`, detached when
/// it is not a local branch. `--` ends the revision, so a directory named
/// like it is never read as a path.
fn checkout_rev(method: &str, rev: &str, force: bool) -> Result<GitVerb<()>, GitFailure> {
    let mut argv = vec![OsString::from("checkout")];
    if force {
        argv.push("--force".into());
    }
    argv.push(positional(method, "ref", rev)?);
    argv.push("--".into());
    Ok(GitVerb::new(argv, &[], nothing))
}

/// [`Git::cached_checkout`]'s answer.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct CachedCheckout {
    /// The full sha HEAD is at afterwards.
    pub sha: String,
    /// True when this call cloned; false when it refreshed a clone already
    /// there.
    pub cloned: bool,
}

/// A git that ran and refused, the twin's `refused(error)`: a failure of
/// kind [`Exit`](crate::GitFailureKind::Exit), the one the cache helpers
/// retry another way. A transport, timeout or install failure would fail the
/// second way too, so it is not retried.
fn git_refused(failure: &GitFailure) -> bool {
    failure.kind() == crate::GitFailureKind::Exit
}

impl Git {
    /// Configured remote names (`git remote`); `[]` when there are none.
    ///
    /// # Errors
    /// Outside a repository (exit 128).
    pub fn remotes(&self) -> Result<Vec<String>, GitFailure> {
        self.exec(remotes())
    }

    /// A remote's fetch URL (`remote get-url <name>`), or its push URL with
    /// `push`, or `None` when no remote by that name is configured (exit 2).
    /// When a remote has several URLs this is the first;
    /// [`remote_get_urls`](Self::remote_get_urls) gives them all.
    ///
    /// The URL is as git rewrites it: `url.<base>.insteadOf` (and
    /// `pushInsteadOf` for `push`) apply.
    ///
    /// # Errors
    /// Outside a repository (exit 128), or a refused name.
    pub fn remote_get_url(
        &self,
        name: &str,
        opts: &RemoteGetUrlOptions,
    ) -> Result<Option<String>, GitFailure> {
        self.exec(remote_get_url(name, opts)?)
    }

    /// Every URL a remote has (`remote get-url --all <name>`), push URLs
    /// with `push`; `[]` for an unknown remote (exit 2).
    ///
    /// A remote can carry several URLs (`remote set-url --add`). A caller
    /// that checks a remote before deleting something compares all of them,
    /// not the first.
    ///
    /// # Errors
    /// Outside a repository (exit 128), or a refused name.
    pub fn remote_get_urls(
        &self,
        name: &str,
        opts: &RemoteGetUrlOptions,
    ) -> Result<Vec<String>, GitFailure> {
        self.exec(remote_get_urls(name, opts)?)
    }

    /// The full refname the remote's HEAD points at, asked over the network
    /// (`ls-remote --symref <remote> HEAD`), or `None` when the remote names
    /// none (an empty repository, a detached HEAD).
    /// [`symbolic_ref`](Self::symbolic_ref) on `refs/remotes/<remote>/HEAD`
    /// reads the local copy instead, which a clone may never have set.
    ///
    /// # Errors
    /// An unreachable or unknown remote (exit 128), or a refused remote.
    pub fn remote_head(&self, remote: &str) -> Result<Option<String>, GitFailure> {
        self.exec(remote_head(remote)?)
    }

    /// The coordinate (`owner`, `repo`, `host`, `port`) a remote's URL names
    /// (`origin` when `remote` is `None`), or `None` when no such remote
    /// exists or its URL names no project. Any host: see
    /// [`parse_remote_url`](crate::parse_remote_url). A helper over
    /// [`remote_get_url`](Self::remote_get_url), not a verb.
    ///
    /// # Errors
    /// As [`remote_get_url`](Self::remote_get_url).
    pub fn remote_owner_repo(
        &self,
        remote: Option<&str>,
    ) -> Result<Option<RemoteCoordinate>, GitFailure> {
        let url = self.remote_get_url(remote.unwrap_or("origin"), &RemoteGetUrlOptions::new())?;
        Ok(url.as_deref().and_then(parse_remote_url))
    }

    /// `ls-remote` rows for a remote, optionally filtered by a pattern and to
    /// branches or tags. `[]` means the remote has no matching refs. Set a
    /// timeout ([`with_call`](Self::with_call)) to limit the network call.
    ///
    /// # Errors
    /// An unreachable remote (exit 128), or a refused remote or pattern.
    pub fn ls_remote(
        &self,
        remote: &str,
        opts: &LsRemoteOptions,
    ) -> Result<Vec<RefRow>, GitFailure> {
        self.exec(ls_remote(remote, opts)?)
    }

    /// `git fetch <remote> [refspec…]`. See [`FetchOptions`] for the flags.
    /// The client's timeout and process group apply, so a fetch that hangs
    /// is stopped with the transport it started.
    ///
    /// # Errors
    /// Any failure: nothing about a failed fetch is an answer. Use
    /// [`SoftResult`](crate::SoftResult) or match the
    /// [`GitFailureKind`](crate::GitFailureKind) to tolerate an unreachable
    /// remote. A refused remote or refspec, or a depth of 0.
    pub fn fetch(&self, remote: &str, opts: &FetchOptions) -> Result<(), GitFailure> {
        self.exec(fetch(remote, opts)?)
    }

    /// `git fetch --multiple <remote>…`: every remote in one invocation. git
    /// fetches each remote it can and exits non-zero when any failed, naming
    /// it on stderr; the failure carries that text. See [`FetchManyOptions`].
    ///
    /// # Errors
    /// Any remote that failed; refused for an empty list, a refused remote,
    /// or `jobs` of 0.
    pub fn fetch_many<S: AsRef<str>>(
        &self,
        remotes: &[S],
        opts: &FetchManyOptions,
    ) -> Result<(), GitFailure> {
        self.exec(fetch_many(remotes, opts)?)
    }

    /// `git init [path]`. Pass `initial_branch`: without it the branch name
    /// comes from the developer's `init.defaultBranch`, so a fixture assuming
    /// `main` fails on some machines.
    ///
    /// # Errors
    /// git's failure, or a refused path.
    pub fn init(&self, opts: &InitOptions) -> Result<(), GitFailure> {
        self.exec(init(opts)?)
    }

    /// `git clone [--depth=n] [--branch ref] [--bare|--mirror] <url>
    /// [dest]`, run from this client's `cwd`, which is where a relative
    /// `dest` resolves. The clone itself is not a repository operation, so a
    /// client bound to a store with [`with_git_dir`](Self::with_git_dir) is
    /// the wrong client to clone with.
    ///
    /// # Errors
    /// git's failure (an unreachable URL, a `dest` that is not empty, a sha
    /// given as `branch`), or a refused URL or dest, or a depth of 0.
    ///
    /// The twin's `clone`: an inherent `clone` would hide [`Clone::clone`]
    /// on the client.
    pub fn clone_repo(&self, url: &str, opts: &CloneOptions) -> Result<(), GitFailure> {
        self.exec(clone(url, opts)?)
    }

    /// Pushes refspecs and reads the result into one entry per ref. A
    /// rejected ref comes back with a typed
    /// [`rejection`](PushRefResult::rejection) rather than a failure, so
    /// check each ref's [`flag`](PushRefResult::flag). A [`ForceLease`] pins
    /// `--force-with-lease`, which means "push only if the remote ref is
    /// still where I saw it"; [`ForceWithLease::Unpinned`] is the unsafe bare
    /// flag. [`PushOptions::delete`] deletes each refspec on the remote.
    ///
    /// Runs `git push --porcelain` under `LC_ALL=C`.
    ///
    /// # Errors
    /// A failure that reaches no ref (an unknown remote, auth, network, a
    /// local pre-push hook, a refspec that matches nothing). Refused for an
    /// empty refspec list or lease list, an empty lease ref or sha, or a
    /// refspec or remote that starts with `-`.
    pub fn push<S: AsRef<str>>(
        &self,
        remote: &str,
        refspecs: &[S],
        opts: &PushOptions,
    ) -> Result<PushReport, GitFailure> {
        self.exec(push(remote, refspecs, opts)?)
    }

    /// `git remote add <name> <url>`.
    ///
    /// # Errors
    /// A remote by that name already exists (exit 3), or a refused name or
    /// URL.
    pub fn remote_add(&self, name: &str, url: &str) -> Result<(), GitFailure> {
        self.exec(remote_add(name, url)?)
    }

    /// `git remote set-head <remote> <branch> | --auto | --delete`: set or
    /// remove the local `refs/remotes/<remote>/HEAD`, which
    /// [`symbolic_ref`](Self::symbolic_ref) reads.
    ///
    /// # Errors
    /// A branch with no remote-tracking ref, an unknown remote, a remote
    /// whose HEAD cannot be determined (`Auto`), or a refused argument.
    pub fn remote_set_head(&self, remote: &str, how: &RemoteSetHead) -> Result<(), GitFailure> {
        self.exec(remote_set_head(remote, how)?)
    }

    /// `git remote set-branches [--add] <remote> <branch…>`: the branches a
    /// fetch of `remote` tracks, written as its `remote.<remote>.fetch`
    /// refspecs. A branch may be a glob.
    ///
    /// # Errors
    /// An unknown remote (exit 2); refused for an empty list or an argument
    /// that starts with `-`.
    pub fn remote_set_branches<S: AsRef<str>>(
        &self,
        remote: &str,
        branches: &[S],
        opts: &RemoteSetBranchesOptions,
    ) -> Result<(), GitFailure> {
        self.exec(remote_set_branches(remote, branches, opts)?)
    }

    /// `git pull --no-edit [--ff-only] [--no-ff] [--rebase|--no-rebase]
    /// [--autostash] [--quiet] [<remote> [<refspec>…]]`. No editor opens.
    /// Without a remote the branch's upstream is pulled. A merge stopped on a
    /// conflict is left for the caller.
    ///
    /// # Errors
    /// A conflict, a refused fast-forward or a transport failure. Refused
    /// for a refspec without a remote, or a remote or refspec that starts
    /// with `-`.
    pub fn pull(&self, opts: &PullOptions) -> Result<(), GitFailure> {
        self.exec(pull(opts)?)
    }

    /// Every remote with its fetch and push URLs (`git remote -v`), in git's
    /// order; `[]` with no remotes. A remote with no `url` is listed with an
    /// empty `fetch_urls`. The URLs are as git will use them: an `insteadOf`
    /// or `pushInsteadOf` rewrite is already applied, as
    /// [`remote_get_urls`](Self::remote_get_urls) applies it.
    ///
    /// # Errors
    /// Outside a repository ([`NotARepo`](crate::GitFailureKind::NotARepo)).
    pub fn remotes_with_urls(&self) -> Result<Vec<RemoteUrls>, GitFailure> {
        self.exec(remotes_with_urls())
    }

    /// Where the current branch pushes and pulls (`branch.<name>.remote` and
    /// `branch.<name>.merge`), or `None` when HEAD is detached or either is
    /// unset.
    ///
    /// # Errors
    /// Outside a repository.
    pub fn upstream_of_head(&self) -> Result<Option<Upstream>, GitFailure> {
        let Some(branch) = self.current_branch()? else {
            return Ok(None);
        };
        let remote = self.config_get(&format!("branch.{branch}.remote"), None)?;
        let merge = self.config_get(&format!("branch.{branch}.merge"), None)?;
        Ok(remote
            .zip(merge)
            .map(|(remote, merge)| Upstream { remote, merge }))
    }

    /// Pushes HEAD to the current branch's upstream ([`push`](Self::push) to
    /// `<remote> HEAD:<merge>`) with `GIT_TERMINAL_PROMPT=0`, so a missing
    /// credential fails rather than waiting on a prompt. `None` when there is
    /// no upstream ([`upstream_of_head`](Self::upstream_of_head)); otherwise
    /// the [`PushReport`], in which a rejected ref is a value.
    ///
    /// # Errors
    /// As [`push`](Self::push).
    pub fn push_upstream(&self, opts: &PushOptions) -> Result<Option<PushReport>, GitFailure> {
        let Some(up) = self.upstream_of_head()? else {
            return Ok(None);
        };
        let verb = push(&up.remote, &[format!("HEAD:{}", up.merge)], opts)?;
        self.exec(verb.env("GIT_TERMINAL_PROMPT", "0")).map(Some)
    }

    /// Clones `url` into `dest` (from this client's `cwd`), at `reference`
    /// when given: a branch, a tag or a commit sha. A reference is tried as
    /// a shallow clone first (`clone --quiet --depth=1 --branch <ref>`); when
    /// git refuses that (a failure of kind `exit`), as it does for a sha, it
    /// clones in full and checks out `reference` (`checkout <ref> --`).
    /// `dest` must not exist, or be empty. A client bound to a repository
    /// (`with_git_dir`, `with_work_tree`) clones and checks out without that
    /// binding, so the bound repository is never touched.
    ///
    /// # Errors
    /// git's failure from the full clone or the checkout, a transport
    /// failure from the first clone, or a refused URL, reference or dest.
    /// The reference is checked before git runs, so a refused one leaves no
    /// clone behind.
    pub fn clone_at_ref(
        &self,
        url: &str,
        dest: impl AsRef<Path>,
        reference: Option<&str>,
    ) -> Result<(), GitFailure> {
        let dest = dest.as_ref();
        positional("clone_at_ref", "url", url)?;
        path_arg("clone_at_ref", "dest", dest)?;
        let full = CloneOptions::new().dest(dest).quiet(true);
        let free = self.unbound_at(self.cwd());
        if let Some(reference) = reference {
            positional("clone_at_ref", "ref", reference)?;
            match free.clone_repo(url, &full.clone().depth(1).branch(reference)) {
                Ok(()) => return Ok(()),
                Err(failure) if git_refused(&failure) => {}
                Err(failure) => return Err(failure),
            }
        }
        free.clone_repo(url, &full)?;
        if let Some(reference) = reference {
            self.unbound_at(self.cwd().join(dest)).exec(checkout_rev(
                "clone_at_ref",
                reference,
                false,
            )?)?;
        }
        Ok(())
    }

    /// Puts this checkout on `origin`'s `reference` (its `HEAD` when
    /// `None`), discarding local changes: `fetch --quiet --depth=1 origin
    /// <ref>`, or a full fetch when git refuses the shallow one (a failure of
    /// kind `exit`), then `checkout --force FETCH_HEAD --`. HEAD is detached
    /// afterwards. For a cache over someone else's repository, where nothing
    /// local is worth keeping. A sha must be a full one: git fetches no
    /// abbreviated sha.
    ///
    /// # Errors
    /// A transport failure, git's failure from the full fetch or the
    /// checkout, or a refused reference.
    pub fn refresh_to_ref(&self, reference: Option<&str>) -> Result<(), GitFailure> {
        let reference = reference.unwrap_or("HEAD");
        positional("refresh_to_ref", "ref", reference)?;
        let fetch = FetchOptions::new().quiet(true).refspec(reference);
        match self.fetch("origin", &fetch.clone().depth(1)) {
            Ok(()) => {}
            Err(failure) if git_refused(&failure) => self.fetch("origin", &fetch)?,
            Err(failure) => return Err(failure),
        }
        self.exec(checkout_rev("refresh_to_ref", "FETCH_HEAD", true)?)
    }

    /// `url` at `reference` in `dest`: [`clone_at_ref`](Self::clone_at_ref)
    /// when `dest` holds no `.git`, else
    /// [`refresh_to_ref`](Self::refresh_to_ref) there. Calling it twice with
    /// the same arguments leaves the same tree, and the second call fetches
    /// only what the first did not. Give a sha in full: the first call takes
    /// an abbreviated one, and the second, which fetches it, fails. A client
    /// bound to a repository works on `dest` without that binding.
    ///
    /// # Errors
    /// As the two methods, and a checkout with no HEAD commit afterwards.
    pub fn cached_checkout(
        &self,
        url: &str,
        dest: impl AsRef<Path>,
        reference: Option<&str>,
    ) -> Result<CachedCheckout, GitFailure> {
        // Absolute, because git runs in `cwd` and would join it again.
        let dir = anchored(self.cwd().join(dest.as_ref()));
        let there = self.unbound_at(&dir);
        let existing = dir.join(".git").exists();
        if existing {
            there.refresh_to_ref(reference)?;
        } else {
            self.clone_at_ref(url, &dir, reference)?;
        }
        Ok(CachedCheckout {
            sha: there.exec(crate::verbs::write::head_sha(format!(
                "typed-git: cached_checkout: {} has no HEAD commit",
                dir.display()
            )))?,
            cloned: !existing,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::GitFailureKind;
    use command_seam::testing::{FakeRunner, key_of};
    use command_seam::{CommandResult, EnvMode, ProcessGroups};
    use std::sync::Arc;
    use std::time::Duration;

    fn git(answers: &[(&str, CommandResult)]) -> (Git, Arc<FakeRunner>) {
        let mut runner = FakeRunner::new();
        for (key, result) in answers {
            runner = runner.answer(key, result.clone());
        }
        let runner = Arc::new(runner);
        (Git::new("/r").with_runner(runner.clone()), runner)
    }

    /// A client whose every call answers `result`, and the runner to read
    /// the calls from.
    fn always(result: CommandResult) -> (Git, Arc<FakeRunner>) {
        let runner = Arc::new(FakeRunner::from_fn(move |_, _| Some(result.clone())));
        (Git::new("/r").with_runner(runner.clone()), runner)
    }

    fn ok() -> CommandResult {
        CommandResult::exited(0)
    }

    fn keys(runner: &FakeRunner) -> Vec<String> {
        runner.calls().iter().map(|c| key_of(&c.args)).collect()
    }

    fn env_of(runner: &FakeRunner, i: usize) -> Vec<(String, Option<String>)> {
        match &runner.calls()[i].opts.env {
            EnvMode::Extend(env) => env
                .iter()
                .map(|(k, v)| {
                    (
                        k.to_string_lossy().into_owned(),
                        v.as_ref().map(|v| v.to_string_lossy().into_owned()),
                    )
                })
                .collect(),
            _ => Vec::new(),
        }
    }

    fn refused<T: std::fmt::Debug>(r: Result<T, GitFailure>) -> String {
        let err = r.unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Refused, "{err:?}");
        err.to_string()
    }

    const NOT_A_REPO: &str =
        "fatal: not a git repository (or any of the parent directories): .git\n";

    // ── queries ─────────────────────────────────────────────────────────────

    #[test]
    fn remotes_reads_trimmed_names() {
        let (g, _) = git(&[("remote", ok().stdout("origin\n  upstream \n\n"))]);
        assert_eq!(g.remotes().unwrap(), ["origin", "upstream"]);
        let (g, _) = git(&[("remote", ok())]);
        assert!(g.remotes().unwrap().is_empty());
        let (g, _) = git(&[("remote", CommandResult::exited(128).stderr(NOT_A_REPO))]);
        assert_eq!(g.remotes().unwrap_err().kind(), GitFailureKind::NotARepo);
    }

    #[test]
    fn remote_get_url_and_urls_read_exit_2_as_absent() {
        let (g, r) = git(&[
            ("remote get-url origin", ok().stdout("https://a/x.git\n")),
            (
                "remote get-url --push origin",
                ok().stdout("ssh://p/x.git\n"),
            ),
            ("remote get-url nope", CommandResult::exited(2)),
            (
                "remote get-url --all origin",
                ok().stdout("https://a/x.git\nhttps://b/x.git\n"),
            ),
            (
                "remote get-url --all --push origin",
                ok().stdout("ssh://p\n"),
            ),
            ("remote get-url --all nope", CommandResult::exited(2)),
            (
                "remote get-url --all bad",
                CommandResult::exited(128).stderr(NOT_A_REPO),
            ),
        ]);
        let push = RemoteGetUrlOptions::new().push(true);
        let plain = RemoteGetUrlOptions::new();
        assert_eq!(
            g.remote_get_url("origin", &plain).unwrap().as_deref(),
            Some("https://a/x.git")
        );
        assert_eq!(
            g.remote_get_url("origin", &push).unwrap().as_deref(),
            Some("ssh://p/x.git")
        );
        assert_eq!(g.remote_get_url("nope", &plain).unwrap(), None);
        assert_eq!(
            g.remote_get_urls("origin", &plain).unwrap(),
            ["https://a/x.git", "https://b/x.git"]
        );
        assert_eq!(g.remote_get_urls("origin", &push).unwrap(), ["ssh://p"]);
        assert!(g.remote_get_urls("nope", &plain).unwrap().is_empty());
        assert_eq!(
            g.remote_get_urls("bad", &plain).unwrap_err().kind(),
            GitFailureKind::NotARepo
        );
        assert!(refused(g.remote_get_url("--upload-pack=x", &plain)).contains("remote_get_url"));
        assert!(refused(g.remote_get_urls("-x", &plain)).contains("remote_get_urls: name"));
        assert_eq!(r.calls().len(), 7);
    }

    #[test]
    fn remote_owner_repo_parses_the_url_of_origin_by_default() {
        let (g, _) = git(&[
            (
                "remote get-url origin",
                ok().stdout("git@github.com:acme/widgets.git\n"),
            ),
            ("remote get-url up", ok().stdout("/srv/git/widgets\n")),
            ("remote get-url none", CommandResult::exited(2)),
        ]);
        let c = g.remote_owner_repo(None).unwrap().unwrap();
        assert_eq!(
            (c.host.as_str(), c.owner.as_str(), c.repo.as_str()),
            ("github.com", "acme", "widgets")
        );
        assert_eq!(g.remote_owner_repo(Some("none")).unwrap(), None);
        assert_eq!(g.remote_owner_repo(Some("up")).unwrap(), None);
    }

    #[test]
    fn remote_head_reads_the_ref_row() {
        let key = "ls-remote --symref origin HEAD";
        let sha = "a".repeat(40);
        let cases = [
            (
                format!("ref: refs/heads/trunk\tHEAD\n{sha}\tHEAD\n"),
                Some("refs/heads/trunk"),
            ),
            (format!("{sha}\tHEAD\n"), None),
            (String::new(), None),
            // The twin's pattern: no whitespace in the name, the row exactly.
            ("ref: refs/heads/a b\tHEAD\n".to_string(), None),
            ("ref: refs/heads/x\tHEAD\r\n".to_string(), None),
            ("ref: \tHEAD\n".to_string(), None),
        ];
        for (out, want) in cases {
            let (g, _) = git(&[(key, ok().stdout(out.clone()))]);
            assert_eq!(g.remote_head("origin").unwrap().as_deref(), want, "{out:?}");
        }
        let (g, _) = git(&[(key, CommandResult::exited(128))]);
        assert!(g.remote_head("origin").is_err());
        refused(g.remote_head("-x"));
    }

    #[test]
    fn ls_remote_argv_and_rows() {
        let sha = "b".repeat(40);
        let (g, r) = always(ok().stdout(format!(
            "{sha}\trefs/heads/main\n\n{sha}\trefs/tags/v1\r\nnotab\n\tleading\n{sha}\ta\tb\n"
        )));
        let rows = g.ls_remote("origin", &LsRemoteOptions::new()).unwrap();
        g.ls_remote(
            "origin",
            &LsRemoteOptions::new().heads(true).tags(true).pattern("v*"),
        )
        .unwrap();
        assert_eq!(
            keys(&r),
            ["ls-remote origin", "ls-remote --heads --tags origin 'v*'"]
        );
        let got: Vec<(&str, &str)> = rows
            .iter()
            .map(|x| (x.sha.as_str(), x.refname.as_str()))
            .collect();
        assert_eq!(
            got,
            [
                (sha.as_str(), "refs/heads/main"),
                (sha.as_str(), "refs/tags/v1\r"),
                (sha.as_str(), "a\tb"),
            ]
        );
        refused(g.ls_remote("-x", &LsRemoteOptions::new()));
        assert!(
            refused(g.ls_remote("o", &LsRemoteOptions::new().pattern("--x")))
                .contains("ls_remote: pattern")
        );
    }

    // ── fetch ───────────────────────────────────────────────────────────────

    #[test]
    fn fetch_argv_keeps_the_twins_order() {
        let (g, r) = always(ok());
        g.fetch("origin", &FetchOptions::new()).unwrap();
        g.fetch(
            "origin",
            &FetchOptions::new()
                .quiet(true)
                .prune(true)
                .refmap("")
                .no_write_fetch_head(true)
                .depth(3)
                .no_tags(true)
                .refspec("main")
                .refspecs(["+refs/heads/*:refs/remotes/o/*"]),
        )
        .unwrap();
        g.fetch("origin", &FetchOptions::new().prune(false).refmap("+a:b"))
            .unwrap();
        g.fetch(
            "origin",
            &FetchOptions::new().depth(1).no_tags(true).refspec("main"),
        )
        .unwrap();
        assert_eq!(
            keys(&r),
            [
                "fetch origin",
                "fetch --quiet --prune --refmap= --no-write-fetch-head --depth=3 --no-tags origin main '+refs/heads/*:refs/remotes/o/*'",
                "fetch --no-prune --refmap=+a:b origin",
                "fetch --depth=1 --no-tags origin main",
            ]
        );
    }

    #[test]
    fn fetch_refuses_before_git_runs() {
        let (g, r) = always(ok());
        assert_eq!(
            refused(g.fetch("origin", &FetchOptions::new().depth(0))),
            "typed-git: fetch: depth must be a positive integer (got 0)"
        );
        refused(g.fetch("--upload-pack=touch x", &FetchOptions::new()));
        assert!(
            refused(g.fetch("origin", &FetchOptions::new().refspec("--all")))
                .contains("fetch: refspec")
        );
        assert!(r.calls().is_empty());
    }

    #[test]
    fn a_fetch_carries_the_clients_timeout_and_process_group() {
        let (g, r) = always(ok());
        let groups = ProcessGroups::new();
        g.with_timeout(Duration::from_secs(5))
            .with_process_group(&groups)
            .fetch("origin", &FetchOptions::new())
            .unwrap();
        let opts = &r.calls()[0].opts;
        assert_eq!(opts.timeout, Some(Duration::from_secs(5)));
        assert_eq!(opts.process_group.as_ref(), Some(&groups));
        assert_eq!(opts.cwd.as_deref(), Some(Path::new("/r")));
    }

    #[test]
    fn a_failed_fetch_is_the_classified_failure() {
        let (g, _) = always(
            CommandResult::exited(128)
                .stderr("fatal: unable to access 'https://h/x/': Could not resolve host: h\n"),
        );
        let err = g.fetch("origin", &FetchOptions::new()).unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::RemoteUnreachable);
    }

    #[test]
    fn fetch_many_argv_and_refusals() {
        let (g, r) = always(ok());
        g.fetch_many(&["a", "b"], &FetchManyOptions::new()).unwrap();
        g.fetch_many(
            &["a"],
            &FetchManyOptions::new()
                .quiet(true)
                .prune(false)
                .no_write_fetch_head(true)
                .no_tags(true)
                .jobs(4),
        )
        .unwrap();
        assert_eq!(
            keys(&r),
            [
                "fetch --multiple a b",
                "fetch --multiple --quiet --no-prune --no-write-fetch-head --no-tags --jobs=4 a",
            ]
        );
        let none: [&str; 0] = [];
        assert_eq!(
            refused(g.fetch_many(&none, &FetchManyOptions::new())),
            "typed-git: fetch_many: no remote given"
        );
        assert_eq!(
            refused(g.fetch_many(&["a"], &FetchManyOptions::new().jobs(0))),
            "typed-git: fetch_many: jobs must be a positive integer (got 0)"
        );
        refused(g.fetch_many(&["a", "-b"], &FetchManyOptions::new()));
        assert_eq!(r.calls().len(), 2);
    }

    // ── init and clone ──────────────────────────────────────────────────────

    #[test]
    fn init_and_clone_argv() {
        let (g, r) = always(ok());
        g.init(&InitOptions::new()).unwrap();
        g.init(
            &InitOptions::new()
                .quiet(true)
                .bare(true)
                .initial_branch("-odd")
                .path("store.git"),
        )
        .unwrap();
        g.clone_repo("/store.git", &CloneOptions::new()).unwrap();
        g.clone_repo(
            "/store.git",
            &CloneOptions::new().dest("m.git").mirror(true).quiet(true),
        )
        .unwrap();
        g.clone_repo(
            "/store.git",
            &CloneOptions::new()
                .dest("c")
                .single_branch(true)
                .no_tags(true)
                .no_checkout(true)
                .depth(1),
        )
        .unwrap();
        g.clone_repo(
            "/store.git",
            &CloneOptions::new().dest("b").bare(true).branch("v1"),
        )
        .unwrap();
        assert_eq!(
            keys(&r),
            [
                "init",
                "init --quiet --bare -b -odd store.git",
                "clone /store.git",
                "clone --quiet --mirror /store.git m.git",
                "clone --single-branch --no-tags --no-checkout --depth=1 /store.git c",
                "clone --bare --branch v1 /store.git b",
            ]
        );
        refused(g.init(&InitOptions::new().path("-x")));
        refused(g.clone_repo("--upload-pack=x", &CloneOptions::new()));
        assert!(
            refused(g.clone_repo("/s", &CloneOptions::new().dest("-d"))).contains("clone: dest")
        );
        assert_eq!(
            refused(g.clone_repo("/s", &CloneOptions::new().depth(0))),
            "typed-git: clone: depth must be a positive integer (got 0)"
        );
        assert_eq!(r.calls().len(), 6);
    }

    // ── push ────────────────────────────────────────────────────────────────

    #[test]
    fn push_flags_go_before_the_remote_then_every_refspec() {
        let (g, r) = always(ok());
        g.push(
            "origin",
            &["a:refs/heads/a", ":refs/heads/b"],
            &PushOptions::new().atomic(true).force_with_lease(vec![
                ForceLease::at("refs/heads/a", "abc"),
                ForceLease::absent("refs/heads/b"),
            ]),
        )
        .unwrap();
        g.push(
            "origin",
            &["HEAD:x"],
            &PushOptions::new().force_with_lease(ForceLease::at("refs/heads/x", "abc")),
        )
        .unwrap();
        g.push(
            "origin",
            &["HEAD:x"],
            &PushOptions::new().force_with_lease(ForceWithLease::Unpinned),
        )
        .unwrap();
        g.push(
            "origin",
            &["refs/heads/gone"],
            &PushOptions::new().delete(true),
        )
        .unwrap();
        g.push(
            "origin",
            &["gone"],
            &PushOptions::new()
                .delete(true)
                .force_with_lease(ForceLease::at("refs/heads/gone", "abc")),
        )
        .unwrap();
        g.push(
            "origin",
            &["gone"],
            &PushOptions::new()
                .delete(true)
                .force_with_lease(ForceWithLease::Unpinned),
        )
        .unwrap();
        assert_eq!(
            keys(&r),
            [
                "push --porcelain --atomic --force-with-lease=refs/heads/a:abc --force-with-lease=refs/heads/b: origin a:refs/heads/a :refs/heads/b",
                "push --porcelain --force-with-lease=refs/heads/x:abc origin HEAD:x",
                "push --porcelain --force-with-lease origin HEAD:x",
                "push --porcelain --delete origin refs/heads/gone",
                "push --porcelain --delete --force-with-lease=refs/heads/gone:abc origin gone",
                "push --porcelain --delete --force-with-lease origin gone",
            ]
        );
    }

    #[test]
    fn push_runs_in_the_c_locale() {
        let (g, r) = always(ok());
        g.with_env("LC_ALL", "de_DE.UTF-8")
            .push("origin", &["HEAD:x"], &PushOptions::new())
            .unwrap();
        assert!(env_of(&r, 0).contains(&("LC_ALL".into(), Some("C".into()))));
    }

    #[test]
    fn push_refuses_empty_lists_and_bad_leases_before_git_runs() {
        let (g, r) = always(ok());
        let none: [&str; 0] = [];
        assert_eq!(
            refused(g.push("origin", &none, &PushOptions::new())),
            "typed-git: push: refspec list is empty"
        );
        assert_eq!(
            refused(g.push(
                "origin",
                &["+HEAD:x"],
                &PushOptions::new().force_with_lease(Vec::<ForceLease>::new())
            )),
            "typed-git: push: force_with_lease list is empty"
        );
        assert_eq!(
            refused(force_with_lease_arg(&ForceLease::at("", "abc"))),
            "force-with-lease: ref is empty"
        );
        assert_eq!(
            refused(force_with_lease_arg(&ForceLease::at("refs/heads/x", ""))),
            "force-with-lease: empty expected oid for refs/heads/x; use None for \"absent\""
        );
        refused(g.push("--receive-pack=x", &["a"], &PushOptions::new()));
        refused(g.push("origin", &["-a"], &PushOptions::new()));
        assert!(r.calls().is_empty());
        assert_eq!(
            force_with_lease_arg(&ForceLease::at("refs/heads/x", "abc")).unwrap(),
            "--force-with-lease=refs/heads/x:abc"
        );
    }

    fn report(exit: i32, stdout: &str, stderr: &str) -> Result<PushReport, GitFailure> {
        let (g, _) = always(
            CommandResult::exited(exit)
                .stdout(stdout.to_string())
                .stderr(stderr.to_string()),
        );
        g.push("origin", &["HEAD:x"], &PushOptions::new())
    }

    #[test]
    fn accepted_and_rejected_lines_read_into_fields() {
        let sha = "c".repeat(40);
        let out = format!(
            "To /s.git\n*\t{sha}:refs/heads/x\t[new branch]\n \trefs/heads/y:refs/heads/y\t1..2\r\n\
             +\ta:refs/heads/z\t1...2 (forced update)\n-\t:refs/heads/gone\t[deleted]\n\
             =\tHEAD:refs/heads/w\t[up to date]\nDone\n"
        );
        let r = report(0, &out, "").unwrap();
        let got: Vec<_> = r
            .refs
            .iter()
            .map(|x| {
                (
                    x.flag.as_char(),
                    x.src.as_str(),
                    x.dst.as_str(),
                    x.summary.as_str(),
                    x.raw_reason.as_deref(),
                    x.rejection,
                    x.detail.as_deref(),
                )
            })
            .collect();
        assert_eq!(
            got,
            [
                (
                    '*',
                    sha.as_str(),
                    "refs/heads/x",
                    "[new branch]",
                    None,
                    None,
                    None
                ),
                (
                    ' ',
                    "refs/heads/y",
                    "refs/heads/y",
                    "1..2",
                    None,
                    None,
                    None
                ),
                (
                    '+',
                    "a",
                    "refs/heads/z",
                    "1...2",
                    Some("forced update"),
                    None,
                    None
                ),
                ('-', "", "refs/heads/gone", "[deleted]", None, None, None),
                (
                    '=',
                    "HEAD",
                    "refs/heads/w",
                    "[up to date]",
                    None,
                    None,
                    None
                ),
            ]
        );
        // A pair with no colon reads as the twin's `slice` reads it.
        let r = report(0, "*\tabc\t[new branch]\n", "").unwrap();
        assert_eq!(
            (r.refs[0].src.as_str(), r.refs[0].dst.as_str()),
            ("ab", "abc")
        );
        // An inner carriage return is no line, as JavaScript's `.` reads it.
        assert!(report(0, "*\ta:b\tx\ry\n", "").unwrap().refs.is_empty());
    }

    /// What a remote prints, by git version: the twin's `CANNED` table.
    const CANNED: &[(&str, &str, &str, PushRejection)] = &[
        (
            "older git: <ref>/child clash, failed to update ref + exists detail",
            "!\tabc:refs/heads/d\t[remote rejected] (failed to update ref)",
            "remote: error: cannot lock ref 'refs/heads/d': 'refs/heads/d/child' exists; cannot create 'refs/heads/d'        \n",
            PushRejection::RefConflict,
        ),
        (
            "git 2.53: <ref>/child clash, refname conflict with no detail",
            "!\tabc:refs/heads/d\t[remote rejected] (refname conflict)",
            "",
            PushRejection::RefConflict,
        ),
        (
            "git 2.54: <ref>/child clash, refname conflict with the detail",
            "!\tabc:refs/heads/d\t[remote rejected] (refname conflict)",
            "remote: error: cannot lock ref 'refs/heads/d': 'refs/heads/d/child' exists; cannot create 'refs/heads/d'        \n",
            PushRejection::RefConflict,
        ),
        (
            "older git: ref moved, failed to update ref + but expected",
            "!\tabc:refs/heads/x\t[remote rejected] (failed to update ref)",
            "remote: error: cannot lock ref 'refs/heads/x': is at 1111111 but expected 2222222\n",
            PushRejection::LockFailed,
        ),
        (
            "older git: ref deleted, failed to update ref + unable to resolve",
            "!\tabc:refs/heads/x\t[remote rejected] (failed to update ref)",
            "remote: error: cannot lock ref 'refs/heads/x': unable to resolve reference 'refs/heads/x'\n",
            PushRejection::LockFailed,
        ),
        (
            "older git: ref created, failed to update ref + reference already exists",
            "!\tabc:refs/heads/x\t[remote rejected] (failed to update ref)",
            "remote: error: cannot lock ref 'refs/heads/x': reference already exists\n",
            PushRejection::AlreadyExists,
        ),
        (
            "failed to update ref with no detail is not a race",
            "!\tabc:refs/heads/x\t[remote rejected] (failed to update ref)",
            "",
            PushRejection::Other,
        ),
        (
            "older git: stale .lock, failed to update ref + Unable to create lock",
            "!\tabc:refs/heads/x\t[remote rejected] (failed to update ref)",
            "remote: error: cannot lock ref 'refs/heads/x': Unable to create '/s.git/refs/heads/x.lock': File exists.\n",
            PushRejection::Other,
        ),
        (
            "git 2.53: ref moved, incorrect old value provided with no detail",
            "!\tabc:refs/heads/x\t[remote rejected] (incorrect old value provided)",
            "",
            PushRejection::LockFailed,
        ),
        (
            "git 2.53: ref deleted, reference does not exist with no detail",
            "!\tabc:refs/heads/x\t[remote rejected] (reference does not exist)",
            "",
            PushRejection::LockFailed,
        ),
        (
            "git 2.53: stale .lock reads exactly like a lost create",
            "!\tabc:refs/heads/x\t[remote rejected] (reference already exists)",
            "",
            PushRejection::AlreadyExists,
        ),
        (
            "git 2.54: stale .lock, told apart by the detail",
            "!\tabc:refs/heads/x\t[remote rejected] (reference already exists)",
            "remote: error: cannot lock ref 'refs/heads/x': Unable to create '/s.git/./refs/heads/x.lock': File exists.        \nremote: \nremote: Another git process seems to be running in this repository        \n",
            PushRejection::Other,
        ),
        (
            "git 2.53/2.54: unwritable refs directory",
            "!\tabc:refs/heads/ro/y\t[remote rejected] (failed to update refs)",
            "remote: error: cannot lock ref 'refs/heads/ro/y': Unable to create '/s.git/./refs/heads/ro/y.lock': Permission denied        \n",
            PushRejection::Other,
        ),
        (
            "a host that puts the lock error in the reason",
            "!\trefs/heads/x:refs/heads/x\t[remote rejected] (cannot lock ref 'refs/heads/x': is at 1111111 but expected 2222222)",
            "",
            PushRejection::LockFailed,
        ),
        (
            "a host hook with its own name",
            "!\trefs/heads/x:refs/heads/x\t[remote rejected] (protected branch hook declined)",
            "",
            PushRejection::HookDeclined,
        ),
        (
            "an existing tag",
            "!\trefs/tags/t:refs/tags/t\t[rejected] (already exists)",
            "",
            PushRejection::TagExists,
        ),
        (
            "a value that is not a commit",
            "!\tabc:refs/heads/x\t[rejected] (needs force)",
            "",
            PushRejection::NonFastForward,
        ),
        (
            "the collateral ref of a failed --atomic push at the remote",
            "!\tabc:refs/heads/m1\t[remote rejected] (atomic transaction failed)",
            "",
            PushRejection::AtomicFailed,
        ),
        (
            "--force-if-includes",
            "!\trefs/heads/x:refs/heads/x\t[rejected] (remote ref updated since checkout)",
            "",
            PushRejection::Stale,
        ),
        (
            "a detail for another ref does not apply",
            "!\tabc:refs/heads/x\t[remote rejected] (failed to update ref)",
            "remote: error: cannot lock ref 'refs/heads/y': is at 1111111 but expected 2222222\n",
            PushRejection::Other,
        ),
    ];

    #[test]
    fn canned_wordings_read_as_their_rejection() {
        for (name, line, stderr, want) in CANNED {
            let r = report(1, &format!("To /s.git\n{line}\nDone\n"), stderr).unwrap();
            assert_eq!(r.refs.len(), 1, "{name}");
            assert_eq!(r.refs[0].flag, PushFlag::Rejected, "{name}");
            assert_eq!(r.refs[0].rejection, Some(*want), "{name}");
        }
    }

    #[test]
    fn the_detail_is_the_lock_line_without_prefix_or_padding() {
        let r = report(
            1,
            "!\tabc:refs/heads/x\t[remote rejected] (failed to update ref)\n",
            "remote: error: cannot lock ref 'refs/heads/x': is at 1 but expected 2        \n",
        )
        .unwrap();
        assert_eq!(
            r.refs[0].detail.as_deref(),
            Some("cannot lock ref 'refs/heads/x': is at 1 but expected 2")
        );
        // A lock line after a progress carriage return still starts a line.
        let r = report(
            1,
            "!\tabc:refs/heads/x\t[remote rejected] (failed to update ref)\n",
            "remote: Resolving 50%\rremote: error: cannot lock ref 'refs/heads/x': is at 1 but expected 2\r\n",
        )
        .unwrap();
        assert_eq!(
            r.refs[0].detail.as_deref(),
            Some("cannot lock ref 'refs/heads/x': is at 1 but expected 2")
        );
        assert_eq!(r.refs[0].rejection, Some(PushRejection::LockFailed));
    }

    #[test]
    fn each_rejected_copy_of_a_ref_gets_its_own_lock_line() {
        let r = report(
            1,
            "To /one.git\n!\tabc:refs/heads/x\t[remote rejected] (failed to update ref)\nDone\n\
             To /two.git\n*\tabc:refs/heads/x\t[new branch]\nDone\n\
             To /three.git\n!\tabc:refs/heads/x\t[remote rejected] (failed to update ref)\nDone\n",
            "remote: error: cannot lock ref 'refs/heads/x': is at 1 but expected 2\n\
             remote: error: cannot lock ref 'refs/heads/x': Unable to create '/three.git/refs/heads/x.lock': File exists.\n",
        )
        .unwrap();
        let got: Vec<_> = r
            .refs
            .iter()
            .map(|x| (x.flag, x.rejection, x.detail.as_deref()))
            .collect();
        assert_eq!(
            got,
            [
                (
                    PushFlag::Rejected,
                    Some(PushRejection::LockFailed),
                    Some("cannot lock ref 'refs/heads/x': is at 1 but expected 2")
                ),
                (PushFlag::New, None, None),
                (
                    PushFlag::Rejected,
                    Some(PushRejection::Other),
                    Some(
                        "cannot lock ref 'refs/heads/x': Unable to create '/three.git/refs/heads/x.lock': File exists."
                    )
                ),
            ]
        );
    }

    #[test]
    fn exit_1_without_a_rejected_ref_line_fails() {
        let err = report(1, "", "error: failed to push some refs to '/s.git'\n").unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Exit);
        assert!(err.to_string().starts_with("git push: "), "{err}");
        // An accepted line does not save it either.
        let err = report(1, "*\ta:b\t[new branch]\n", "error: x\n").unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Exit);
        let err = report(
            128,
            "",
            "fatal: 'nope' does not appear to be a git repository\n",
        )
        .unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::NoRemote);
    }

    #[test]
    fn every_rejection_has_its_reference_entry() {
        for kind in PushRejection::ALL {
            let info = kind.info();
            assert!(info.message.ends_with('.'), "{kind}");
            assert!(!info.explanation.is_empty(), "{kind}");
            assert!(info.hint.ends_with('.'), "{kind}");
            let docs = info.docs.strip_prefix("https://git-scm.com/docs/").unwrap();
            let (page, anchor) = docs.split_once('#').unwrap();
            assert!(
                page.chars().all(|c| c.is_ascii_lowercase() || c == '-'),
                "{kind}"
            );
            assert!(!anchor.is_empty() && !anchor.contains(char::is_whitespace));
        }
        assert_eq!(
            PushRejection::NonFastForward.to_string(),
            "non-fast-forward"
        );
        assert_eq!(PushFlag::UpToDate.as_char(), '=');
    }

    // ── remote setup ────────────────────────────────────────────────────────

    #[test]
    fn remote_add_set_head_and_set_branches_argv() {
        let (g, r) = always(ok());
        g.remote_add("up", "https://h/x.git").unwrap();
        g.remote_set_head("origin", &RemoteSetHead::Branch("main".into()))
            .unwrap();
        g.remote_set_head("origin", &RemoteSetHead::Auto).unwrap();
        g.remote_set_head("origin", &RemoteSetHead::Delete).unwrap();
        g.remote_set_branches(
            "origin",
            &["main", "release/*"],
            &RemoteSetBranchesOptions::new(),
        )
        .unwrap();
        g.remote_set_branches(
            "origin",
            &["dev"],
            &RemoteSetBranchesOptions::new().add_branches(true),
        )
        .unwrap();
        assert_eq!(
            keys(&r),
            [
                "remote add up https://h/x.git",
                "remote set-head origin main",
                "remote set-head origin --auto",
                "remote set-head origin --delete",
                "remote set-branches origin main 'release/*'",
                "remote set-branches --add origin dev",
            ]
        );
        let none: [&str; 0] = [];
        assert_eq!(
            refused(g.remote_set_branches("origin", &none, &RemoteSetBranchesOptions::new())),
            "typed-git: remote_set_branches: branches is empty"
        );
        refused(g.remote_add("-x", "u"));
        refused(g.remote_add("x", "--upload-pack=y"));
        refused(g.remote_set_head("o", &RemoteSetHead::Branch("-b".into())));
        refused(g.remote_set_branches("o", &["-b"], &RemoteSetBranchesOptions::new()));
        assert_eq!(r.calls().len(), 6);
    }

    // ── composed ────────────────────────────────────────────────────────────

    #[test]
    fn pull_argv_keeps_the_twins_order() {
        let (g, r) = always(ok());
        g.pull(&PullOptions::new()).unwrap();
        g.pull(
            &PullOptions::new()
                .quiet(true)
                .autostash(true)
                .rebase(true)
                .no_ff(true)
                .ff_only(true)
                .remote("origin")
                .refspec("main")
                .refspec("next"),
        )
        .unwrap();
        g.pull(&PullOptions::new().rebase(false).remote("up"))
            .unwrap();
        assert_eq!(
            keys(&r),
            [
                "pull --no-edit",
                "pull --no-edit --ff-only --no-ff --rebase --autostash --quiet origin main next",
                "pull --no-edit --no-rebase up",
            ]
        );
        assert_eq!(
            refused(g.pull(&PullOptions::new().refspec("main"))),
            "typed-git: pull: a refspec needs a remote"
        );
        assert!(refused(g.pull(&PullOptions::new().remote("-x"))).contains("pull: remote"));
        assert!(
            refused(g.pull(&PullOptions::new().remote("o").refspec("--all")))
                .contains("pull: refspec")
        );
        assert_eq!(r.calls().len(), 3);
    }

    #[test]
    fn remotes_with_urls_groups_fetch_and_push_lines_in_git_order() {
        let (g, _) = git(&[(
            "remote -v",
            ok().stdout(
                "upstream\thttps://u/x.git (fetch)\n\
                 upstream\thttps://u/x.git (push)\n\
                 origin\tgit@h:o/r.git (fetch) [blob:none]\r\n\
                 origin\tssh://p/one (push)\n\
                 origin\tssh://p/two (push)\n\
                 noise without a tab\n\
                 spaced\t/path with spaces (fetch)\n",
            ),
        )]);
        let urls = |n: &str, f: &[&str], p: &[&str]| RemoteUrls {
            name: n.into(),
            fetch_urls: f.iter().map(|s| (*s).to_string()).collect(),
            push_urls: p.iter().map(|s| (*s).to_string()).collect(),
        };
        assert_eq!(
            g.remotes_with_urls().unwrap(),
            [
                urls("upstream", &["https://u/x.git"], &["https://u/x.git"]),
                urls(
                    "origin",
                    &["git@h:o/r.git"],
                    &["ssh://p/one", "ssh://p/two"]
                ),
                urls("spaced", &["/path with spaces"], &[]),
            ]
        );
        let (g, _) = git(&[("remote -v", ok())]);
        assert_eq!(g.remotes_with_urls().unwrap(), []);
        let (g, _) = git(&[("remote -v", CommandResult::exited(128).stderr(NOT_A_REPO))]);
        assert_eq!(
            g.remotes_with_urls().unwrap_err().kind(),
            GitFailureKind::NotARepo
        );
    }

    #[test]
    fn push_upstream_pushes_head_by_name_and_never_prompts() {
        let (g, r) = git(&[
            ("branch --show-current", ok().stdout("feat/x\n")),
            ("config --get branch.feat/x.remote", ok().stdout("origin\n")),
            (
                "config --get branch.feat/x.merge",
                ok().stdout("refs/heads/feat/x\n"),
            ),
            (
                "push --porcelain --atomic origin HEAD:refs/heads/feat/x",
                ok().stdout("To /o.git\n \tHEAD:refs/heads/feat/x\tabc..def\nDone\n"),
            ),
        ]);
        assert_eq!(
            g.upstream_of_head().unwrap(),
            Some(Upstream {
                remote: "origin".into(),
                merge: "refs/heads/feat/x".into()
            })
        );
        let report = g
            .push_upstream(&PushOptions::new().atomic(true))
            .unwrap()
            .unwrap();
        assert_eq!(report.refs.len(), 1);
        let env = env_of(&r, 6);
        assert!(env.contains(&("GIT_TERMINAL_PROMPT".into(), Some("0".into()))));
        assert!(env.contains(&("LC_ALL".into(), Some("C".into()))));
    }

    #[test]
    fn without_an_upstream_push_upstream_pushes_nothing() {
        let (g, r) = git(&[("branch --show-current", ok().stdout("\n"))]);
        assert_eq!(g.upstream_of_head().unwrap(), None);
        assert_eq!(g.push_upstream(&PushOptions::new()).unwrap(), None);
        let (g, r2) = git(&[
            ("branch --show-current", ok().stdout("main\n")),
            ("config --get branch.main.remote", ok().stdout("origin\n")),
            ("config --get branch.main.merge", CommandResult::exited(1)),
        ]);
        assert_eq!(g.upstream_of_head().unwrap(), None);
        assert_eq!(g.push_upstream(&PushOptions::new()).unwrap(), None);
        for k in keys(&r).iter().chain(keys(&r2).iter()) {
            assert!(!k.starts_with("push"), "{k}");
        }
    }

    #[test]
    fn clone_at_ref_falls_back_only_when_git_refused() {
        let shallow = "clone --quiet --depth=1 --branch abc123 /o /c";
        let (g, r) = git(&[
            (
                shallow,
                CommandResult::exited(128).stderr("fatal: Remote branch abc123 not found\n"),
            ),
            ("clone --quiet /o /c", ok()),
            ("checkout abc123 --", ok()),
        ]);
        g.clone_at_ref("/o", "/c", Some("abc123")).unwrap();
        assert_eq!(
            keys(&r),
            [shallow, "clone --quiet /o /c", "checkout abc123 --"]
        );
        assert_eq!(r.calls()[2].opts.cwd.as_deref(), Some(Path::new("/c")));

        let (g, r) = git(&[("clone --quiet /o c", ok())]);
        g.clone_at_ref("/o", "c", None).unwrap();
        assert_eq!(keys(&r), ["clone --quiet /o c"]);

        let (g, r) = git(&[(
            shallow,
            command_seam::testing::fake_never_exited(command_seam::StopReason::Timeout),
        )]);
        assert_eq!(
            g.clone_at_ref("/o", "/c", Some("abc123"))
                .unwrap_err()
                .kind(),
            GitFailureKind::Timeout
        );
        assert_eq!(r.calls().len(), 1);
        assert!(refused(g.clone_at_ref("/o", "/c", Some("-b"))).contains("clone_at_ref: ref"));
        refused(g.clone_at_ref("-o", "/c", None));
        refused(g.clone_at_ref("/o", "-c", None));
        assert_eq!(r.calls().len(), 1);
    }

    #[test]
    fn refresh_to_ref_fetches_shallow_then_full_and_forces_fetch_head() {
        let (g, r) = git(&[
            (
                "fetch --quiet --depth=1 origin HEAD",
                CommandResult::exited(128),
            ),
            ("fetch --quiet origin HEAD", ok()),
            ("checkout --force FETCH_HEAD --", ok()),
        ]);
        g.refresh_to_ref(None).unwrap();
        assert_eq!(
            keys(&r),
            [
                "fetch --quiet --depth=1 origin HEAD",
                "fetch --quiet origin HEAD",
                "checkout --force FETCH_HEAD --",
            ]
        );
        assert!(refused(g.refresh_to_ref(Some("-x"))).contains("refresh_to_ref"));

        let (g, r) = git(&[(
            "fetch --quiet --depth=1 origin v1",
            command_seam::testing::fake_never_exited(command_seam::StopReason::Timeout),
        )]);
        assert_eq!(
            g.refresh_to_ref(Some("v1")).unwrap_err().kind(),
            GitFailureKind::Timeout
        );
        assert_eq!(r.calls().len(), 1);
    }

    #[test]
    fn cached_checkout_fails_on_a_checkout_with_no_head_commit() {
        let dir = std::env::temp_dir().join(format!("tg-cached-{}", std::process::id()));
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        let (g, r) = git(&[
            ("fetch --quiet --depth=1 origin HEAD", ok()),
            ("checkout --force FETCH_HEAD --", ok()),
            ("rev-parse --verify --quiet HEAD", CommandResult::exited(1)),
        ]);
        let err = g.cached_checkout("/o", &dir, None).unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Exit, "{err:?}");
        assert!(
            err.to_string()
                .contains(&format!("{} has no HEAD commit", dir.display())),
            "{err}"
        );
        assert!(
            r.calls()
                .iter()
                .all(|c| c.opts.cwd.as_deref() == Some(&*dir))
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
