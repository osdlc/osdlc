//! Objects, trees and ref plumbing: `cat-file`, `ls-tree`, `hash-object`,
//! `mktree`, `commit-tree`, `read-tree`, `write-tree`, `update-ref`,
//! `for-each-ref` and `merge-tree`.
//!
//! None of these verbs passes `--` after its revisions. `ls-tree` takes one
//! only before pathspecs, as the twin does; `merge-tree` refuses it (exit
//! 129); and none of these commands reads a revision as a path, so a branch
//! named like a folder (`next` beside `next/`) needs no fence here. The
//! real-git tests check each one against such a branch.

use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::OsString;
use std::fmt;
use std::iter::FusedIterator;
use std::path::Path;

use command_seam::CommandResult;

use crate::failure::GitFailure;
use crate::features::GitFeature;
use crate::verb::{GitVerb, Unreadable, answered, nul_fields, positional, quoted, split_lines};
use crate::{CallOptions, Git, RefRow};

// ── shared types ────────────────────────────────────────────────────────────

/// A git object type: what `ls-tree` prints, what a tree mode stands for, and
/// what `hash-object -t` takes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ObjectType {
    /// File content.
    Blob,
    /// A directory listing.
    Tree,
    /// A commit; in a tree, a submodule's commit.
    Commit,
    /// An annotated tag.
    Tag,
}

impl ObjectType {
    /// The type as git writes it: `blob`, `tree`, `commit`, `tag`.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Blob => "blob",
            Self::Tree => "tree",
            Self::Commit => "commit",
            Self::Tag => "tag",
        }
    }

    fn from_git(text: &str) -> Option<Self> {
        match text {
            "blob" => Some(Self::Blob),
            "tree" => Some(Self::Tree),
            "commit" => Some(Self::Commit),
            "tag" => Some(Self::Tag),
            _ => None,
        }
    }
}

impl fmt::Display for ObjectType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// A repository's object format (`extensions.objectFormat`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ObjectFormat {
    /// 40-hex-digit ids, the default.
    Sha1,
    /// 64-hex-digit ids.
    Sha256,
}

impl ObjectFormat {
    /// The format as git writes it: `sha1` or `sha256`.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Sha1 => "sha1",
            Self::Sha256 => "sha256",
        }
    }

    /// The empty tree's id in this format: the tree to diff against for
    /// "everything added", which exists in every repository without being
    /// written. The twin's `emptyTreeId(format)`.
    pub const fn empty_tree_id(self) -> &'static str {
        match self {
            Self::Sha1 => EMPTY_TREE_SHA1,
            Self::Sha256 => EMPTY_TREE_SHA256,
        }
    }
}

impl fmt::Display for ObjectFormat {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// The empty tree's id in a SHA-1 repository.
pub const EMPTY_TREE_SHA1: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/// The empty tree's id in a SHA-256 repository.
pub const EMPTY_TREE_SHA256: &str =
    "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321";

/// A full object id in either hash format: 40 lower-case hex digits (SHA-1)
/// or 64 (SHA-256).
fn is_full_sha(text: &str) -> bool {
    (text.len() == 40 || text.len() == 64)
        && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The one sha a plumbing verb prints. Anything else is unreadable rather
/// than read as an id.
fn sha_reply(r: &CommandResult) -> Result<String, Unreadable> {
    let out = r.stdout_lossy();
    let sha = out.trim();
    if is_full_sha(sha) {
        Ok(sha.to_string())
    } else {
        Err(Unreadable::output())
    }
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

// ── for-each-ref ────────────────────────────────────────────────────────────

/// The [`Git::for_each_ref`] format that [`Git::refs`] and [`parse_ref_rows`]
/// read: sha, TAB, full refname.
pub const REF_FORMAT: &str = "%(objectname)%09%(refname)";

/// Options for [`Git::for_each_ref`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct ForEachRefOptions {
    format: Option<String>,
    sort: Option<String>,
    count: Option<usize>,
    contains: Option<String>,
}

impl ForEachRefOptions {
    /// The default format, [`REF_FORMAT`], and no sort, cap or filter.
    pub fn new() -> Self {
        Self::default()
    }

    /// `--format=<format>`, in place of [`REF_FORMAT`].
    #[must_use]
    pub fn format(mut self, format: impl Into<String>) -> Self {
        self.format = Some(format.into());
        self
    }

    /// `--sort=<key>`, such as `-committerdate`.
    #[must_use]
    pub fn sort(mut self, key: impl Into<String>) -> Self {
        self.sort = Some(key.into());
        self
    }

    /// `--count=<n>`: at most `n` rows. git reads `--count=0` as no limit,
    /// so 0 is refused.
    #[must_use]
    pub fn count(mut self, n: usize) -> Self {
        self.count = Some(n);
        self
    }

    /// `--contains=<commit>`: only refs whose history includes it.
    #[must_use]
    pub fn contains(mut self, commit: impl Into<String>) -> Self {
        self.contains = Some(commit.into());
        self
    }
}

/// [`Git::for_each_ref`] rows in the default format, split into
/// [`RefRow`]s.
///
/// Split at the first tab: a refname cannot contain one, but a caller-chosen
/// format could, and splitting on every tab would silently truncate. A row
/// with no tab, or one that starts with it, is skipped.
pub fn parse_ref_rows<I, S>(rows: I) -> Vec<RefRow>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    rows.into_iter()
        .filter_map(|row| {
            let row = row.as_ref();
            match row.find('\t') {
                Some(tab) if tab > 0 => Some(RefRow {
                    sha: row[..tab].to_string(),
                    refname: row[tab + 1..].to_string(),
                }),
                _ => None,
            }
        })
        .collect()
}

/// `git for-each-ref` rows, one per line, verbatim.
///
/// `absent: []`: a pattern matching nothing is exit 0 with empty stdout, so
/// `[]` means "no such refs". Outside a repository, and for an unknown format
/// or sort field, git exits 128 and this fails.
///
/// Lines rather than parsed rows because the format is the caller's: the
/// default gives sha-TAB-refname, which [`parse_ref_rows`] splits.
fn for_each_ref(
    patterns: &[&str],
    opts: &ForEachRefOptions,
) -> Result<GitVerb<Vec<String>>, GitFailure> {
    let format = opts.format.as_deref().unwrap_or(REF_FORMAT);
    let mut argv = vec![
        OsString::from("for-each-ref"),
        format!("--format={format}").into(),
    ];
    if let Some(sort) = &opts.sort {
        argv.push(format!("--sort={sort}").into());
    }
    match opts.count {
        Some(0) => {
            return Err(GitFailure::refused(
                "typed-git: for_each_ref: count must be a positive integer (got 0)".to_string(),
            ));
        }
        Some(count) => argv.push(format!("--count={count}").into()),
        None => {}
    }
    if let Some(contains) = &opts.contains {
        argv.push(format!("--contains={contains}").into());
    }
    for pattern in patterns {
        argv.push(positional("for_each_ref", "pattern", pattern)?);
    }
    Ok(GitVerb::new(argv, &[], |r| {
        Ok(if answered(r) {
            split_lines(&r.stdout_lossy())
        } else {
            Vec::new()
        })
    }))
}

// ── ls-tree ─────────────────────────────────────────────────────────────────

/// One row of `git ls-tree`.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct TreeEntry {
    /// The six-digit mode, verbatim: `100644`, `100755`, `040000`, `160000`.
    pub mode: String,
    /// The object's type: a blob, a tree, or a submodule's commit.
    pub object_type: ObjectType,
    /// The object's sha.
    pub sha: String,
    /// Blob size in bytes: set only under [`LsTreeOptions::long`], and only
    /// for a blob. `--long` prints `-` for a tree or submodule, which reads
    /// back as `None` rather than a made-up zero.
    pub size_bytes: Option<u64>,
    /// The path, `/`-separated, whole: `-z` keeps a name with spaces, tabs or
    /// newlines as it is. It is from the client's directory, as `ls-tree`
    /// prints it, which is the tree's root for a client at the top of a
    /// checkout or in a bare store.
    pub path: String,
}

/// Options for [`Git::ls_tree`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct LsTreeOptions {
    recursive: bool,
    long: bool,
    paths: Vec<String>,
}

impl LsTreeOptions {
    /// The rev's own entries, without sizes, every path.
    pub fn new() -> Self {
        Self::default()
    }

    /// `-r`: descend into subtrees, so only blobs (and submodule commits)
    /// come back.
    #[must_use]
    pub fn recursive(mut self, recursive: bool) -> Self {
        self.recursive = recursive;
        self
    }

    /// `--long`: include each blob's size.
    #[must_use]
    pub fn long(mut self, long: bool) -> Self {
        self.long = long;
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

/// `<mode> <type> <sha>[ <size>]\t<path>` records into [`TreeEntry`] rows.
fn tree_entries(r: &CommandResult) -> Result<Vec<TreeEntry>, Unreadable> {
    let mut out = Vec::new();
    for record in nul_fields(r) {
        // The TAB is the only separator that cannot appear in the metadata
        // half, and a path may contain spaces, so split there first and never
        // on whitespace alone.
        let Some(tab) = record.iter().position(|b| *b == b'\t') else {
            continue;
        };
        let meta = String::from_utf8_lossy(&record[..tab]);
        let mut fields = meta.split_whitespace();
        let (Some(mode), Some(kind), Some(sha)) = (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        let object_type = ObjectType::from_git(kind).ok_or_else(|| {
            Unreadable::saying(format!("typed-git: ls_tree: unknown object type {kind:?}"))
        })?;
        out.push(TreeEntry {
            mode: mode.to_string(),
            object_type,
            sha: sha.to_string(),
            // `--long` writes `-` where a size makes no sense (tree, submodule).
            size_bytes: fields.next().and_then(|size| size.parse().ok()),
            path: text(&record[tab + 1..]),
        });
    }
    Ok(out)
}

/// The entries of a tree at a rev (`git ls-tree -z`).
///
/// `absent: []`: a pathspec matching nothing is exit 0 with empty stdout, so
/// `[]` means "no such entries"; a rev that does not resolve exits 128 and
/// fails, so an unreadable rev cannot read as "the tree is empty".
fn ls_tree(rev: &str, opts: &LsTreeOptions) -> Result<GitVerb<Vec<TreeEntry>>, GitFailure> {
    let mut argv = vec![OsString::from("ls-tree"), "-z".into()];
    if opts.recursive {
        argv.push("-r".into());
    }
    if opts.long {
        argv.push("--long".into());
    }
    argv.push(positional("ls_tree", "rev", rev)?);
    if !opts.paths.is_empty() {
        argv.push("--".into());
        argv.extend(opts.paths.iter().map(OsString::from));
    }
    Ok(GitVerb::new(argv, &[], tree_entries))
}

// ── objects ─────────────────────────────────────────────────────────────────

/// Write a commit object for `tree` and print its sha (`git commit-tree`).
///
/// It writes an object and no ref, and leaves the index and working tree
/// alone. git needs an author and committer identity; without one it exits
/// 128 and this fails. `absent: []`, and a reply that is not a sha fails.
fn commit_tree(tree: &str, parents: &[&str], message: &str) -> Result<GitVerb<String>, GitFailure> {
    let mut argv = vec![
        OsString::from("commit-tree"),
        positional("commit_tree", "tree", tree)?,
    ];
    for parent in parents {
        argv.push("-p".into());
        argv.push(positional("commit_tree", "parent", parent)?);
    }
    // Its own argv element after `-m`, so a message that starts with a dash
    // is still the value.
    argv.push("-m".into());
    argv.push(message.into());
    Ok(GitVerb::new(argv, &[], sha_reply))
}

/// Load `rev`'s tree into the index (`git read-tree <rev>`), replacing it.
/// `absent: []`.
fn read_tree(rev: &str) -> Result<GitVerb<()>, GitFailure> {
    Ok(GitVerb::new(
        [
            OsString::from("read-tree"),
            positional("read_tree", "rev", rev)?,
        ],
        &[],
        |_| Ok(()),
    ))
}

/// Write the index as a tree object and print its sha (`git write-tree`).
/// A conflicted index makes git exit 128 and this fails. `absent: []`.
fn write_tree() -> GitVerb<String> {
    GitVerb::new(["write-tree"], &[], sha_reply)
}

/// Options for [`Git::hash_object`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct HashObjectOptions {
    write: bool,
    object_type: Option<ObjectType>,
}

impl HashObjectOptions {
    /// A blob, computed and not stored.
    pub fn new() -> Self {
        Self::default()
    }

    /// `-w`: also write the object into the object store; without it only
    /// the sha is computed.
    #[must_use]
    pub fn write(mut self, write: bool) -> Self {
        self.write = write;
        self
    }

    /// `-t <type>`: hash the content as this object type rather than a
    /// blob. git checks that a tree, commit or tag is well formed; empty
    /// content as a tree is the empty tree.
    #[must_use]
    pub fn object_type(mut self, object_type: ObjectType) -> Self {
        self.object_type = Some(object_type);
        self
    }
}

/// Options for [`Git::hash_object_file`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct HashObjectFileOptions {
    write: bool,
    object_type: Option<ObjectType>,
    no_filters: bool,
}

impl HashObjectFileOptions {
    /// A blob, filtered as `git add` would, computed and not stored.
    pub fn new() -> Self {
        Self::default()
    }

    /// `-w`: also write the object into the object store.
    #[must_use]
    pub fn write(mut self, write: bool) -> Self {
        self.write = write;
        self
    }

    /// `-t <type>`: hash the file as this object type rather than a blob.
    #[must_use]
    pub fn object_type(mut self, object_type: ObjectType) -> Self {
        self.object_type = Some(object_type);
        self
    }

    /// `--no-filters`: hash the file's bytes as they are. Without it git
    /// first applies what `git add` would: the clean filters and end-of-line
    /// conversion its attributes and `core.autocrlf` select for that path.
    #[must_use]
    pub fn no_filters(mut self, no_filters: bool) -> Self {
        self.no_filters = no_filters;
        self
    }
}

/// `hash-object [-t <type>] [-w]`, the start of both hash verbs.
fn hash_object_argv(object_type: Option<ObjectType>, write: bool) -> Vec<OsString> {
    let mut argv = vec![OsString::from("hash-object")];
    if let Some(object_type) = object_type {
        argv.push("-t".into());
        argv.push(object_type.as_str().into());
    }
    if write {
        argv.push("-w".into());
    }
    argv
}

/// The sha of `content`, and with `write` the object itself written to the
/// object store (`git hash-object [-t <type>] [-w] --stdin`).
///
/// `content` goes to git on stdin, so the object holds exactly those bytes:
/// input from stdin skips the clean filters and line-ending conversion that
/// `.gitattributes` would apply to a file. `absent: []`, and a reply that is
/// not a sha fails.
fn hash_object(content: &[u8], opts: &HashObjectOptions) -> GitVerb<String> {
    let mut argv = hash_object_argv(opts.object_type, opts.write);
    argv.push("--stdin".into());
    GitVerb::new(argv, &[], sha_reply).input(content)
}

/// The object id of the file at `path`
/// (`git hash-object [-t <type>] [-w] [--no-filters] -- <path>`), read from
/// disk. A relative path is read from the cwd. A missing file fails.
fn hash_object_file(path: &Path, opts: &HashObjectFileOptions) -> GitVerb<String> {
    let mut argv = hash_object_argv(opts.object_type, opts.write);
    if opts.no_filters {
        argv.push("--no-filters".into());
    }
    argv.push("--".into());
    argv.push(path.into());
    GitVerb::new(argv, &[], sha_reply)
}

/// The repository's object format (`git rev-parse --show-object-format`).
/// Fails outside a repository, and on an answer that is neither `sha1` nor
/// `sha256`.
fn object_format() -> GitVerb<ObjectFormat> {
    GitVerb::new(["rev-parse", "--show-object-format"], &[], |r| {
        match r.stdout_lossy().trim() {
            "sha1" => Ok(ObjectFormat::Sha1),
            "sha256" => Ok(ObjectFormat::Sha256),
            _ => Err(Unreadable::output()),
        }
    })
}

/// A file's bytes at a rev (`git cat-file blob <rev>:<path>`), `None` when
/// the rev does not resolve, the path is not in it, or it is not a file
/// (exit 128). `cat-file blob` applies no textconv and no filter.
fn file_bytes_at(rev: &str, path: &str) -> Result<GitVerb<Option<Vec<u8>>>, GitFailure> {
    let mut object = positional("file_bytes_at", "rev", rev)?;
    object.push(":");
    object.push(path);
    Ok(GitVerb::new(
        [OsString::from("cat-file"), "blob".into(), object],
        &[128],
        |r| Ok(answered(r).then(|| r.stdout.clone())),
    ))
}

// ── mktree ──────────────────────────────────────────────────────────────────

/// One entry of a tree written by [`Git::mktree`]: a name in that tree, not
/// a path through it. A [`TreeEntry`] from a non-recursive [`Git::ls_tree`]
/// converts into one (`From`), so `mktree` of a tree's rows writes the same
/// tree back.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct MktreeEntry {
    /// `100644` (file), `100755` (executable), `120000` (symlink), `040000`
    /// (tree) or `160000` (submodule commit). Any other mode is refused.
    pub mode: String,
    /// The object type. Each mode has one, so it may be left out; when
    /// given, it must be the mode's type.
    pub object_type: Option<ObjectType>,
    /// The full sha of an object already in the store.
    pub sha: String,
    /// The entry's name: no `/`, no NUL, not empty, `.`, `..`, or a name git
    /// reads as `.git` (see [`Git::mktree`]).
    pub path: String,
}

impl MktreeEntry {
    /// An entry with the type its mode stands for.
    pub fn new(mode: impl Into<String>, sha: impl Into<String>, path: impl Into<String>) -> Self {
        Self {
            mode: mode.into(),
            object_type: None,
            sha: sha.into(),
            path: path.into(),
        }
    }

    /// States the type, which must be the mode's.
    #[must_use]
    pub fn object_type(mut self, object_type: ObjectType) -> Self {
        self.object_type = Some(object_type);
        self
    }
}

impl From<TreeEntry> for MktreeEntry {
    fn from(row: TreeEntry) -> Self {
        Self {
            mode: row.mode,
            object_type: Some(row.object_type),
            sha: row.sha,
            path: row.path,
        }
    }
}

impl From<&TreeEntry> for MktreeEntry {
    fn from(row: &TreeEntry) -> Self {
        row.clone().into()
    }
}

/// The object type each tree mode git writes stands for.
fn tree_mode_type(mode: &str) -> Option<ObjectType> {
    match mode {
        "100644" | "100755" | "120000" => Some(ObjectType::Blob),
        "040000" => Some(ObjectType::Tree),
        "160000" => Some(ObjectType::Commit),
        _ => None,
    }
}

/// Code points HFS+ ignores in a name (git's `next_hfs_char`).
fn hfs_ignored(c: char) -> bool {
    matches!(
        c,
        '\u{200C}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{206A}'..='\u{206F}' | '\u{FEFF}'
    )
}

/// HFS+ reads `name` as `.<needle>` (git's `is_hfs_dot_generic`): equal to it
/// in ASCII letter case once the ignorable code points are dropped.
fn hfs_reads_as(name: &str, needle: &str) -> bool {
    let kept: String = name.chars().filter(|c| !hfs_ignored(*c)).collect();
    kept.to_ascii_lowercase()
        .strip_prefix('.')
        .is_some_and(|rest| rest == needle)
}

/// NTFS drops trailing dots and spaces, and a `:` starts an alternate data
/// stream. True when `rest` holds only dots and spaces before its end or a
/// `:`.
fn ntfs_tail_is_empty(rest: &str) -> bool {
    let tail = rest.trim_start_matches(['.', ' ']);
    tail.is_empty() || tail.starts_with(':')
}

/// The part of `name` git's HFS+ check reads (`is_hfs_dot_generic`), which
/// ends a name at a directory separator. On Windows a backslash is one, so
/// there it is the part before the first backslash; elsewhere all of it.
fn hfs_part(name: &str) -> &str {
    if cfg!(windows) {
        name.split('\\').next().unwrap_or(name)
    } else {
        name
    }
}

/// A name git's fsck reports as `hasDotgit` (git's `is_hfs_dotgit` and
/// `is_ntfs_dotgit`, which checks each part between backslashes), and
/// checkout refuses on every platform.
fn reads_as_dot_git(name: &str) -> bool {
    if hfs_reads_as(hfs_part(name), "git") {
        return true;
    }
    for part in name.split('\\') {
        // ASCII lower-casing keeps every byte where it was, so an offset into
        // `lower` is one into `part`.
        let lower = part.to_ascii_lowercase();
        if lower.starts_with(".git") && ntfs_tail_is_empty(&part[4..]) {
            return true;
        }
        if lower.starts_with("git~1") && ntfs_tail_is_empty(&part[5..]) {
            return true;
        }
        if part.contains(':') {
            return false;
        }
    }
    false
}

/// A name git's fsck treats as `.gitmodules`: its HFS+ spelling
/// (`is_hfs_dotgitmodules`, on [`hfs_part`]), or an NTFS spelling
/// (`is_ntfs_dotgitmodules`) of the whole name or of what follows any
/// backslash in it, as fsck's `fsck_tree` tests them. So `x\.gitmodules` is
/// `.gitmodules` on every platform, and `.gitmodules\x` only on Windows.
fn reads_as_dot_gitmodules(name: &str) -> bool {
    hfs_reads_as(hfs_part(name), "gitmodules")
        || ntfs_reads_as_dot_gitmodules(name)
        || name
            .match_indices('\\')
            .any(|(i, _)| ntfs_reads_as_dot_gitmodules(&name[i + 1..]))
}

/// NTFS reads `name` as `.gitmodules` (git's `is_ntfs_dotgitmodules`): any
/// letter case with its NTFS tail, the short names `gitmod~1` to `~4`, and
/// the 8.3 fallback short name, whose prefix `gi7eba` git took from a hash of
/// the long name. A backslash does not end the name here.
fn ntfs_reads_as_dot_gitmodules(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let b = lower.as_bytes();
    if lower.starts_with(".gitmodules") {
        return ntfs_tail_is_empty(&name[11..]);
    }
    if b.len() >= 8 && b.starts_with(b"gitmod~") && (b'1'..=b'4').contains(&b[7]) {
        return ntfs_tail_is_empty(&name[8..]);
    }
    // The fallback: a leading part of `gi7eba` (at most six characters), `~`,
    // a digit 1-9, then digits up to eight characters. This follows git's
    // loop step for step, so a `~` at index 7 reads one character past
    // eight. Every byte it passes is ASCII, so `i` is a char boundary.
    let prefix = b"gi7eba";
    let mut saw_tilde = false;
    let mut i = 0;
    while i < 8 {
        let Some(&c) = b.get(i) else { return false };
        if saw_tilde {
            if !c.is_ascii_digit() {
                return false;
            }
        } else if c == b'~' {
            i += 1;
            match b.get(i) {
                Some(d) if (b'1'..=b'9').contains(d) => saw_tilde = true,
                _ => return false,
            }
        } else if i >= 6 || c != prefix[i] {
            return false;
        }
        i += 1;
    }
    ntfs_tail_is_empty(&name[i..])
}

/// Write a tree object holding `entries` and print its sha (`git mktree -z`).
///
/// The entries go to git on stdin, NUL-terminated, so a name may hold
/// spaces, tabs or newlines; git sorts them into tree order itself. Each
/// entry is checked first, and one git would write into a tree that
/// `git fsck --strict` reports is refused. `absent: []`, and a reply that is
/// not a sha fails.
fn mktree(entries: &[MktreeEntry]) -> Result<GitVerb<String>, GitFailure> {
    let mut names = HashSet::new();
    let mut input = Vec::new();
    for entry in entries {
        let path = entry.path.as_str();
        let bad = |why: String| {
            GitFailure::refused(format!("typed-git: mktree: entry {} {why}", quoted(path)))
        };
        let Some(object_type) = tree_mode_type(&entry.mode) else {
            return Err(bad(format!(
                "has mode {}, which git does not write",
                quoted(&entry.mode)
            )));
        };
        if let Some(given) = entry.object_type
            && given != object_type
        {
            return Err(bad(format!(
                "has type {}, but mode {} is a {object_type}",
                quoted(given.as_str()),
                entry.mode
            )));
        }
        if !is_full_sha(&entry.sha) {
            return Err(bad(format!(
                "needs a full sha (got {})",
                quoted(&entry.sha)
            )));
        }
        if matches!(path, "" | "." | "..") || reads_as_dot_git(path) {
            return Err(bad("is not a name git allows in a tree".into()));
        }
        if path.contains(['/', '\0']) {
            return Err(bad("must be one name, without \"/\" or NUL".into()));
        }
        if entry.mode != "100644" && entry.mode != "100755" && reads_as_dot_gitmodules(path) {
            return Err(bad(format!(
                "is read by git as .gitmodules, which must be a file (got mode {})",
                entry.mode
            )));
        }
        if !names.insert(path) {
            return Err(bad("appears twice".into()));
        }
        input.extend_from_slice(
            format!("{} {object_type} {}\t{path}\0", entry.mode, entry.sha).as_bytes(),
        );
    }
    Ok(GitVerb::new(["mktree", "-z"], &[], sha_reply).input(input))
}

// ── refs ────────────────────────────────────────────────────────────────────

/// `git update-ref -d <ref> <expected>`: delete `ref` only while it still
/// points at `expected`. `absent: []`.
fn delete_ref(name: &str, expected: &str) -> Result<GitVerb<()>, GitFailure> {
    Ok(GitVerb::new(
        [
            OsString::from("update-ref"),
            "-d".into(),
            positional("delete_ref", "ref", name)?,
            positional("delete_ref", "expected", expected)?,
        ],
        &[],
        |_| Ok(()),
    ))
}

/// `git update-ref [-m <reason>] <ref> <sha> <old_sha>`: point `ref` at
/// `sha`, only while `ref` still holds `old_sha` (`None`: only while it does
/// not exist, passed as an empty old value). `absent: []`.
fn update_ref(
    name: &str,
    sha: &str,
    old_sha: Option<&str>,
    reason: Option<&str>,
) -> Result<GitVerb<()>, GitFailure> {
    let name = positional("update_ref", "ref", name)?;
    if name != "HEAD" && !name.to_string_lossy().starts_with("refs/") {
        return Err(GitFailure::refused(format!(
            "typed-git: update_ref: ref must be HEAD or start with \"refs/\" (got {})",
            quoted(&name.to_string_lossy())
        )));
    }
    let mut argv = vec![OsString::from("update-ref")];
    if let Some(reason) = reason {
        argv.push("-m".into());
        argv.push(reason.into());
    }
    argv.push(name);
    argv.push(positional("update_ref", "sha", sha)?);
    match old_sha {
        // An empty old value is git's "must not exist", in either hash format.
        None => argv.push(OsString::new()),
        Some(old) => {
            let old = positional("update_ref", "old_sha", old)?;
            let old_text = old.to_string_lossy();
            if !is_full_sha(&old_text) {
                return Err(GitFailure::refused(format!(
                    "typed-git: update_ref: old_sha must be a full sha, or None for \"must not exist\" (got {})",
                    quoted(&old_text)
                )));
            }
            argv.push(old);
        }
    }
    Ok(GitVerb::new(argv, &[], |_| Ok(())))
}

// ── merge-tree ──────────────────────────────────────────────────────────────

/// How a merge would end, computed without a working tree.
///
/// `tree` is the merged tree git wrote to the object database, real enough to
/// hand to [`Git::commit_tree`], so a clean prediction is also the whole
/// answer: a caller that only needs the merge commit never checks anything
/// out. On a conflict the tree holds the conflict-marked blobs instead.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MergeTreeOutcome {
    /// The merge is clean.
    Clean {
        /// The merged tree.
        tree: String,
    },
    /// The merge conflicts.
    Conflict {
        /// The merged tree, conflict markers included.
        tree: String,
        /// The conflicted paths, git's own list: see [`Git::merge_tree`].
        conflicts: Vec<String>,
    },
}

impl MergeTreeOutcome {
    /// The tree git wrote, clean or not.
    pub fn tree(&self) -> &str {
        match self {
            Self::Clean { tree } | Self::Conflict { tree, .. } => tree,
        }
    }
}

/// `git merge-tree --write-tree --name-only -z [--merge-base=<base>] <ours>
/// <theirs>`. `absent: [1]`, with a stdout check: a name git cannot merge
/// exits 1 like a conflict, but prints nothing, and that fails.
fn merge_tree(
    ours: &str,
    theirs: &str,
    merge_base: Option<&str>,
) -> Result<GitVerb<MergeTreeOutcome>, GitFailure> {
    let mut argv: Vec<OsString> = ["merge-tree", "--write-tree", "--name-only", "-z"]
        .map(OsString::from)
        .into();
    if let Some(base) = merge_base {
        argv.push(format!("--merge-base={base}").into());
    }
    argv.push(positional("merge_tree", "ours", ours)?);
    argv.push(positional("merge_tree", "theirs", theirs)?);
    let feature = match merge_base {
        None => GitFeature::MergeTreeWriteTree,
        Some(_) => GitFeature::MergeTreeMergeBase,
    };
    Ok(GitVerb::new(argv, &[1], |r| {
        let mut fields = r.stdout.split(|b| *b == 0);
        let tree = text(fields.next().unwrap_or_default());
        if tree.is_empty() {
            return Err(Unreadable::output());
        }
        if answered(r) {
            return Ok(MergeTreeOutcome::Clean { tree });
        }
        // `<tree>\0<path>\0…\0\0<info records>`: the paths run to the first
        // empty field, which is what separates them from git's own
        // commentary.
        let conflicts = fields.take_while(|f| !f.is_empty()).map(text).collect();
        Ok(MergeTreeOutcome::Conflict { tree, conflicts })
    })
    .needs(feature, None))
}

// ── cat-file --batch ────────────────────────────────────────────────────────

/// What one name given to [`Git::cat_file_batch`] resolved to. `bytes` are
/// git's, never decoded.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum CatFileEntry {
    /// A blob with no NUL in its first 8000 bytes (git's own text test).
    Text {
        /// The object's sha.
        sha: String,
        /// Its size in bytes.
        size: u64,
        /// Its content.
        bytes: Vec<u8>,
    },
    /// A blob with a NUL in its first 8000 bytes.
    Binary {
        /// The object's sha.
        sha: String,
        /// Its size in bytes.
        size: u64,
        /// Its content.
        bytes: Vec<u8>,
    },
    /// A blob larger than [`CatFileBatchOptions::max_bytes`]. Its content was
    /// not read.
    TooLarge {
        /// The object's sha.
        sha: String,
        /// Its size in bytes.
        size: u64,
    },
    /// A tree, commit or tag, such as `rev:dir`. Its content was not read.
    NotBlob {
        /// The object's type as git names it, such as `tree`.
        object_type: String,
        /// The object's sha.
        sha: String,
        /// Its size in bytes.
        size: u64,
    },
    /// No such object, or a short sha that names more than one. A `rev:path`
    /// that is a submodule is this too, unless its commit is in this
    /// repository.
    Missing,
}

const DEFAULT_CHUNK_BYTES: u64 = 64 * 1024 * 1024;
/// Names per `--batch-check` run: bounds one process's input and output.
const CHECK_NAMES: usize = 10_000;
/// More than a `<sha> <type> <size>\n` header and the `\n` after the content
/// take.
const OBJECT_OVERHEAD: u64 = 160;
/// Git's binary test: a NUL in the first 8000 bytes.
const BINARY_WINDOW: usize = 8000;

/// Options for [`Git::cat_file_batch`] and [`Git::cat_file_batch_chunks`].
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct CatFileBatchOptions {
    max_bytes: Option<u64>,
    chunk_bytes: u64,
}

impl Default for CatFileBatchOptions {
    fn default() -> Self {
        Self {
            max_bytes: None,
            chunk_bytes: DEFAULT_CHUNK_BYTES,
        }
    }
}

impl CatFileBatchOptions {
    /// No size cap, and groups of about 64 MiB.
    pub fn new() -> Self {
        Self::default()
    }

    /// A blob larger than `bytes` comes back as
    /// [`TooLarge`](CatFileEntry::TooLarge), and its content is not read.
    #[must_use]
    pub fn max_bytes(mut self, bytes: u64) -> Self {
        self.max_bytes = Some(bytes);
        self
    }

    /// The most blob bytes one git process is asked for; the default is 64
    /// MiB, and 0 is refused. A blob larger than this still gets a process
    /// of its own, so set [`max_bytes`](Self::max_bytes) to bound it. Memory
    /// held at once is about this value.
    #[must_use]
    pub fn chunk_bytes(mut self, bytes: u64) -> Self {
        self.chunk_bytes = bytes;
        self
    }
}

/// A name `--batch-check` found.
#[derive(Debug)]
struct Found {
    name: String,
    sha: String,
    object_type: String,
    size: u64,
}

fn batch_refused(what: String) -> GitFailure {
    GitFailure::refused(format!("typed-git: cat_file_batch: {what}"))
}

/// `names` once each, in order. git reads names a line at a time and drops a
/// CR before the LF, so `foo\r` would be read as `foo` and its entry filed
/// under the wrong name.
fn batch_names(names: &[&str]) -> Result<Vec<String>, GitFailure> {
    let mut seen = HashSet::new();
    let mut unique = Vec::new();
    for name in names {
        if name.is_empty() || name.contains(['\n', '\0']) || name.ends_with('\r') {
            return Err(batch_refused(format!(
                "a name must be a non-empty string with no newline, NUL or trailing CR (got {})",
                quoted(name)
            )));
        }
        if seen.insert(*name) {
            unique.push((*name).to_string());
        }
    }
    Ok(unique)
}

fn lines_input<'a>(lines: impl Iterator<Item = &'a str>) -> Vec<u8> {
    let mut input = Vec::new();
    for line in lines {
        input.extend_from_slice(line.as_bytes());
        input.push(b'\n');
    }
    input
}

/// One `<sha> <type> <size>` line: hex, no whitespace, digits.
fn check_line(line: &str) -> Option<(&str, &str, u64)> {
    let mut fields = line.split(' ');
    let (Some(sha), Some(kind), Some(size), None) =
        (fields.next(), fields.next(), fields.next(), fields.next())
    else {
        return None;
    };
    let hex = !sha.is_empty() && sha.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    let word = !kind.is_empty() && !kind.chars().any(char::is_whitespace);
    let digits = !size.is_empty() && size.bytes().all(|b| b.is_ascii_digit());
    if !(hex && word && digits) {
        return None;
    }
    Some((sha, kind, size.parse().ok()?))
}

/// `cat-file --batch-check` for `part`: each name's object, or `None` for a
/// missing or ambiguous one, in order. git 2.51 and later answers
/// `<sha> submodule` for a path that is a submodule whose commit is not in
/// this repository; older git says `missing`, and both read so here.
fn batch_check(part: Vec<String>) -> GitVerb<Vec<Option<Found>>> {
    let input = lines_input(part.iter().map(String::as_str));
    GitVerb::new(["cat-file", "--batch-check"], &[], move |r| {
        let out = r.stdout_lossy();
        let mut lines: Vec<&str> = out.split('\n').collect();
        lines.pop(); // the empty string after the trailing newline
        if lines.len() != part.len() {
            return Err(Unreadable::saying(format!(
                "typed-git: cat_file_batch: git answered {} lines for {} names",
                lines.len(),
                part.len()
            )));
        }
        let mut found = Vec::with_capacity(part.len());
        for (name, line) in part.into_iter().zip(lines) {
            if [" missing", " ambiguous", " submodule"]
                .iter()
                .any(|answer| line.ends_with(answer))
            {
                found.push(None);
                continue;
            }
            let Some((sha, kind, size)) = check_line(line) else {
                return Err(Unreadable::saying(format!(
                    "typed-git: cat_file_batch: cannot read git's answer for {name}: {line}"
                )));
            };
            found.push(Some(Found {
                sha: sha.to_string(),
                object_type: kind.to_string(),
                size,
                name,
            }));
        }
        Ok(found)
    })
    .input(input)
}

/// `cat-file --batch` for `blobs`, by sha, so a ref that moves after the size
/// check cannot change the object: each blob's header and content, in order.
fn batch_content(blobs: Vec<Found>) -> GitVerb<Vec<(String, CatFileEntry)>> {
    let input = lines_input(blobs.iter().map(|b| b.sha.as_str()));
    GitVerb::new(["cat-file", "--batch"], &[], move |r| {
        let stdout = &r.stdout;
        let cut_short = |name: &str| {
            Unreadable::saying(format!(
                "typed-git: cat_file_batch: git's output for {name} is cut short"
            ))
        };
        let mut out = Vec::with_capacity(blobs.len());
        let mut at = 0usize;
        for b in blobs {
            let eol = stdout[at.min(stdout.len())..]
                .iter()
                .position(|c| *c == b'\n')
                .map(|i| at + i)
                .ok_or_else(|| cut_short(&b.name))?;
            let header = String::from_utf8_lossy(&stdout[at..eol]);
            let expected = format!("{} blob {}", b.sha, b.size);
            if header != expected {
                return Err(Unreadable::saying(format!(
                    "typed-git: cat_file_batch: unexpected header for {} (expected \"{expected}\", got \"{header}\")",
                    b.name
                )));
            }
            let start = eol + 1;
            let end = usize::try_from(b.size)
                .ok()
                .and_then(|size| start.checked_add(size))
                .filter(|end| *end < stdout.len())
                .ok_or_else(|| cut_short(&b.name))?;
            let bytes = stdout[start..end].to_vec();
            let binary = bytes[..bytes.len().min(BINARY_WINDOW)].contains(&0);
            let (sha, size) = (b.sha, b.size);
            let entry = if binary {
                CatFileEntry::Binary { sha, size, bytes }
            } else {
                CatFileEntry::Text { sha, size, bytes }
            };
            out.push((b.name, entry));
            at = end + 1;
        }
        Ok(out)
    })
    .input(input)
}

/// The groups of a [`Git::cat_file_batch_chunks`] read, one per `next`.
///
/// The first `next` runs `--batch-check` for every name (in runs of 10,000
/// names), then each `next` runs one `--batch` for a group of about
/// `chunk_bytes` of blobs. After an `Err` it ends.
#[derive(Debug)]
pub struct CatFileChunks {
    git: Git,
    names: Vec<String>,
    max_bytes: Option<u64>,
    chunk_bytes: u64,
    checked: bool,
    settled: Option<Vec<(String, CatFileEntry)>>,
    groups: VecDeque<Vec<Found>>,
    done: bool,
}

impl CatFileChunks {
    /// Runs `--batch-check` for every name, settles the entries that need no
    /// content read, and groups the blobs to read.
    fn check(&mut self) -> Result<(), GitFailure> {
        let mut settled = Vec::new();
        let mut wanted = Vec::new();
        for part in std::mem::take(&mut self.names).chunks(CHECK_NAMES) {
            let answers = self.git.exec(batch_check(part.to_vec()))?;
            // The missing names first, then the rest, as the twin files them.
            let mut kept = Vec::new();
            for (name, found) in part.iter().zip(answers) {
                match found {
                    None => settled.push((name.clone(), CatFileEntry::Missing)),
                    Some(found) => kept.push(found),
                }
            }
            for f in kept {
                if f.object_type != "blob" {
                    let entry = CatFileEntry::NotBlob {
                        object_type: f.object_type,
                        sha: f.sha,
                        size: f.size,
                    };
                    settled.push((f.name, entry));
                } else if self.max_bytes.is_some_and(|max| f.size > max) {
                    let entry = CatFileEntry::TooLarge {
                        sha: f.sha,
                        size: f.size,
                    };
                    settled.push((f.name, entry));
                } else {
                    wanted.push(f);
                }
            }
        }
        let mut group: Vec<Found> = Vec::new();
        let mut group_bytes = 0u64;
        for f in wanted {
            if !group.is_empty() && group_bytes.saturating_add(f.size) > self.chunk_bytes {
                self.groups.push_back(std::mem::take(&mut group));
                group_bytes = 0;
            }
            group_bytes = group_bytes.saturating_add(f.size);
            group.push(f);
        }
        if !group.is_empty() {
            self.groups.push_back(group);
        }
        self.settled = Some(settled);
        Ok(())
    }

    /// Reads one group's content, under an output cap sized to the answer
    /// unless the client or the call set one.
    fn read(&self, group: Vec<Found>) -> Result<Vec<(String, CatFileEntry)>, GitFailure> {
        let cap = group
            .iter()
            .map(|f| f.size.saturating_add(OBJECT_OVERHEAD))
            .fold(0u64, u64::saturating_add);
        let verb = batch_content(group);
        if self.git.output_cap().is_some() {
            return self.git.exec(verb);
        }
        let cap = usize::try_from(cap).unwrap_or(usize::MAX);
        self.git
            .with_call(&CallOptions::new().max_output_bytes(cap))
            .exec(verb)
    }
}

impl Iterator for CatFileChunks {
    type Item = Result<Vec<(String, CatFileEntry)>, GitFailure>;

    fn next(&mut self) -> Option<Self::Item> {
        if self.done {
            return None;
        }
        if !self.checked {
            self.checked = true;
            if let Err(failure) = self.check() {
                self.done = true;
                return Some(Err(failure));
            }
            if self.groups.is_empty() {
                self.done = true;
                return Some(Ok(self.settled.take().unwrap_or_default()));
            }
        }
        let Some(group) = self.groups.pop_front() else {
            self.done = true;
            return None;
        };
        match self.read(group) {
            Ok(mut entries) => {
                // The entries that needed no read come with the first group.
                if let Some(settled) = self.settled.take() {
                    entries.extend(settled);
                }
                if self.groups.is_empty() {
                    self.done = true;
                }
                Some(Ok(entries))
            }
            Err(failure) => {
                self.done = true;
                Some(Err(failure))
            }
        }
    }
}

impl FusedIterator for CatFileChunks {}

impl Git {
    /// `git for-each-ref` rows matching `patterns` (every ref when empty),
    /// one line each, verbatim, in the format the options give
    /// ([`REF_FORMAT`] by default). `[]` when nothing matches.
    ///
    /// # Errors
    /// Outside a repository, and for an unknown format or sort field (exit
    /// 128); a refused pattern, or a [`count`](ForEachRefOptions::count) of
    /// 0.
    pub fn for_each_ref(
        &self,
        patterns: &[&str],
        opts: &ForEachRefOptions,
    ) -> Result<Vec<String>, GitFailure> {
        self.exec(for_each_ref(patterns, opts)?)
    }

    /// Local refs matching `patterns` as [`RefRow`]s: `ls-remote`'s shape,
    /// for the repository you are standing in. [`for_each_ref`](Self::for_each_ref)
    /// in the default format, read by [`parse_ref_rows`].
    ///
    /// # Errors
    /// As [`for_each_ref`](Self::for_each_ref).
    pub fn refs(&self, patterns: &[&str]) -> Result<Vec<RefRow>, GitFailure> {
        Ok(parse_ref_rows(
            self.for_each_ref(patterns, &ForEachRefOptions::new())?,
        ))
    }

    /// The entries of a tree at `rev` (`git ls-tree -z [-r] [--long] <rev>
    /// [-- <paths>]`). `[]` when the pathspecs match nothing. From a
    /// subdirectory of a checkout git lists that folder of the tree, not the
    /// root.
    ///
    /// # Errors
    /// A rev that does not resolve, or outside a repository (exit 128), so an
    /// unreadable rev never reads as an empty tree; a refused rev.
    pub fn ls_tree(&self, rev: &str, opts: &LsTreeOptions) -> Result<Vec<TreeEntry>, GitFailure> {
        self.exec(ls_tree(rev, opts)?)
    }

    /// Writes a commit object for `tree`, with `parents` in order (none
    /// makes a root commit) and `message`, and returns its sha
    /// (`git commit-tree <tree> [-p <parent>]… -m <message>`). No ref moves,
    /// and the index and working tree are left alone. A message may start
    /// with a dash: it is the value of `-m`.
    ///
    /// # Errors
    /// No author or committer identity, a tree or parent that does not
    /// resolve (exit 128), a reply that is not a sha, or a refused tree or
    /// parent.
    pub fn commit_tree(
        &self,
        tree: &str,
        parents: &[&str],
        message: &str,
    ) -> Result<String, GitFailure> {
        self.exec(commit_tree(tree, parents, message)?)
    }

    /// Loads `rev`'s tree into the index (`git read-tree <rev>`), replacing
    /// it, and leaves the working tree alone. Set `GIT_INDEX_FILE` on the
    /// call (`with_call(&CallOptions::new().env("GIT_INDEX_FILE", path))`) to
    /// seed a temporary index, so the repository's own index is not touched.
    ///
    /// # Errors
    /// A rev that does not resolve, or a refused rev.
    pub fn read_tree(&self, rev: &str) -> Result<(), GitFailure> {
        self.exec(read_tree(rev)?)
    }

    /// Writes the index as a tree object and returns its sha
    /// (`git write-tree`). It writes objects and no ref.
    ///
    /// # Errors
    /// A conflicted index (exit 128), or a reply that is not a sha.
    pub fn write_tree(&self) -> Result<String, GitFailure> {
        self.exec(write_tree())
    }

    /// The sha of `content` as a blob (or the options' type), and with
    /// `write` the object itself stored (`git hash-object [-t <type>] [-w]
    /// --stdin`). `content` goes to git on stdin, byte for byte: stdin skips
    /// the clean filters and line-ending conversion `.gitattributes` would
    /// apply to a file. The twin takes a string; this takes any bytes.
    ///
    /// # Errors
    /// Content git cannot read as the type asked for, or a reply that is not
    /// a sha.
    pub fn hash_object(
        &self,
        content: impl AsRef<[u8]>,
        opts: &HashObjectOptions,
    ) -> Result<String, GitFailure> {
        self.exec(hash_object(content.as_ref(), opts))
    }

    /// The object id of the file at `path`, read from disk
    /// (`git hash-object [-t <type>] [-w] [--no-filters] -- <path>`). A
    /// relative path is read from the client's cwd. With `write`, the object
    /// is also stored.
    ///
    /// # Errors
    /// A missing file, or a reply that is not a sha.
    pub fn hash_object_file(
        &self,
        path: impl AsRef<Path>,
        opts: &HashObjectFileOptions,
    ) -> Result<String, GitFailure> {
        self.exec(hash_object_file(path.as_ref(), opts))
    }

    /// Writes a tree object holding `entries` and returns its sha
    /// (`git mktree -z`). No entries writes the empty tree.
    ///
    /// The entries go to git on stdin, NUL-terminated, so a name may hold
    /// spaces, tabs or newlines; git sorts them into tree order itself.
    ///
    /// Every sha must name an object already in the store, of the entry's
    /// type, except a submodule (`160000`) commit, which git does not check.
    ///
    /// # Errors
    /// Refused before git runs: a duplicate, empty, `.`, `..`, `/`- or
    /// NUL-bearing name, a name git reads as `.git` (its NTFS and HFS+
    /// spellings included), a `.gitmodules` that is not a file, an unknown
    /// mode, a sha that is not a full sha, and a type that does not match
    /// the mode. `git mktree` writes most of these, but `git fsck --strict`
    /// reports them. From git (exit 128): an object missing from the store
    /// or of the wrong type. A reply that is not a sha.
    pub fn mktree(&self, entries: &[MktreeEntry]) -> Result<String, GitFailure> {
        self.exec(mktree(entries)?)
    }

    /// Points `name` at `sha`, only while `name` still holds `old_sha`
    /// (`None`: only while it does not exist), recording `reason` in the
    /// reflog (`git update-ref [-m <reason>] <ref> <sha> <old_sha>`). It
    /// writes no object and leaves the index and working tree alone.
    ///
    /// `name` must be `HEAD` or a full name under `refs/`: git does not
    /// expand a short name here, so `update-ref main` would write a new
    /// top-level ref beside `refs/heads/main`. `HEAD` on a branch moves that
    /// branch. `old_sha` must be a full sha: a ref name would resolve at the
    /// moment of the check and always match.
    ///
    /// # Errors
    /// Refused before git runs: a short ref name, an `old_sha` that is not a
    /// full sha, a value that starts with `-`. From git (exit 128): the ref
    /// is not where `old_sha` says (`reference already exists`, `is at <sha>
    /// but expected <old_sha>`, `unable to resolve reference`), a `sha` that
    /// names no object, a non-commit on a branch, a malformed ref name.
    /// Re-read the ref with [`resolve_ref`](Self::resolve_ref) to decide
    /// whether to retry.
    pub fn update_ref(
        &self,
        name: &str,
        sha: &str,
        old_sha: Option<&str>,
        reason: Option<&str>,
    ) -> Result<(), GitFailure> {
        self.exec(update_ref(name, sha, old_sha, reason)?)
    }

    /// Deletes `name` only while it still points at `expected`
    /// (`git update-ref -d <ref> <expected>`), so a commit pushed after the
    /// caller looked is never lost. Unlike `branch -d`, git does not refuse a
    /// branch checked out in a worktree; the caller must rule that out. It
    /// also leaves the branch's `branch.<name>.*` config section in place.
    ///
    /// # Errors
    /// The ref is not at `expected` (exit 128), or a refused argument.
    pub fn delete_ref(&self, name: &str, expected: &str) -> Result<(), GitFailure> {
        self.exec(delete_ref(name, expected)?)
    }

    /// What merging `theirs` into `ours` would do, against the object
    /// database alone: no index, no checkout, no worktree
    /// (`git merge-tree --write-tree --name-only -z [--merge-base=<base>]
    /// <ours> <theirs>`). `merge_base` fixes the base instead of letting git
    /// pick it.
    ///
    /// `-z`, so a path that needs quoting comes back as it is. The conflict
    /// list is authoritative: git names the paths in a machine-readable
    /// section, not in translatable prose.
    ///
    /// Needs git 2.38, or 2.40 with a merge base, and has no fallback. This
    /// verb needs the git version, which the client probes once per runner
    /// unless one is pinned.
    ///
    /// # Errors
    /// [`UnsupportedGit`](crate::GitFailureKind::UnsupportedGit) on an older
    /// git, without running merge-tree. A name git cannot merge (exit 1 with
    /// nothing on stdout), unrelated histories (exit 128), or a refused
    /// `ours` or `theirs`.
    pub fn merge_tree(
        &self,
        ours: &str,
        theirs: &str,
        merge_base: Option<&str>,
    ) -> Result<MergeTreeOutcome, GitFailure> {
        self.exec(merge_tree(ours, theirs, merge_base)?)
    }

    /// Many objects at once, byte-exact: `names` are anything `git cat-file`
    /// reads, such as `rev:path` or a sha. Runs `cat-file --batch-check` for
    /// the sizes, then `cat-file --batch` for the blobs within `max_bytes`,
    /// a few processes in all. The result is in the order of `names`, a
    /// repeated name once. See [`CatFileEntry`].
    ///
    /// Each `--batch` run gets an output cap sized to the blobs it reads,
    /// unless the client or the call sets one.
    ///
    /// # Errors
    /// Refused before git runs: a name that is empty or holds a newline, a
    /// NUL or a trailing CR, and `chunk_bytes` of 0. The classified failure
    /// when git fails, and an `exit` failure for an answer that cannot be
    /// read.
    pub fn cat_file_batch(
        &self,
        names: &[&str],
        opts: &CatFileBatchOptions,
    ) -> Result<Vec<(String, CatFileEntry)>, GitFailure> {
        let mut all: HashMap<String, CatFileEntry> = HashMap::new();
        for chunk in self.cat_file_batch_chunks(names, opts)? {
            all.extend(chunk?);
        }
        Ok(names
            .iter()
            .filter_map(|name| all.remove(*name).map(|entry| ((*name).to_string(), entry)))
            .collect())
    }

    /// [`cat_file_batch`](Self::cat_file_batch) one group of blobs at a
    /// time (about `chunk_bytes` each), so a caller can use the bytes and
    /// drop them before the next read. The first group also holds every
    /// entry that needed no content read. Git runs as the iterator is
    /// advanced.
    ///
    /// # Errors
    /// The refusals of [`cat_file_batch`](Self::cat_file_batch), here;
    /// git's failures as an `Err` item, after which the iterator ends.
    pub fn cat_file_batch_chunks(
        &self,
        names: &[&str],
        opts: &CatFileBatchOptions,
    ) -> Result<CatFileChunks, GitFailure> {
        let names = batch_names(names)?;
        if opts.chunk_bytes == 0 {
            return Err(batch_refused(
                "chunk_bytes must be a positive number (got 0)".into(),
            ));
        }
        Ok(CatFileChunks {
            git: self.clone(),
            names,
            max_bytes: opts.max_bytes,
            chunk_bytes: opts.chunk_bytes,
            checked: false,
            settled: None,
            groups: VecDeque::new(),
            done: false,
        })
    }

    /// The bytes of the file at `path` in `rev` (`git cat-file blob
    /// <rev>:<path>`), or `None` when the rev does not resolve, the path is
    /// not in it, or it is not a file (exit 128). The path is from the
    /// repository root, as in `git show <rev>:<path>`; prefix it with `./`
    /// for one relative to the cwd. No textconv and no filter applies, so the
    /// bytes are the blob's.
    ///
    /// # Errors
    /// A refused rev, or any exit other than 0 and 128.
    pub fn file_bytes_at(&self, rev: &str, path: &str) -> Result<Option<Vec<u8>>, GitFailure> {
        self.exec(file_bytes_at(rev, path)?)
    }

    /// The repository's object format (`git rev-parse --show-object-format`).
    /// [`ObjectFormat::empty_tree_id`] gives its empty tree.
    ///
    /// # Errors
    /// Outside a repository (exit 128), or an answer that is no format.
    pub fn object_format(&self) -> Result<ObjectFormat, GitFailure> {
        self.exec(object_format())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::GitFailureKind;
    use command_seam::testing::{FakeRunner, key_of};
    use command_seam::{EnvMode, args};
    use std::sync::Arc;

    const OK: fn(&str) -> CommandResult = |out| CommandResult::exited(0).stdout(out);

    fn key(argv: &[&str]) -> String {
        key_of(&args(argv.iter().copied()))
    }

    /// A client whose fake answers each argv in `answers`, and the fake.
    fn git(answers: &[(&[&str], CommandResult)]) -> (Git, Arc<FakeRunner>) {
        let mut runner = FakeRunner::new();
        for (argv, result) in answers {
            runner = runner.answer(&key(argv), result.clone());
        }
        let runner = Arc::new(runner);
        (Git::new("/repo").with_runner(runner.clone()), runner)
    }

    /// A client whose fake answers every call with `result`.
    fn always(result: CommandResult) -> (Git, Arc<FakeRunner>) {
        let runner = Arc::new(FakeRunner::from_fn(move |_, _| Some(result.clone())));
        (Git::new("/repo").with_runner(runner.clone()), runner)
    }

    fn argvs(runner: &FakeRunner) -> Vec<Vec<OsString>> {
        runner.calls().into_iter().map(|c| c.args).collect()
    }

    fn input(runner: &FakeRunner, i: usize) -> Vec<u8> {
        runner.calls()[i].opts.input.clone().unwrap_or_default()
    }

    fn refused<T: fmt::Debug>(r: Result<T, GitFailure>) -> String {
        let err = r.unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Refused, "{err}");
        err.to_string()
    }

    const FAIL: fn() -> CommandResult = || CommandResult::exited(128).stderr("fatal: nope\n");

    // ── for-each-ref ────────────────────────────────────────────────────────

    #[test]
    fn for_each_ref_refuses_a_count_of_0_which_git_reads_as_no_limit() {
        let (g, r) = always(OK(""));
        let err = g
            .for_each_ref(&["refs/heads/"], &ForEachRefOptions::new().count(0))
            .unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Refused);
        assert_eq!(
            err.message(),
            "typed-git: for_each_ref: count must be a positive integer (got 0)"
        );
        assert!(r.calls().is_empty());
    }

    #[test]
    fn for_each_ref_defaults_its_format_and_takes_one_or_many_patterns() {
        let (g, r) = always(OK(""));
        g.for_each_ref(&["refs/heads/"], &ForEachRefOptions::new())
            .unwrap();
        g.for_each_ref(
            &["refs/heads/", "refs/tags/*"],
            &ForEachRefOptions::new()
                .format("%(refname:short)%09%(upstream:track)")
                .sort("-committerdate")
                .count(5)
                .contains("abc123"),
        )
        .unwrap();
        g.for_each_ref(&[], &ForEachRefOptions::new()).unwrap();
        assert_eq!(
            argvs(&r),
            [
                args([
                    "for-each-ref",
                    "--format=%(objectname)%09%(refname)",
                    "refs/heads/"
                ]),
                args([
                    "for-each-ref",
                    "--format=%(refname:short)%09%(upstream:track)",
                    "--sort=-committerdate",
                    "--count=5",
                    "--contains=abc123",
                    "refs/heads/",
                    "refs/tags/*",
                ]),
                args(["for-each-ref", "--format=%(objectname)%09%(refname)"]),
            ]
        );
        assert!(
            refused(g.for_each_ref(&["refs/heads", "--count=1"], &ForEachRefOptions::new()))
                .contains("for_each_ref: pattern must not start with \"-\"")
        );
    }

    #[test]
    fn for_each_ref_returns_lines_verbatim_and_refs_splits_at_the_first_tab() {
        let (g, _) = always(OK(
            "abc\trefs/heads/main\n\ndef\trefs/heads/a\tb\nnotarow\n\tx\n",
        ));
        assert_eq!(
            g.for_each_ref(&["refs/heads/"], &ForEachRefOptions::new())
                .unwrap(),
            [
                "abc\trefs/heads/main",
                "def\trefs/heads/a\tb",
                "notarow",
                "\tx"
            ]
        );
        let row = |sha: &str, refname: &str| RefRow {
            sha: sha.into(),
            refname: refname.into(),
        };
        assert_eq!(
            g.refs(&["refs/heads/"]).unwrap(),
            [row("abc", "refs/heads/main"), row("def", "refs/heads/a\tb")]
        );
        let (g, _) = always(FAIL());
        assert_eq!(
            g.refs(&["refs/heads/"]).unwrap_err().kind(),
            GitFailureKind::Exit
        );
    }

    // ── ls-tree ─────────────────────────────────────────────────────────────

    #[test]
    fn ls_tree_passes_z_orders_flags_before_the_rev_and_paths_after_dashes() {
        let (g, r) = always(OK(""));
        g.ls_tree("HEAD", &LsTreeOptions::new()).unwrap();
        g.ls_tree(
            "origin/main",
            &LsTreeOptions::new()
                .recursive(true)
                .long(true)
                .paths(["docs"]),
        )
        .unwrap();
        assert_eq!(
            argvs(&r),
            [
                args(["ls-tree", "-z", "HEAD"]),
                args(["ls-tree", "-z", "-r", "--long", "origin/main", "--", "docs"]),
            ]
        );
        assert!(refused(g.ls_tree("-x", &LsTreeOptions::new())).contains("ls_tree: rev"));
    }

    #[test]
    fn ls_tree_parses_mode_type_sha_size_and_keeps_a_path_with_spaces() {
        let out = [
            "100644 blob 5626abf0f72e58d7a153368ba57db4c673c0e171       4\tdocs/a b.md",
            "040000 tree aaaa000000000000000000000000000000000000       -\tdocs",
            "160000 commit bbbb000000000000000000000000000000000000       -\tvendor/sub",
            "no tab here",
            "100644 blob\tshort meta",
        ]
        .join("\0")
            + "\0";
        let (g, _) = always(OK(&out));
        let rows = g.ls_tree("HEAD", &LsTreeOptions::new().long(true)).unwrap();
        let entry = |mode: &str, object_type, sha: &str, size_bytes, path: &str| TreeEntry {
            mode: mode.into(),
            object_type,
            sha: sha.into(),
            size_bytes,
            path: path.into(),
        };
        assert_eq!(
            rows,
            [
                entry(
                    "100644",
                    ObjectType::Blob,
                    "5626abf0f72e58d7a153368ba57db4c673c0e171",
                    Some(4),
                    "docs/a b.md"
                ),
                entry(
                    "040000",
                    ObjectType::Tree,
                    "aaaa000000000000000000000000000000000000",
                    None,
                    "docs"
                ),
                entry(
                    "160000",
                    ObjectType::Commit,
                    "bbbb000000000000000000000000000000000000",
                    None,
                    "vendor/sub"
                ),
            ]
        );
        // Without --long there is no size field at all, so size_bytes is None.
        let (g, _) = always(OK("100644 blob abcd\tx.md\0"));
        let rows = g.ls_tree("HEAD", &LsTreeOptions::new()).unwrap();
        assert_eq!(rows[0].size_bytes, None);
        assert_eq!(rows[0].path, "x.md");
        // A type git never prints is unreadable, not guessed.
        let (g, _) = always(OK("100644 blobby abcd\tx.md\0"));
        assert_eq!(
            g.ls_tree("HEAD", &LsTreeOptions::new()).unwrap_err().kind(),
            GitFailureKind::Exit
        );
    }

    // ── objects ─────────────────────────────────────────────────────────────

    #[test]
    fn commit_tree_builds_its_argv_and_reads_a_sha_and_fails_on_anything_else() {
        let sha = "c".repeat(40);
        let (g, r) = always(OK(&format!("{sha}\n")));
        assert_eq!(
            g.commit_tree("tree1", &["p1", "p2"], "squash").unwrap(),
            sha
        );
        g.commit_tree("tree1", &[], "m").unwrap();
        // A message that starts with a dash is its own argv element after -m.
        g.commit_tree("tree1", &[], "--amend -x").unwrap();
        assert_eq!(
            argvs(&r),
            [
                args([
                    "commit-tree",
                    "tree1",
                    "-p",
                    "p1",
                    "-p",
                    "p2",
                    "-m",
                    "squash"
                ]),
                args(["commit-tree", "tree1", "-m", "m"]),
                args(["commit-tree", "tree1", "-m", "--amend -x"]),
            ]
        );
        for out in ["", "not a sha\n", &"C".repeat(40)] {
            let (g, _) = always(OK(out));
            assert_eq!(
                g.commit_tree("t", &[], "m").unwrap_err().kind(),
                GitFailureKind::Exit
            );
        }
        refused(g.commit_tree("-x", &[], "m"));
        refused(g.commit_tree("t", &["main", "-x"], "m"));
    }

    #[test]
    fn read_tree_and_write_tree_build_their_argv() {
        let sha = "e".repeat(64);
        let (g, r) = git(&[
            (&["read-tree", "HEAD"], OK("")),
            (&["write-tree"], OK(&format!("{sha}\n"))),
        ]);
        g.read_tree("HEAD").unwrap();
        assert_eq!(g.write_tree().unwrap(), sha);
        assert_eq!(r.calls().len(), 2);
        refused(g.read_tree("--bad"));
        for out in ["", "not a sha\n"] {
            let (g, _) = always(OK(out));
            assert_eq!(g.write_tree().unwrap_err().kind(), GitFailureKind::Exit);
        }
    }

    #[test]
    fn hash_object_feeds_the_bytes_on_stdin_and_reads_a_sha() {
        let sha = "d".repeat(40);
        let (g, r) = always(OK(&format!("{sha}\n")));
        assert_eq!(
            g.hash_object("hello\n", &HashObjectOptions::new()).unwrap(),
            sha
        );
        g.hash_object(b"", &HashObjectOptions::new().write(true))
            .unwrap();
        g.hash_object(
            [0xff, 0, 1],
            &HashObjectOptions::new()
                .object_type(ObjectType::Tree)
                .write(true),
        )
        .unwrap();
        assert_eq!(
            argvs(&r),
            [
                args(["hash-object", "--stdin"]),
                args(["hash-object", "-w", "--stdin"]),
                args(["hash-object", "-t", "tree", "-w", "--stdin"]),
            ]
        );
        assert_eq!(input(&r, 0), b"hello\n");
        assert_eq!(r.calls()[1].opts.input.as_deref(), Some(&b""[..]));
        assert_eq!(input(&r, 2), [0xff, 0, 1]);
        for out in ["", "not a sha\n", &format!("{}\n", "d".repeat(39))] {
            let (g, _) = always(OK(out));
            assert_eq!(
                g.hash_object("x", &HashObjectOptions::new())
                    .unwrap_err()
                    .kind(),
                GitFailureKind::Exit
            );
        }
        let (g, _) = always(FAIL());
        assert!(g.hash_object("x", &HashObjectOptions::new()).is_err());
    }

    #[test]
    fn hash_object_file_passes_the_path_after_dashes() {
        let sha = "d".repeat(40);
        let (g, r) = always(OK(&format!("{sha}\n")));
        g.hash_object_file("-dash.txt", &HashObjectFileOptions::new())
            .unwrap();
        g.hash_object_file(
            "a.bin",
            &HashObjectFileOptions::new()
                .object_type(ObjectType::Blob)
                .write(true)
                .no_filters(true),
        )
        .unwrap();
        assert_eq!(
            argvs(&r),
            [
                args(["hash-object", "--", "-dash.txt"]),
                args([
                    "hash-object",
                    "-t",
                    "blob",
                    "-w",
                    "--no-filters",
                    "--",
                    "a.bin"
                ]),
            ]
        );
        assert_eq!(r.calls()[0].opts.input, None);
    }

    #[test]
    fn object_format_reads_the_two_formats_and_their_empty_trees() {
        let (g, r) = always(OK("sha256\n"));
        assert_eq!(g.object_format().unwrap(), ObjectFormat::Sha256);
        assert_eq!(argvs(&r), [args(["rev-parse", "--show-object-format"])]);
        let (g, _) = always(OK("sha1\n"));
        assert_eq!(g.object_format().unwrap(), ObjectFormat::Sha1);
        let (g, _) = always(OK("md5\n"));
        assert_eq!(g.object_format().unwrap_err().kind(), GitFailureKind::Exit);
        assert_eq!(ObjectFormat::Sha1.empty_tree_id(), EMPTY_TREE_SHA1);
        assert_eq!(ObjectFormat::Sha256.empty_tree_id(), EMPTY_TREE_SHA256);
        assert!(is_full_sha(EMPTY_TREE_SHA1) && is_full_sha(EMPTY_TREE_SHA256));
    }

    #[test]
    fn file_bytes_at_reads_the_blob_verbatim_and_128_as_none() {
        let (g, r) = git(&[
            (&["cat-file", "blob", "HEAD:a b.txt"], OK("x\r\n\0y")),
            (
                &["cat-file", "blob", "HEAD:nope"],
                CommandResult::exited(128),
            ),
            (
                &["cat-file", "blob", "HEAD:./rel"],
                CommandResult::exited(129),
            ),
        ]);
        assert_eq!(
            g.file_bytes_at("HEAD", "a b.txt").unwrap(),
            Some(b"x\r\n\0y".to_vec())
        );
        assert_eq!(g.file_bytes_at("HEAD", "nope").unwrap(), None);
        assert_eq!(
            g.file_bytes_at("HEAD", "./rel").unwrap_err().kind(),
            GitFailureKind::Exit
        );
        assert_eq!(r.calls().len(), 3);
        refused(g.file_bytes_at("--output=x", "a"));
    }

    // ── mktree ──────────────────────────────────────────────────────────────

    /// Names git's fsck reports as `hasDotgit`, besides `.git` in any case.
    fn dotgit_aliases() -> Vec<&'static str> {
        let mut names = vec![
            "git~1",
            "GIT~1",
            ".git.",
            ".git ",
            ".git. . ",
            ".git:x",
            ".Git::$INDEX_ALLOCATION",
            ".git\\x",
            "x\\.git",
            "a\\git~1",
            "git~1 .",
            "git~1:x",
            ".g\u{200c}it",
            "\u{feff}.GIT",
            ".git\u{206f}",
        ];
        // HFS+ ends the name at a directory separator, and on Windows `\` is one.
        if cfg!(windows) {
            names.push(".gi\u{200c}t\\x");
        }
        names
    }

    /// Names close to those that git reads as ordinary names.
    fn dotgit_near_misses() -> Vec<&'static str> {
        let mut names = vec![
            "git",
            ".gi",
            ".gitx",
            ".git-x",
            "git~2",
            "git~1x",
            // HFS+ ignores the code point but does not drop the dot; NTFS does neither.
            ".git\u{200c}.",
            // Only ASCII letters fold.
            ".g\u{130}t",
        ];
        if !cfg!(windows) {
            names.push(".gi\u{200c}t\\x");
        }
        names
    }

    /// Names git's fsck treats as `.gitmodules`.
    fn gitmodules_aliases() -> Vec<&'static str> {
        let mut names = vec![
            ".gitmodules",
            ".GITMODULES",
            ".gitmodules.",
            ".gitmodules :x",
            ".gitmod\u{200c}ules",
            "gitmod~1",
            "GITMOD~4",
            "gitmod~1 ",
            "gi7eba~1",
            "GI7EBA~9",
            "gi7eb~12",
            // fsck reads what follows each backslash as a name of its own (NTFS).
            "x\\.gitmodules",
            "x\\gitmod~1",
        ];
        if cfg!(windows) {
            names.extend([".gitmodules\\x", ".gitmod\u{200c}ules\\x"]);
        }
        names
    }

    fn gitmodules_near_misses() -> Vec<&'static str> {
        let mut names = vec![
            "gitmodules",
            ".gitmodulesx",
            "gitmod~1\\x",
            "gi7eba~1\\x",
            ".gitmodules.\\x",
            "gitmod~",
            "gitmod~5",
            "gi7ebc~1",
            "gi7eba~1x",
            "\u{feff}gitmod~1",
        ];
        // NTFS does not end `.gitmodules` at a backslash; HFS+ does only on Windows.
        if !cfg!(windows) {
            names.extend([".gitmodules\\x", ".gitmod\u{200c}ules\\x"]);
        }
        names
    }

    #[test]
    fn mktree_writes_nul_terminated_rows_on_stdin_the_type_read_from_the_mode() {
        let (blob, tree, commit) = ("a".repeat(40), "b".repeat(40), "c".repeat(40));
        let sha = "e".repeat(64);
        let (g, r) = always(OK(&format!("{sha}\n")));
        let got = g
            .mktree(&[
                MktreeEntry::new("100644", &blob, "a file.txt"),
                MktreeEntry::new("100755", &blob, "run\tme").object_type(ObjectType::Blob),
                MktreeEntry::new("120000", &blob, "link"),
                MktreeEntry::new("040000", &tree, "dir"),
                MktreeEntry::new("160000", &commit, "sub\nmodule"),
            ])
            .unwrap();
        assert_eq!(got, sha);
        assert_eq!(argvs(&r), [args(["mktree", "-z"])]);
        let expected = [
            format!("100644 blob {blob}\ta file.txt"),
            format!("100755 blob {blob}\trun\tme"),
            format!("120000 blob {blob}\tlink"),
            format!("040000 tree {tree}\tdir"),
            format!("160000 commit {commit}\tsub\nmodule"),
        ]
        .join("\0")
            + "\0";
        assert_eq!(input(&r, 0), expected.as_bytes());
        // No entries is the empty tree: git still runs, with nothing on stdin.
        g.mktree(&[]).unwrap();
        assert_eq!(r.calls()[1].opts.input.as_deref(), Some(&b""[..]));
        let (g, _) = always(OK(""));
        assert_eq!(
            g.mktree(&[MktreeEntry::new("100644", &blob, "a")])
                .unwrap_err()
                .kind(),
            GitFailureKind::Exit
        );
    }

    #[test]
    fn mktree_refuses_an_entry_git_would_write_into_a_broken_tree_before_it_runs() {
        let blob = "a".repeat(40);
        let entry = || MktreeEntry::new("100644", &blob, "ok");
        let with = |mode: &str, path: &str| MktreeEntry::new(mode, &blob, path);
        let mut cases: Vec<(Vec<MktreeEntry>, String)> = vec![
            (
                vec![with("100664", "ok")],
                "has mode \"100664\", which git does not write".into(),
            ),
            (vec![with("40000", "ok")], "has mode \"40000\"".into()),
            (
                vec![entry().object_type(ObjectType::Tree)],
                "has type \"tree\", but mode 100644 is a blob".into(),
            ),
            (
                vec![with("040000", "ok").object_type(ObjectType::Blob)],
                "mode 040000 is a tree".into(),
            ),
            (
                vec![MktreeEntry::new("100644", "a".repeat(39), "ok")],
                "needs a full sha".into(),
            ),
            (
                vec![MktreeEntry::new("100644", "HEAD", "ok")],
                "needs a full sha".into(),
            ),
            (
                vec![MktreeEntry::new("100644", "A".repeat(40), "ok")],
                "needs a full sha".into(),
            ),
            (vec![with("100644", "a/b")], "without \"/\" or NUL".into()),
            (vec![with("100644", "a\0b")], "without \"/\" or NUL".into()),
            (
                vec![entry(), MktreeEntry::new("040000", "b".repeat(40), "ok")],
                "entry \"ok\" appears twice".into(),
            ),
        ];
        for path in ["", ".", "..", ".git", ".GIT"]
            .into_iter()
            .chain(dotgit_aliases())
        {
            cases.push((
                vec![with("100644", path)],
                "is not a name git allows".into(),
            ));
        }
        for path in gitmodules_aliases() {
            for mode in ["120000", "040000", "160000"] {
                cases.push((
                    vec![with(mode, path)],
                    format!(
                        "is read by git as .gitmodules, which must be a file (got mode {mode})"
                    ),
                ));
            }
        }
        for (entries, message) in cases {
            let (g, r) = always(OK(&format!("{blob}\n")));
            let said = refused(g.mktree(&entries));
            assert!(said.starts_with("typed-git: mktree: entry "), "{said}");
            assert!(said.contains(&message), "{said} / {message}");
            assert!(r.calls().is_empty());
        }
        // `.gitignore`, `..x` and the near misses git does not read as `.git`
        // are ordinary names, and a `.gitmodules` file or executable is fine.
        let mut fine = vec![with("100644", ".gitignore"), with("100644", "..x")];
        fine.extend(dotgit_near_misses().into_iter().map(|p| with("100644", p)));
        fine.extend(
            gitmodules_near_misses()
                .into_iter()
                .map(|p| with("120000", p)),
        );
        fine.push(with("100644", ".gitmodules"));
        fine.push(with("100755", "gitmod~1"));
        let (g, r) = always(OK(&format!("{blob}\n")));
        g.mktree(&fine).unwrap();
        assert_eq!(r.calls().len(), 1);
    }

    #[test]
    fn a_tree_entry_converts_to_the_mktree_entry_that_writes_it_back() {
        let row = TreeEntry {
            mode: "040000".into(),
            object_type: ObjectType::Tree,
            sha: "b".repeat(40),
            size_bytes: None,
            path: "dir".into(),
        };
        let entry = MktreeEntry::from(&row);
        assert_eq!(
            entry,
            MktreeEntry::new("040000", "b".repeat(40), "dir").object_type(ObjectType::Tree)
        );
    }

    // ── refs ────────────────────────────────────────────────────────────────

    #[test]
    fn update_ref_passes_the_old_value_git_compares_and_the_reflog_reason() {
        let (next, old) = ("a".repeat(40), "b".repeat(64));
        let (g, r) = always(OK(""));
        g.update_ref("refs/heads/data", &next, Some(&old), None)
            .unwrap();
        g.update_ref("refs/heads/data", &next, None, None).unwrap();
        g.update_ref("HEAD", "main", Some(&old), Some("-m store: write"))
            .unwrap();
        assert_eq!(
            argvs(&r),
            [
                args(["update-ref", "refs/heads/data", &next, &old]),
                // An empty old value is git's "must not exist yet".
                args(["update-ref", "refs/heads/data", &next, ""]),
                args(["update-ref", "-m", "-m store: write", "HEAD", "main", &old]),
            ]
        );
        let (g, _) = always(FAIL());
        assert_eq!(
            g.update_ref("refs/heads/x", &next, None, None)
                .unwrap_err()
                .kind(),
            GitFailureKind::Exit
        );
    }

    #[test]
    fn update_ref_refuses_a_short_ref_name_and_an_old_value_that_is_not_a_full_sha() {
        let (g, r) = always(OK(""));
        let sha = "a".repeat(40);
        for name in ["main", "heads/main", "ORIG_HEAD", "refs", ""] {
            assert_eq!(
                refused(g.update_ref(name, &sha, None, None)),
                format!(
                    "typed-git: update_ref: ref must be HEAD or start with \"refs/\" (got {})",
                    quoted(name)
                )
            );
        }
        // A name would resolve when git checks it, so the check could never fail.
        for old in ["refs/heads/main", "HEAD", &"a".repeat(12), ""] {
            assert!(
                refused(g.update_ref("refs/heads/main", &sha, Some(old), None))
                    .starts_with("typed-git: update_ref: old_sha must be a full sha")
            );
        }
        assert!(refused(g.update_ref("-x", &sha, None, None)).contains("ref must not start"));
        assert!(
            refused(g.update_ref("refs/heads/a", "-x", None, None)).contains("sha must not start")
        );
        assert!(
            refused(g.update_ref("refs/heads/a", &sha, Some("-x"), None))
                .contains("old_sha must not start")
        );
        assert!(r.calls().is_empty());
    }

    #[test]
    fn delete_ref_names_the_expected_sha_and_refuses_options() {
        let (g, r) = always(OK(""));
        g.delete_ref("refs/heads/cas", "abc").unwrap();
        assert_eq!(
            argvs(&r),
            [args(["update-ref", "-d", "refs/heads/cas", "abc"])]
        );
        refused(g.delete_ref("refs/heads/a", "-x"));
        refused(g.delete_ref("-x", "abc"));
        let (g, _) = always(FAIL());
        assert!(g.delete_ref("refs/heads/a", "abc").is_err());
    }

    // ── merge-tree ──────────────────────────────────────────────────────────

    fn merge_git(version: &str, result: CommandResult) -> (Git, Arc<FakeRunner>) {
        let (g, r) = always(result);
        (g.with_git_version(version.parse().unwrap()), r)
    }

    #[test]
    fn merge_tree_argv_and_its_merge_base() {
        let (g, r) = merge_git("2.50.1", OK("deadbeef\0"));
        g.merge_tree("x", "main", Some("abc")).unwrap();
        g.merge_tree("a", "b", None).unwrap();
        assert_eq!(
            argvs(&r),
            [
                args([
                    "merge-tree",
                    "--write-tree",
                    "--name-only",
                    "-z",
                    "--merge-base=abc",
                    "x",
                    "main"
                ]),
                args(["merge-tree", "--write-tree", "--name-only", "-z", "a", "b"]),
            ]
        );
        refused(g.merge_tree("main", "-x", None));
        refused(g.merge_tree("-x", "main", None));
    }

    #[test]
    fn merge_tree_reads_clean_conflict_and_a_refusal_on_exit_1() {
        let (g, _) = merge_git("2.50.1", OK("t1\0"));
        assert_eq!(
            g.merge_tree("a", "b", None).unwrap(),
            MergeTreeOutcome::Clean { tree: "t1".into() }
        );
        let conflict = CommandResult::exited(1)
            .stdout("t2\0a.txt\0w\u{e9}ird \"name\".txt\0\x001\0a.txt\0Auto-merging\0");
        let (g, _) = merge_git("2.50.1", conflict);
        let got = g.merge_tree("a", "b", None).unwrap();
        assert_eq!(
            got,
            MergeTreeOutcome::Conflict {
                tree: "t2".into(),
                conflicts: vec!["a.txt".into(), "w\u{e9}ird \"name\".txt".into()],
            }
        );
        assert_eq!(got.tree(), "t2");
        // A name git cannot merge exits 1 like a conflict, with nothing on stdout.
        let (g, _) = merge_git("2.50.1", CommandResult::exited(1));
        assert_eq!(
            g.merge_tree("main", "nope", None).unwrap_err().kind(),
            GitFailureKind::Exit
        );
        let (g, _) = merge_git("2.50.1", FAIL());
        assert!(g.merge_tree("a", "b", None).is_err());
    }

    #[test]
    fn merge_tree_needs_git_2_38_and_2_40_with_a_merge_base_and_has_no_fallback() {
        let (g, r) = merge_git("2.37.9", OK("t\0"));
        let err = g.merge_tree("a", "b", None).unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::UnsupportedGit);
        assert_eq!(
            err.unsupported().unwrap().feature,
            Some(GitFeature::MergeTreeWriteTree)
        );
        let (g, _) = merge_git("2.39.0", OK("t\0"));
        assert!(g.merge_tree("a", "b", None).is_ok());
        let err = g.merge_tree("a", "b", Some("c")).unwrap_err();
        assert_eq!(
            err.unsupported().unwrap().feature,
            Some(GitFeature::MergeTreeMergeBase)
        );
        assert_eq!(
            err.message(),
            "merge-tree --merge-base needs git 2.40 or later; found 2.39.0."
        );
        assert_eq!(r.calls().len(), 0);
    }

    // ── cat-file --batch ────────────────────────────────────────────────────

    const A: &str = "1111111111111111111111111111111111111111";
    const B: &str = "2222222222222222222222222222222222222222";
    const T: &str = "3333333333333333333333333333333333333333";

    /// A fake `cat-file`: `--batch-check` answers each name from `objects`
    /// (`missing` when absent), `--batch` prints each sha's content.
    fn cat_file(objects: &'static [(&str, &str, &str, &[u8])]) -> (Git, Arc<FakeRunner>) {
        let runner = Arc::new(FakeRunner::from_fn(move |argv, opts| {
            let input = String::from_utf8(opts.input.clone().unwrap_or_default()).unwrap();
            let mut out = Vec::new();
            for line in input.lines() {
                let found = objects.iter().find(|o| o.0 == line || o.1 == line);
                if argv == args(["cat-file", "--batch-check"]) {
                    match found {
                        Some((_, sha, kind, bytes)) => {
                            out.extend(format!("{sha} {kind} {}\n", bytes.len()).bytes());
                        }
                        None => out.extend(format!("{line} missing\n").bytes()),
                    }
                } else {
                    let (_, sha, kind, bytes) = found.unwrap();
                    out.extend(format!("{sha} {kind} {}\n", bytes.len()).bytes());
                    out.extend_from_slice(bytes);
                    out.push(b'\n');
                }
            }
            Some(CommandResult::exited(0).stdout(out))
        }));
        (Git::new("/repo").with_runner(runner.clone()), runner)
    }

    const OBJECTS: &[(&str, &str, &str, &[u8])] = &[
        ("HEAD:a.txt", A, "blob", b"hello\n"),
        ("HEAD:bin", B, "blob", &[1, 2, 0, 3]),
        ("HEAD:dir", T, "tree", b"xxxxxxxx"),
    ];

    #[test]
    fn cat_file_batch_checks_sizes_then_reads_blobs_by_sha() {
        let (g, r) = cat_file(OBJECTS);
        let names = [
            "HEAD:dir",
            "HEAD:a.txt",
            "HEAD:nope",
            "HEAD:bin",
            "HEAD:a.txt",
        ];
        let got = g
            .cat_file_batch(&names, &CatFileBatchOptions::new())
            .unwrap();
        let keys: Vec<&str> = got.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(keys, ["HEAD:dir", "HEAD:a.txt", "HEAD:nope", "HEAD:bin"]);
        assert_eq!(
            got[0].1,
            CatFileEntry::NotBlob {
                object_type: "tree".into(),
                sha: T.into(),
                size: 8
            }
        );
        assert_eq!(
            got[1].1,
            CatFileEntry::Text {
                sha: A.into(),
                size: 6,
                bytes: b"hello\n".to_vec()
            }
        );
        assert_eq!(got[2].1, CatFileEntry::Missing);
        assert!(matches!(&got[3].1, CatFileEntry::Binary { bytes, .. } if bytes == &[1, 2, 0, 3]));
        let calls = r.calls();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].args, args(["cat-file", "--batch-check"]));
        assert_eq!(
            calls[0].opts.input.as_deref(),
            Some(&b"HEAD:dir\nHEAD:a.txt\nHEAD:nope\nHEAD:bin\n"[..])
        );
        assert_eq!(calls[0].opts.max_output_bytes, None);
        assert_eq!(calls[1].args, args(["cat-file", "--batch"]));
        assert_eq!(
            calls[1].opts.input.as_deref(),
            Some(format!("{A}\n{B}\n").as_bytes())
        );
        // An output cap sized to the answer: each blob plus its overhead.
        assert_eq!(calls[1].opts.max_output_bytes, Some(6 + 4 + 2 * 160));
    }

    #[test]
    fn cat_file_batch_reads_a_submodule_not_in_this_repository_as_missing() {
        // git 2.51 and later; older git answers `HEAD:lib missing`.
        let answer = format!("{A} submodule\n");
        let runner = Arc::new(FakeRunner::from_fn(move |_, _| {
            Some(CommandResult::exited(0).stdout(answer.clone()))
        }));
        let got = Git::new("/repo")
            .with_runner(runner)
            .cat_file_batch(&["HEAD:lib"], &CatFileBatchOptions::new())
            .unwrap();
        assert_eq!(got, [("HEAD:lib".to_string(), CatFileEntry::Missing)]);
    }

    #[test]
    fn a_caller_set_output_cap_wins_over_the_sized_one() {
        let (g, r) = cat_file(OBJECTS);
        g.clone()
            .with_max_output_bytes(1 << 20)
            .cat_file_batch(&["HEAD:a.txt"], &CatFileBatchOptions::new())
            .unwrap();
        g.with_call(&CallOptions::new().max_output_bytes(7 << 20))
            .cat_file_batch(&["HEAD:a.txt"], &CatFileBatchOptions::new())
            .unwrap();
        let caps: Vec<_> = r.calls().iter().map(|c| c.opts.max_output_bytes).collect();
        assert_eq!(
            caps,
            [Some(1 << 20), Some(1 << 20), Some(7 << 20), Some(7 << 20)]
        );
        assert!(matches!(r.calls()[1].opts.env, EnvMode::Inherit));
    }

    #[test]
    fn chunks_split_the_content_reads_and_the_first_holds_the_settled_entries() {
        let (g, _) = cat_file(OBJECTS);
        let names = ["HEAD:a.txt", "HEAD:bin", "HEAD:dir", "HEAD:nope"];
        let opts = CatFileBatchOptions::new().chunk_bytes(5).max_bytes(5);
        let chunks: Vec<_> = g
            .cat_file_batch_chunks(&names, &opts)
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        // a.txt (6 bytes) is too large; only bin is read.
        assert_eq!(chunks.len(), 1);
        let keys: Vec<&str> = chunks[0].iter().map(|(n, _)| n.as_str()).collect();
        // The group's entries, then the missing names, then the rest in order.
        assert_eq!(keys, ["HEAD:bin", "HEAD:nope", "HEAD:a.txt", "HEAD:dir"]);
        assert_eq!(
            chunks[0][2].1,
            CatFileEntry::TooLarge {
                sha: A.into(),
                size: 6
            }
        );
        let (g, r) = cat_file(OBJECTS);
        let opts = CatFileBatchOptions::new().chunk_bytes(1);
        let chunks: Vec<_> = g
            .cat_file_batch_chunks(&names, &opts)
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert_eq!(chunks.iter().map(Vec::len).collect::<Vec<_>>(), [3, 1]);
        assert_eq!(r.calls().len(), 3);
        // No git runs until the iterator is advanced.
        let pending = g.cat_file_batch_chunks(&names, &opts).unwrap();
        assert_eq!(r.calls().len(), 3);
        drop(pending);
    }

    #[test]
    fn no_names_is_one_empty_chunk_and_an_empty_result() {
        let (g, r) = cat_file(OBJECTS);
        let chunks: Vec<_> = g
            .cat_file_batch_chunks(&[], &CatFileBatchOptions::new())
            .unwrap()
            .collect();
        assert_eq!(chunks.len(), 1);
        assert!(chunks[0].as_ref().unwrap().is_empty());
        assert!(
            g.cat_file_batch(&[], &CatFileBatchOptions::new())
                .unwrap()
                .is_empty()
        );
        assert!(r.calls().is_empty());
    }

    #[test]
    fn a_bad_name_or_chunk_size_is_refused_before_git_runs() {
        let (g, r) = cat_file(OBJECTS);
        for bad in ["", "a\nb", "a\0b", "HEAD:a.txt\r"] {
            let said = refused(g.cat_file_batch(&[bad], &CatFileBatchOptions::new()));
            assert!(
                said.starts_with("typed-git: cat_file_batch: a name must be"),
                "{said}"
            );
        }
        assert_eq!(
            refused(g.cat_file_batch(&["HEAD:a.txt"], &CatFileBatchOptions::new().chunk_bytes(0))),
            "typed-git: cat_file_batch: chunk_bytes must be a positive number (got 0)"
        );
        // max_bytes 0 is allowed: every non-empty blob is too large.
        let got = g
            .cat_file_batch(&["HEAD:a.txt"], &CatFileBatchOptions::new().max_bytes(0))
            .unwrap();
        assert!(matches!(got[0].1, CatFileEntry::TooLarge { .. }));
        assert_eq!(r.calls().len(), 1);
    }

    #[test]
    fn an_answer_cat_file_batch_cannot_read_fails() {
        let check = |out: String| {
            let (g, _) = always(OK(&out));
            let err = g
                .cat_file_batch(&["a", "b"], &CatFileBatchOptions::new())
                .unwrap_err();
            assert_eq!(err.kind(), GitFailureKind::Exit, "{out:?}");
            err.to_string()
        };
        assert!(check(format!("{A} blob 1\n")).contains("git answered 1 lines for 2 names"));
        assert!(
            check(format!("{A} blob 1\n{A} blob x\n")).contains("cannot read git's answer for b")
        );
        assert!(
            check(format!("{A} blob 1\n{A} blob 1\r\n")).contains("cannot read git's answer for b")
        );
        // A trailing newline is required: without it the last line is lost.
        assert!(check(format!("{A} blob 1\n{A} blob 1")).contains("git answered 1 lines"));

        let content = |out: Vec<u8>| {
            let runner = Arc::new(FakeRunner::from_fn(move |argv, _| {
                Some(if argv == args(["cat-file", "--batch-check"]) {
                    CommandResult::exited(0).stdout(format!("{A} blob 3\n"))
                } else {
                    CommandResult::exited(0).stdout(out.clone())
                })
            }));
            let err = Git::new("/r")
                .with_runner(runner)
                .cat_file_batch(&["a"], &CatFileBatchOptions::new())
                .unwrap_err();
            assert_eq!(err.kind(), GitFailureKind::Exit);
            err.to_string()
        };
        assert!(content(Vec::new()).contains("git's output for a is cut short"));
        assert!(content(format!("{A} blob 3\nabc").into_bytes()).contains("cut short"));
        assert!(
            content(format!("{B} blob 3\nabc\n").into_bytes()).contains("unexpected header for a")
        );
    }

    #[test]
    fn a_failing_git_stops_the_chunks() {
        let (g, _) = always(FAIL());
        let mut chunks = g
            .cat_file_batch_chunks(&["a"], &CatFileBatchOptions::new())
            .unwrap();
        assert!(chunks.next().unwrap().is_err());
        assert!(chunks.next().is_none());
    }
}
