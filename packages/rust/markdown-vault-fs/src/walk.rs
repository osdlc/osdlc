//! Vault walk with a **visibility policy**.
//!
//! A walk that hardcodes one rule — skip anything
//! starting with `.` or `_` — cannot serve both needs: media needs
//! `_attachments/`, notes must NOT see `_system/`. The rule becomes a parameter
//! and each capability names the policy it wants at the call site.
//!
//! The walk reads through a [`Vfs`], so the same rules hold on a disk, in a
//! test's in-memory tree and behind a wasm host. [`crate::native`] has the
//! one-line forms over the real filesystem.
//!
//! The traversal is [`vfs_walk`]'s. This module is the vault layer on it:
//! the visibility policy, the excluded files, notes versus attachments and
//! multi-root scoping become the filter it passes in.
//!
//! Entries come back in **tree order**: depth-first, and ordered within each
//! directory by name as a `String` (byte order). That is a stability
//! guarantee, not a collation one: the same vault always yields the same
//! sequence, and nothing more is promised. Callers that need a collation state
//! it themselves.
//!
//! # Excluded files by default
//!
//! Every walk applies the vault's excluded files ([`crate::hide`]), read from
//! `.obsidian/app.json`, unless the caller passes its own rules or turns them
//! off with [`Hide`]. `Everything` walks never apply them.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::panic::AssertUnwindSafe;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use vfs_seam::{Vfs, VfsError};
use vfs_walk::Candidate;

use crate::hide::{self, HideRules};
use crate::path::is_ignorable;

/// Which entries a walk can see.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Visibility {
    /// Skip dot- AND underscore-prefixed entries. What notes, stats and the
    /// site pipeline want: `_system/` is configuration, not content.
    ContentNotes,
    /// Skip only dot-prefixed entries, so `_attachments/` is visible. What
    /// graph and media want.
    IncludingUnderscore,
    /// Skip nothing but `.git`. For backup and integrity sweeps.
    Everything,
}

impl Visibility {
    fn skips(&self, name: &str) -> bool {
        // A file system that skips characters that draw nothing opens
        // `.obsidian` under a name that starts with one. A note with nothing
        // else before its `.md` counts as hidden too.
        let name = name.trim_start_matches(is_ignorable);
        match self {
            Visibility::ContentNotes => name.starts_with('.') || name.starts_with('_'),
            Visibility::IncludingUnderscore => name.starts_with('.'),
            Visibility::Everything => name == ".git",
        }
    }

    /// Whether a vault-relative path is visible under this policy — the same
    /// per-component rule [`walk`] applies, asked of a path that did **not**
    /// come from a walk.
    ///
    /// A walk answers "what is in this vault"; a per-path read op is handed a
    /// path by a client and has to answer "is this something the vault
    /// surfaces at all". Containment cannot answer it: `.obsidian/`, `.git/`
    /// and `.trash/` are all *inside* the vault, and an op guarded by
    /// containment alone will serve a file the equivalent listing would never
    /// have shown. A host's asset endpoint is the case this
    /// exists for.
    ///
    /// Expects the normalised form [`crate::path::lexical::validate_relative`] returns
    /// — forward slashes, no empty / `.` / `..` segments. A backslash-
    /// separated path is treated as one component, which is why the guard runs
    /// *after* validation rather than instead of it.
    pub fn admits_path(&self, rel: &str) -> bool {
        !rel.split('/').any(|seg| self.skips(seg))
    }

    /// [`Self::admits_path`] with the vault's hide rules on top: a path
    /// under an excluded file or folder is not admitted. `Everything`
    /// ignores them, as the walk does.
    pub fn admits_path_hiding(&self, rel: &str, hide: &HideRules) -> bool {
        self.admits_path(rel) && (*self == Visibility::Everything || !hide.hides_path(rel, false))
    }
}

/// A caller's own excluded-files list, as a function. Cheap to clone.
///
/// The function runs at the start of every walk and every admission query, so
/// keep it quick: return rules compiled when the list last changed. Do not call
/// back into a cache from it, or take a lock a cache's caller may hold.
///
/// A cache does not notice the list changed. Call `refresh_now` after a change
/// (`refresh` may reuse a walk younger than its TTL); until then, a change
/// batch applies the new list only to the paths it names.
pub struct HideSource(AssertUnwindSafe<Arc<dyn Fn() -> Arc<HideRules> + Send + Sync>>);

impl HideSource {
    /// A source that asks `rules` for the current list.
    pub fn new(rules: impl Fn() -> Arc<HideRules> + Send + Sync + 'static) -> Self {
        HideSource(AssertUnwindSafe(Arc::new(rules)))
    }
}

impl Clone for HideSource {
    fn clone(&self) -> Self {
        HideSource(AssertUnwindSafe(Arc::clone(&self.0.0)))
    }
}

impl std::fmt::Debug for HideSource {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("HideSource(..)")
    }
}

/// Which excluded-files list a walk applies.
#[derive(Debug, Clone, Default)]
#[non_exhaustive]
pub enum Hide {
    /// The vault's own list, read from `.obsidian/app.json` at the start of
    /// the walk. A missing or unreadable file hides nothing.
    #[default]
    Vault,
    /// These rules, as the caller compiled them.
    Rules(Arc<HideRules>),
    /// Rules the caller keeps itself and may change between walks. See
    /// [`HideSource`].
    Source(HideSource),
    /// Hide nothing beyond the visibility policy.
    Off,
}

/// What to collect.
#[derive(Debug, Clone)]
pub struct WalkOptions {
    /// Which dot- and underscore-prefixed entries the walk skips.
    pub visibility: Visibility,
    /// Collect `.md` notes.
    pub notes: bool,
    /// Collect non-`.md` files as attachments. `IncludingUnderscore` plus
    /// this is the graph/media combination.
    pub attachments: bool,
    /// Extension allowlist for attachments (lowercase, no dot). Empty means
    /// "any non-markdown file".
    pub attachment_extensions: Vec<String>,
    /// Substring exclusions, matched against the vault-relative path.
    ///
    /// SUBSTRING, not glob: user notes in the vault depend on the substring
    /// semantics the node scanners already have, and "fixing" it to globbing
    /// would silently change which files people's saved excludes match.
    pub exclude: Vec<String>,
    /// Skip files smaller than this. Use it to drop icons and other tiny
    /// images. A symlink is measured by its target's size under
    /// [`Symlinks::Inside`], and by its own under [`Symlinks::List`].
    pub min_bytes: u64,
    /// Vault-relative subtrees to walk, in precedence order. Empty — the
    /// default — walks the whole vault.
    ///
    /// A root of `.` is the vault root, and its entries are keyed identically
    /// to the same files reached by an explicit root or by the whole-vault
    /// walk: `CurDir` components are dropped, so nothing carries a `./`
    /// prefix that would both dirty the cache key and trip the hidden-segment
    /// filter.
    ///
    /// **First root wins.** Overlapping roots (`[_attachments,
    /// _attachments/2024]`) yield each file once, attributed to the first root
    /// that reached it, so a config note cannot double-count by nesting.
    pub roots: Vec<String>,
    /// The vault's excluded files ([`crate::hide`]), a layer on top of
    /// `visibility`. Hidden folders are pruned. Ignored under `Everything`,
    /// so backup and integrity walks see everything.
    pub hide: Hide,
    /// What the walk does with a symlink it can see. [`Symlinks::Inside`] by
    /// default: a symlink is listed as a file (see [`Entry::is_symlink`]) when
    /// it leads to a file in the vault, and left out otherwise, so a caller
    /// that reads what the walk lists stays in the vault. A link to a file the
    /// vault hides is left out too: one that is excluded ([`Self::hide`]), or
    /// that has a dot name or lies in a dot folder (under
    /// [`Visibility::Everything`], one in `.git`). So is a link to a file that
    /// `exclude`, `skip_names` or `prune_dirs` keeps out. A leading `_` in the
    /// target's path does not count, and neither does a target outside `roots`:
    /// the vault is what a link must stay in.
    ///
    /// [`Symlinks::List`] lists every symlink, wherever it leads. A sweep that
    /// must see each one, such as a backup, asks for it.
    ///
    /// Under every policy a symlinked folder below the walk's start is never
    /// entered, and the start itself, the vault folder or a root, is entered
    /// even where it is a symlink.
    pub symlinks: Symlinks,
    /// What the walk does when a folder cannot be listed or a file cannot be
    /// statted. [`Errors::Skip`] by default: a folder that cannot be listed
    /// yields nothing, and a file that cannot be statted is listed with size
    /// 0 and no time, so a projection survives one unreadable file.
    /// [`Errors::Report`] does the same and records each error in
    /// [`WalkOutcome::errors`]. [`Errors::Propagate`] fails the walk with
    /// [`WalkError::Io`].
    pub errors: Errors,
    /// File and folder names skipped wherever they appear, such as
    /// `.DS_Store`. Exact, case-sensitive matches on the name alone.
    pub skip_names: Vec<String>,
    /// Folder names never entered, such as `.git`, `.obsidian`, `.trash` or
    /// `node_modules`. Exact, case-sensitive matches on the name alone. Only
    /// needed where the visibility policy lets the folder through (an
    /// `Everything` walk, or a name with no leading dot).
    pub prune_dirs: Vec<String>,
}

impl Default for WalkOptions {
    fn default() -> Self {
        WalkOptions {
            visibility: Visibility::ContentNotes,
            notes: true,
            attachments: false,
            attachment_extensions: Vec::new(),
            exclude: Vec::new(),
            min_bytes: 0,
            roots: Vec::new(),
            hide: Hide::Vault,
            symlinks: Symlinks::Inside,
            errors: Errors::Skip,
            skip_names: Vec::new(),
            prune_dirs: Vec::new(),
        }
    }
}

impl WalkOptions {
    /// notes / stats / sites: visible `.md` only.
    pub fn content_notes() -> Self {
        WalkOptions::default()
    }

    /// graph / media: notes plus attachments, `_attachments/` included.
    pub fn notes_and_attachments() -> Self {
        WalkOptions {
            visibility: Visibility::IncludingUnderscore,
            notes: true,
            attachments: true,
            ..Default::default()
        }
    }
}

/// One entry the walk found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    /// Vault-relative, `/`-separated.
    pub rel: String,
    /// The vault directory joined with `rel`.
    pub abs: PathBuf,
    /// Whether the entry is a `.md` note, not an attachment.
    pub is_note: bool,
    /// Size in bytes.
    pub size: u64,
    /// Last modification in nanoseconds since the Unix epoch, from the same
    /// [`Vfs::metadata`] call that produced `size`, so an incremental cache
    /// can stamp `(size, mtime)` without a second stat per file. `None` when
    /// the host could not supply one, which a cache must treat as never
    /// fresh. [`Entry::mtime_ms_f64`] is node's `mtimeMs` for it.
    pub mtime_ns: Option<i64>,
    /// The walk does not follow links, so `size`/`mtime_ns` describe the
    /// LINK for a symlink entry. A cache that stamps file contents must
    /// re-stat these through the link.
    pub is_symlink: bool,
}

impl Entry {
    /// [`Entry::mtime_ns`] in whole milliseconds, rounded down.
    pub fn mtime_ms(&self) -> Option<i64> {
        self.mtime_ns.map(vfs_seam::ns_to_ms)
    }

    /// [`Entry::mtime_ns`] in fractional milliseconds, equal to node's
    /// `statSync().mtimeMs` ([`vfs_seam::ns_to_ms_f64`]).
    pub fn mtime_ms_f64(&self) -> Option<f64> {
        self.mtime_ns.map(vfs_seam::ns_to_ms_f64)
    }
}

/// A walk plus what it could not reach.
#[derive(Debug, Default)]
pub struct WalkOutcome {
    /// The entries found, in walk order.
    pub entries: Vec<Entry>,
    /// Configured roots that do not exist. Reported, never fatal: a vault
    /// legitimately lacks a root until the user creates it, and the UI says so
    /// rather than silently reporting zero files. A root the walk cannot get
    /// at for another reason, such as a folder above it that it may not
    /// enter, is here under [`Errors::Skip`] only: [`Errors::Report`] puts it
    /// in [`WalkOutcome::errors`], and [`Errors::Propagate`] fails the walk.
    pub missing_roots: Vec<String>,
    /// Each folder the walk could not list and each file it lists but could
    /// not stat, in the order met, once each. A file that went away between
    /// its folder's listing and its stat is here too, as `NotFound`. A file
    /// the walk does not list (not collected, or under
    /// [`WalkOptions::min_bytes`] at the size 0 a failed stat gives it) is
    /// not. Only filled under [`Errors::Report`].
    pub errors: Vec<VfsError>,
}

/// Why a walk stopped. Only returned when [`Symlinks::Refuse`] or
/// [`Errors::Propagate`] asks for it. The same type as `vfs-walk`'s.
pub use vfs_walk::WalkError;

/// What a walk does when a folder cannot be listed or a file cannot be
/// statted ([`WalkOptions::errors`]). The same type as `vfs-walk`'s.
pub use vfs_walk::Errors;

/// What a walk does with a symlink ([`WalkOptions::symlinks`]). The same type
/// as `vfs-walk`'s.
pub use vfs_walk::Symlinks;

/// Walk a vault through `vfs`, applying the visibility policy.
///
/// With the default options nothing fails: I/O errors on individual entries
/// are skipped, as a projection must survive one unreadable file exactly as
/// it must survive one malformed note. [`Symlinks::Refuse`] and
/// [`Errors::Propagate`] turn those into errors. Under [`Errors::Report`],
/// [`walk_reporting`] returns what was skipped; this function drops it.
pub fn walk(vfs: &dyn Vfs, vault_dir: &Path, opts: &WalkOptions) -> Result<Vec<Entry>, WalkError> {
    Ok(walk_reporting(vfs, vault_dir, opts)?.entries)
}

/// [`walk`], additionally reporting configured roots that are not there and,
/// under [`Errors::Report`], what the walk could not read.
///
/// The traversal is `vfs-walk`'s. This function turns the vault rules into
/// its filter: the visibility policy and the excluded files decide what the
/// vault shows, and the note, attachment and exclude options decide what this
/// walk collects.
pub fn walk_reporting(
    vfs: &dyn Vfs,
    vault_dir: &Path,
    opts: &WalkOptions,
) -> Result<WalkOutcome, WalkError> {
    let hide = opts.hide_rules(vfs, vault_dir);
    let hide = hide.as_deref();

    let rooted = !opts.roots.is_empty();
    // First root wins across overlapping roots. Only consulted on a rooted
    // walk: the whole-vault walk visits each file once.
    let seen = RefCell::new(HashSet::new());
    let collects = |rel: &str| -> bool {
        let name = rel.rsplit('/').next().unwrap_or(rel);
        opts.collects(rel, name) && (!rooted || seen.borrow_mut().insert(rel.to_owned()))
    };
    // A refused link fails the walk whatever it points at, so with links
    // refused the collect rules wait until the walk has looked at the file.
    // Otherwise they run first and spare the stat.
    let collect_early = opts.symlinks != Symlinks::Refuse;
    let filter = |c: &Candidate<'_>| {
        shows(opts.visibility, hide, rooted, c) && (c.is_dir || !collect_early || collects(c.rel))
    };
    let inner = vfs_walk::WalkOptions {
        skip_names: opts.skip_names.clone(),
        prune_dirs: opts.prune_dirs.clone(),
        filter: Some(&filter),
        symlinks: opts.symlinks,
        errors: opts.errors,
    };

    let mut subtrees = Vec::new();
    let mut missing_roots = Vec::new();
    if rooted {
        for root in &opts.roots {
            let Some(rel) = root_inside(vault_dir, root) else {
                continue;
            };
            let start = join_rel(vault_dir, &rel);
            if !vfs.exists(&start) && (opts.errors == Errors::Skip || !unreachable(vfs, &start)) {
                missing_roots.push(root.clone());
                continue;
            }
            subtrees.push(rel);
        }
    } else {
        subtrees.push(String::new());
    }

    let mut entries = Vec::new();
    let mut errors = Vec::new();
    // Overlapping roots list a folder under both; it is reported once.
    let mut reported = HashSet::new();
    for sub in &subtrees {
        let vfs_walk::WalkOutcome {
            entries: found_entries,
            errors: met,
        } = vfs_walk::walk_subtree(vfs, vault_dir, sub, &inner)?;
        // A stat error is reported only for a file the walk lists.
        let mut dropped = HashSet::new();
        for found in found_entries {
            let taken = match &found.target {
                Some(target) => opts.takes_target(target, hide),
                None => found.size >= opts.min_bytes,
            };
            if !taken || (!collect_early && !collects(&found.rel)) {
                if !met.is_empty() {
                    dropped.insert(found.abs);
                }
                continue;
            }
            let name = found.rel.rsplit('/').next().unwrap_or(&found.rel);
            entries.push(Entry {
                is_note: is_note(name),
                rel: found.rel,
                abs: found.abs,
                size: found.size,
                mtime_ns: found.mtime_ns,
                is_symlink: found.is_symlink,
            });
        }
        errors.extend(met.into_iter().filter(|e| {
            !dropped.contains(e.path()) && (!rooted || reported.insert(e.path().to_path_buf()))
        }));
    }

    // No sort here. The name order inside each folder already makes the
    // sequence deterministic; a collation is the caller's to declare. See the
    // module docs.
    Ok(WalkOutcome {
        entries,
        missing_roots,
        errors,
    })
}

/// Whether `path`, which [`Vfs::exists`] denies, may be there all the same:
/// a stat fails, and not because nothing is there or the host has no such
/// names.
fn unreachable(vfs: &dyn Vfs, path: &Path) -> bool {
    use std::io::ErrorKind::{InvalidFilename, InvalidInput, NotADirectory, NotFound};
    vfs.metadata(path).is_err_and(|e| {
        !matches!(
            e.kind(),
            NotFound | NotADirectory | InvalidFilename | InvalidInput
        )
    })
}

/// The content notes of a vault through `vfs`, as vault-relative paths.
/// Default options, so it cannot fail.
pub fn walk_notes(vfs: &dyn Vfs, vault_dir: &Path) -> Vec<String> {
    walk(vfs, vault_dir, &WalkOptions::content_notes())
        .unwrap_or_default()
        .into_iter()
        .map(|e| e.rel)
        .collect()
}

/// Whether the vault shows this file or folder: the visibility policy and the
/// excluded files. A folder it does not show is not entered.
///
/// The starting folder of a rooted walk is never asked about, and folders
/// above it are never visited, so for a file the whole vault-relative path is
/// checked again: a root inside a hidden or underscore folder cannot smuggle
/// in files the same policy hides anywhere else.
fn shows(
    visibility: Visibility,
    hide: Option<&HideRules>,
    rooted: bool,
    c: &Candidate<'_>,
) -> bool {
    if visibility.skips(c.name) {
        return false;
    }
    if c.is_dir {
        return hide.is_none_or(|h| !h.hides(c.rel, true));
    }
    if let Some(h) = hide {
        let hidden = if rooted {
            h.hides_path(c.rel, false)
        } else {
            h.hides(c.rel, false)
        };
        if hidden {
            return false;
        }
    }
    visibility.admits_path(c.rel)
}

/// Whether `path` (or a bare file name) ends in `.md`, in any case.
pub fn is_note(path: &str) -> bool {
    path.to_lowercase().ends_with(".md")
}

/// What a walk makes of one path. See [`WalkOptions::admission`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Admission {
    /// The walk never lists this path, whatever is on disk. A cache ignores
    /// a change to it.
    Outside,
    /// The path is the walk's, but the walk would not list it now: it is
    /// gone, too small, a folder, a symlink that [`WalkOptions::symlinks`]
    /// keeps out, or under a symlinked folder or a folder that cannot be
    /// listed. A cache drops it.
    Unlisted,
    /// The file system answers for the path, but a folder on the way lists
    /// it under another spelling: another case on a case-insensitive file
    /// system, or another Unicode form (NFD on HFS+), as when a watcher
    /// reports a path otherwise than the disk spells it. The walk lists it
    /// only by that spelling, which this path does not give, so a cache
    /// drops this one and walks again. The old name after a case-only rename
    /// is one.
    Respelled,
    /// The walk would list it. A cache reads it.
    Listed,
}

impl WalkOptions {
    /// The excluded-files rules this walk applies, read from the vault for
    /// [`Hide::Vault`]. `None` when it applies none: [`Hide::Off`], an empty
    /// list, or an `Everything` walk.
    fn hide_rules(&self, vfs: &dyn Vfs, vault_dir: &Path) -> Option<Arc<HideRules>> {
        if self.visibility == Visibility::Everything {
            return None;
        }
        match &self.hide {
            Hide::Vault => Some(hide::load(vfs, vault_dir).rules),
            Hide::Rules(rules) => Some(Arc::clone(rules)),
            Hide::Source(source) => Some((*source.0)()),
            Hide::Off => None,
        }
        .filter(|h| !h.is_empty())
    }

    /// What this walk makes of the file at vault-relative `rel`: the same
    /// rules [`walk`] applies, asked of a path that did not come from a walk.
    /// For a cache that is told a path changed and must decide whether to
    /// ignore it, drop it or read it.
    ///
    /// The roots, the skip and prune lists, the visibility policy, the
    /// excluded files (read from the vault for [`Hide::Vault`], asked of the
    /// caller for [`Hide::Source`]), the exclude list and notes versus
    /// attachments decide [`Admission::Outside`]. Then the file system decides
    /// [`Admission::Unlisted`], as the walk reaches a file: by listing each
    /// folder from the walk's start down. A folder on the way that cannot be
    /// listed or is a symlink (never entered), or a file its folder does not
    /// list, is unlisted. So is a folder, a file under
    /// [`WalkOptions::min_bytes`] or a symlink that
    /// [`WalkOptions::symlinks`] keeps out. A name a folder does not list but
    /// the file system still answers for is [`Admission::Respelled`].
    ///
    /// It answers for one path. Under [`Symlinks::Refuse`] a whole walk fails
    /// on any symlink it sees, and under [`Errors::Propagate`] on any error;
    /// neither is checked here.
    ///
    /// A file whose metadata cannot be read for another reason than being
    /// gone is what a walk that skips or reports errors makes of it: listed
    /// with size 0 and no time ([`Admission::Listed`]) when `min_bytes` is 0.
    /// Otherwise, and always under [`Errors::Propagate`], it is
    /// [`Admission::Unlisted`].
    ///
    /// Each call lists the folders on the path; [`WalkOptions::admissions`]
    /// lists each folder once for the whole batch, and a second time only
    /// when the file system answers for a name the first listing lacked.
    ///
    /// Expects the normalised form [`crate::path::lexical::validate_relative`]
    /// returns. A path with an empty, `.` or `..` segment is outside, and so is
    /// one with a drive in it (`Notes/C:/x.md`) on Windows.
    pub fn admission(&self, vfs: &dyn Vfs, vault_dir: &Path, rel: &str) -> Admission {
        let hide = self.hide_rules(vfs, vault_dir);
        let mut listings = Listings::default();
        self.admission_with(vfs, vault_dir, rel, hide.as_deref(), &mut listings)
    }

    /// Whether this walk would list the file at `rel` now:
    /// [`WalkOptions::admission`] is [`Admission::Listed`].
    pub fn admits(&self, vfs: &dyn Vfs, vault_dir: &Path, rel: &str) -> bool {
        self.admission(vfs, vault_dir, rel) == Admission::Listed
    }

    /// [`WalkOptions::admission`] for each of `rels`, in order, reading the
    /// excluded files once and each folder's listing once (twice at most,
    /// see [`WalkOptions::admission`]).
    pub fn admissions<'r>(
        &self,
        vfs: &dyn Vfs,
        vault_dir: &Path,
        rels: &'r [String],
    ) -> Vec<(&'r String, Admission)> {
        self.admissions_sharing(vfs, vault_dir, rels, &mut Listings::default())
    }

    /// [`WalkOptions::admissions`], taking each folder's listing from
    /// `listings` where it is there and adding those it reads. For two walks
    /// asked about the same changed paths, so a folder both need is listed
    /// once. The rules stay each walk's own.
    ///
    /// The answers are as old as the listings: see [`Listings`] for when to
    /// start with new ones.
    pub fn admissions_sharing<'r>(
        &self,
        vfs: &dyn Vfs,
        vault_dir: &Path,
        rels: &'r [String],
        listings: &mut Listings,
    ) -> Vec<(&'r String, Admission)> {
        let hide = self.hide_rules(vfs, vault_dir);
        listings.start_batch();
        rels.iter()
            .map(|rel| {
                let admission = self.admission_with(vfs, vault_dir, rel, hide.as_deref(), listings);
                (rel, admission)
            })
            .collect()
    }

    /// Whether this walk reads its rules from the file at vault-relative
    /// `rel`, or from a file inside the folder `rel`: the vault's excluded
    /// files ([`hide::OBSIDIAN_APP_JSON`]) under [`Hide::Vault`], unless the
    /// walk sees `Everything`. So `.obsidian/app.json` and `.obsidian`
    /// (a watcher that reports the folder, as on its removal or rename)
    /// both answer yes. A change to that file can change what the walk
    /// lists anywhere, which [`WalkOptions::admission`] cannot say path by
    /// path, so a cache walks again.
    pub fn reads_rules_from(&self, rel: &str) -> bool {
        matches!(self.hide, Hide::Vault)
            && self.visibility != Visibility::Everything
            && hide::OBSIDIAN_APP_JSON
                .strip_prefix(rel)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    }

    fn admission_with(
        &self,
        vfs: &dyn Vfs,
        vault_dir: &Path,
        rel: &str,
        hide: Option<&HideRules>,
        listings: &mut Listings,
    ) -> Admission {
        if rel
            .split('/')
            .any(|s| s.is_empty() || s == "." || s == "..")
            || climbs_out(vault_dir, &join_rel(vault_dir, rel))
            || !self.visibility.admits_path(rel)
            || hide.is_some_and(|h| h.hides_path(rel, false))
            || !self.collects(rel, rel.rsplit('/').next().unwrap_or(rel))
        {
            return Admission::Outside;
        }
        let starts: Vec<usize> = if self.roots.is_empty() {
            self.start_in("", rel).into_iter().collect()
        } else {
            self.roots
                .iter()
                .filter_map(|root| root_inside(vault_dir, root))
                .filter_map(|root| self.start_in(&root, rel))
                .collect()
        };
        if starts.is_empty() {
            return Admission::Outside;
        }
        // The walk finds a file by listing each folder from its start down,
        // so a file is listed only when every one of them lists the next: a
        // folder it cannot list, a symlinked folder (listed as a file) or a
        // different spelling stops it. A different spelling the file system
        // answers for is Respelled, not Unlisted.
        let mut found = Admission::Unlisted;
        for &start in &starts {
            match listings.reach(vfs, vault_dir, rel, start) {
                Reach::Listed => {
                    found = Admission::Listed;
                    break;
                }
                Reach::Respelled => found = Admission::Respelled,
                Reach::Unlisted => {}
            }
        }
        if found == Admission::Unlisted {
            return found;
        }
        // A batch's listing can be older than this stat, so the stat also
        // decides that the path is still a file the walk would list.
        match vfs.metadata(&join_rel(vault_dir, rel)) {
            Ok(m) if m.is_dir => Admission::Unlisted,
            Ok(m) if m.is_symlink && self.symlinks != Symlinks::List => {
                let taken = self.symlinks == Symlinks::Inside
                    && vfs_walk::link_target(vfs, vault_dir, &join_rel(vault_dir, rel))
                        .is_some_and(|target| self.takes_target(&target, hide));
                if taken { found } else { Admission::Unlisted }
            }
            Ok(m) if m.len >= self.min_bytes => found,
            Ok(_) => Admission::Unlisted,
            // A walk that skips or reports errors lists a file it cannot
            // stat, with size 0.
            Err(e)
                if !e.is_not_found() && self.errors != Errors::Propagate && self.min_bytes == 0 =>
            {
                found
            }
            Err(_) => Admission::Unlisted,
        }
    }

    /// Whether a symlink may stand in for `target` under [`Symlinks::Inside`].
    /// See [`WalkOptions::symlinks`].
    fn takes_target(&self, target: &vfs_walk::Target, hide: Option<&HideRules>) -> bool {
        // A leading `_` marks configuration, which a note may link to.
        let visibility = match self.visibility {
            Visibility::ContentNotes => Visibility::IncludingUnderscore,
            other => other,
        };
        let rel = target.rel.as_str();
        target.size >= self.min_bytes
            && visibility.admits_path(rel)
            && hide.is_none_or(|h| !h.hides_path(rel, false))
            && !self.excludes(rel)
            && (self.start_in("", rel).is_some()
                || self
                    .roots
                    .iter()
                    .any(|root| self.start_in(&relative_root(root), rel).is_some()))
    }

    /// Where in `rel` the part below `root` starts, when `rel` is under `root`
    /// and the skip and prune lists let a walk from there reach it. As in
    /// `vfs_walk`, the lists apply below the start, so a root inside a pruned
    /// folder is still walked.
    fn start_in(&self, root: &str, rel: &str) -> Option<usize> {
        let tail = if root.is_empty() {
            Some(rel)
        } else {
            rel.strip_prefix(root).and_then(|r| r.strip_prefix('/'))
        }?;
        let dirs = tail.rsplit_once('/').map_or("", |(dirs, _)| dirs);
        if tail
            .split('/')
            .any(|s| self.skip_names.iter().any(|n| n == s))
            || dirs
                .split('/')
                .any(|d| self.prune_dirs.iter().any(|n| n == d))
        {
            return None;
        }
        Some(rel.len() - tail.len())
    }

    /// Whether the exclude list names `rel`.
    fn excludes(&self, rel: &str) -> bool {
        self.exclude
            .iter()
            .any(|x| !x.is_empty() && rel.contains(x.as_str()))
    }

    /// Whether this walk collects a file it can see: the exclude list, then
    /// notes versus attachments and the attachment extensions.
    fn collects(&self, rel: &str, name: &str) -> bool {
        if self.excludes(rel) {
            return false;
        }
        let is_note = is_note(name);
        if is_note {
            return self.notes;
        }
        if !self.attachments {
            return false;
        }
        if self.attachment_extensions.is_empty() {
            return true;
        }
        let ext = Path::new(name)
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        self.attachment_extensions.contains(&ext)
    }
}

/// A configured root as a vault-relative path: `/`-separated, with `.` and
/// empty segments dropped, so `.` and `./x` key like the whole-vault walk.
fn relative_root(root: &str) -> String {
    root.split(['/', '\\'])
        .filter(|seg| !seg.is_empty() && *seg != ".")
        .collect::<Vec<_>>()
        .join("/")
}

/// [`relative_root`], or `None` for a root that climbs out of the vault: a
/// walk finds nothing there.
fn root_inside(vault_dir: &Path, root: &str) -> Option<String> {
    let rel = relative_root(root);
    let climbs =
        climbs_out(vault_dir, &join_rel(vault_dir, &rel)) || rel.split('/').any(|seg| seg == "..");
    (!climbs).then_some(rel)
}

/// Whether `joined`, [`join_rel`]'s answer, left the vault: on Windows a
/// segment that names a drive (`C:`) or starts with `\` replaces the vault
/// folder.
fn climbs_out(vault_dir: &Path, joined: &Path) -> bool {
    !joined.starts_with(vault_dir)
}

/// Folder listings that several walks' admissions share
/// ([`WalkOptions::admissions_sharing`]). Starts empty and fills as folders
/// are listed.
///
/// A listing is kept as it was read, so use one value for one set of changed
/// paths, with one [`Vfs`], and then drop it. Start a new one also when
/// something that read the disk later was stored in between: an answer from an
/// older listing must not replace it.
#[derive(Debug, Default)]
pub struct Listings {
    /// Each folder's entry names and whether each is a folder, `None` when
    /// it cannot be listed.
    folders: HashMap<PathBuf, Option<HashMap<String, bool>>>,
    /// Folders listed a second time this batch.
    relisted: HashSet<PathBuf>,
    /// For a name a folder does not list: whether the file system answers
    /// for it, and with a folder or not.
    answers: HashMap<PathBuf, Option<bool>>,
}

/// How a walk reaches a path.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Reach {
    Listed,
    Respelled,
    Unlisted,
}

/// What one folder's listing says of one name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Found {
    Entry {
        is_dir: bool,
    },
    /// Not in the listing.
    Missing,
    /// The folder cannot be listed.
    Unlistable,
}

impl Listings {
    /// Forgets what is kept for one batch only, so a file created since the
    /// last batch is still told from a respelling.
    fn start_batch(&mut self) {
        self.relisted.clear();
        self.answers.clear();
    }

    /// How the walk reaches `rel`: by listing each folder from `rel[..start]`
    /// down, finding a folder for each segment but the last and a file for the
    /// last. `Respelled` when some folder lacks a name, even listed afresh, but
    /// the file system answers for it.
    fn reach(&mut self, vfs: &dyn Vfs, vault_dir: &Path, rel: &str, start: usize) -> Reach {
        let mut folder = join_rel(vault_dir, &rel[..start]);
        let mut names = rel[start..].split('/').peekable();
        let mut respelled = false;
        while let Some(name) = names.next() {
            let more = names.peek().is_some();
            if !self.folders.contains_key(&folder) {
                self.list(vfs, &folder);
            }
            let mut found = self.found(&folder, name);
            if found == Found::Missing
                && let Some(is_dir) = self.answers(vfs, folder.join(name))
            {
                // A fresh listing separates a file created late from a respelling.
                if self.relisted.insert(folder.clone()) {
                    self.list(vfs, &folder);
                    found = self.found(&folder, name);
                }
                if found == Found::Missing {
                    respelled = true;
                    found = Found::Entry { is_dir };
                }
            }
            match found {
                Found::Entry { is_dir } if is_dir == more => {}
                _ => return Reach::Unlisted,
            }
            // Below a respelled name, the file system resolves the asked
            // spelling to the disk's.
            folder.push(name);
        }
        if respelled {
            Reach::Respelled
        } else {
            Reach::Listed
        }
    }

    /// Lists `folder` into the cache, `None` when it cannot be listed.
    fn list(&mut self, vfs: &dyn Vfs, folder: &Path) {
        let entries = vfs
            .read_dir(folder)
            .ok()
            .map(|entries| entries.into_iter().map(|e| (e.name, e.is_dir)).collect());
        self.folders.insert(folder.to_path_buf(), entries);
    }

    /// Whether a stat of `path`, a name its folder does not list, succeeds,
    /// and whether it is a folder if so.
    fn answers(&mut self, vfs: &dyn Vfs, path: PathBuf) -> Option<bool> {
        *self
            .answers
            .entry(path)
            .or_insert_with_key(|path| vfs.metadata(path).ok().map(|m| m.is_dir))
    }

    /// What the cached listing of `folder` says of `name`.
    fn found(&self, folder: &Path, name: &str) -> Found {
        match &self.folders[folder] {
            None => Found::Unlistable,
            Some(listed) => listed
                .get(name)
                .map_or(Found::Missing, |&is_dir| Found::Entry { is_dir }),
        }
    }
}

/// `vault_dir` joined with each segment of a `/`-separated relative path.
fn join_rel(vault_dir: &Path, rel: &str) -> PathBuf {
    let mut path = vault_dir.to_path_buf();
    for seg in rel.split('/').filter(|s| !s.is_empty()) {
        path.push(seg);
    }
    path
}

#[cfg(test)]
mod tests {
    use super::*;
    use vfs_seam::MemVfs;

    const V: &str = "/v";

    fn fixture() -> MemVfs {
        let d = MemVfs::new();
        for (rel, body) in [
            ("Notes/alpha.md", "a"),
            ("Notes/beta.md", "b"),
            ("Notes/img.png", "0123456789"),
            ("_system/config.md", "c"),
            ("_attachments/photo.jpeg", "0123456789012345"),
            (".trash/gone.md", "g"),
            ("Zed/deep/note.md", "z"),
        ] {
            d.insert(Path::new(V).join(rel), body).unwrap();
        }
        d
    }

    fn mk(d: &MemVfs, rel: &str, body: &str) {
        d.insert(Path::new(V).join(rel), body).unwrap();
    }

    fn w(d: &MemVfs, opts: &WalkOptions) -> Vec<Entry> {
        walk(d, Path::new(V), opts).unwrap()
    }

    fn notes(d: &MemVfs) -> Vec<String> {
        walk_notes(d, Path::new(V))
    }

    #[test]
    fn content_notes_skips_dot_and_underscore() {
        let d = fixture();
        let got = notes(&d);
        assert_eq!(
            got,
            vec!["Notes/alpha.md", "Notes/beta.md", "Zed/deep/note.md"]
        );
    }

    #[test]
    fn graph_and_media_see_underscore_dirs_and_attachments() {
        let d = fixture();
        let got: Vec<_> = w(&d, &WalkOptions::notes_and_attachments())
            .into_iter()
            .map(|e| e.rel)
            .collect();
        assert!(got.contains(&"_attachments/photo.jpeg".to_string()));
        assert!(got.contains(&"_system/config.md".to_string()));
        assert!(got.contains(&"Notes/img.png".to_string()));
        assert!(
            !got.iter().any(|p| p.starts_with(".trash")),
            "dot dirs stay hidden"
        );
    }

    #[test]
    fn the_two_policies_genuinely_differ() {
        // The reason a single hardcoded rule cannot serve every caller.
        let d = fixture();
        let notes = w(&d, &WalkOptions::content_notes());
        let graph = w(&d, &WalkOptions::notes_and_attachments());
        assert!(graph.len() > notes.len());
    }

    #[test]
    fn attachment_extension_allowlist_applies() {
        let d = fixture();
        let opts = WalkOptions {
            attachment_extensions: vec!["jpeg".into()],
            ..WalkOptions::notes_and_attachments()
        };
        let got: Vec<_> = w(&d, &opts).into_iter().map(|e| e.rel).collect();
        assert!(got.contains(&"_attachments/photo.jpeg".to_string()));
        assert!(!got.contains(&"Notes/img.png".to_string()));
    }

    #[test]
    fn exclude_is_substring_matching_not_globbing() {
        let d = fixture();
        let opts = WalkOptions {
            exclude: vec!["Notes/".into()],
            ..WalkOptions::content_notes()
        };
        let got: Vec<_> = w(&d, &opts).into_iter().map(|e| e.rel).collect();
        assert_eq!(got, vec!["Zed/deep/note.md"]);

        // A bare substring matches mid-path, which a glob would not.
        let opts = WalkOptions {
            exclude: vec!["alph".into()],
            ..WalkOptions::content_notes()
        };
        let got: Vec<_> = w(&d, &opts).into_iter().map(|e| e.rel).collect();
        assert_eq!(got, vec!["Notes/beta.md", "Zed/deep/note.md"]);
    }

    #[test]
    fn min_bytes_drops_small_files() {
        let d = fixture();
        let opts = WalkOptions {
            min_bytes: 12,
            ..WalkOptions::notes_and_attachments()
        };
        let got: Vec<_> = w(&d, &opts).into_iter().map(|e| e.rel).collect();
        assert_eq!(got, vec!["_attachments/photo.jpeg"]);
    }

    #[test]
    fn everything_policy_still_hides_git() {
        let d = fixture();
        mk(&d, ".git/HEAD", "ref");
        let opts = WalkOptions {
            visibility: Visibility::Everything,
            attachments: true,
            ..Default::default()
        };
        let got: Vec<_> = w(&d, &opts).into_iter().map(|e| e.rel).collect();
        assert!(!got.iter().any(|p| p.starts_with(".git")));
        assert!(got.contains(&".trash/gone.md".to_string()));
    }

    #[test]
    fn the_order_is_deterministic() {
        let d = fixture();
        assert_eq!(notes(&d), notes(&d));
    }

    #[test]
    fn the_order_is_tree_order_not_a_collation() {
        // Tree order is not a collation: names sort as `String`s, by
        // BYTES, so `Zed` precedes `apple` and `z` precedes `é`. This walk promises
        // only that the sequence never varies; collations must be declared.
        let d = MemVfs::new();
        for rel in ["apple/note.md", "Zed/note.md", "é.md", "z.md"] {
            mk(&d, rel, "x");
        }
        assert_eq!(
            notes(&d),
            vec!["Zed/note.md", "apple/note.md", "z.md", "é.md"]
        );
    }

    fn rels(entries: Vec<Entry>) -> Vec<String> {
        entries.into_iter().map(|e| e.rel).collect()
    }

    fn attachments_in(roots: &[&str]) -> WalkOptions {
        WalkOptions {
            roots: roots.iter().map(|s| s.to_string()).collect(),
            ..WalkOptions::notes_and_attachments()
        }
    }

    #[test]
    fn roots_scope_the_walk_to_a_subtree() {
        let d = fixture();
        let got = rels(w(&d, &attachments_in(&["_attachments"])));
        assert_eq!(got, vec!["_attachments/photo.jpeg"]);
    }

    #[test]
    fn a_dot_root_is_the_whole_vault_and_keys_match_the_rootless_walk() {
        // The property the ocr/media whole-vault default depends on: `.` must
        // produce the same keys as no roots at all, with no `./` prefix.
        let d = fixture();
        let dot = rels(w(&d, &attachments_in(&["."])));
        let none = rels(w(&d, &WalkOptions::notes_and_attachments()));
        assert_eq!(dot, none);
        assert!(!dot.iter().any(|r| r.starts_with("./")), "{dot:?}");
    }

    #[test]
    fn overlapping_roots_yield_each_file_once() {
        // First root wins, so a config note nesting one root inside another
        // cannot double-count.
        let d = fixture();
        mk(&d, "_attachments/2024/scan.png", "0123456789");

        let got = rels(w(
            &d,
            &attachments_in(&["_attachments", "_attachments/2024"]),
        ));
        assert_eq!(
            got,
            vec!["_attachments/2024/scan.png", "_attachments/photo.jpeg"]
        );
    }

    #[test]
    fn a_missing_root_is_reported_rather_than_silently_empty() {
        let d = fixture();
        let out =
            walk_reporting(&d, Path::new(V), &attachments_in(&["_attachments", "nope"])).unwrap();
        assert_eq!(out.missing_roots, vec!["nope".to_string()]);
        assert_eq!(rels(out.entries), vec!["_attachments/photo.jpeg"]);
    }

    #[test]
    fn a_root_cannot_smuggle_in_files_the_policy_hides_elsewhere() {
        // A root pointing inside a hidden directory would otherwise bypass the
        // visibility rule: the walk starts BELOW the offending segment, so it
        // never sees it. The whole-path re-check is what closes that.
        let d = fixture();
        let got = rels(w(&d, &attachments_in(&[".trash"])));
        assert!(got.is_empty(), "{got:?}");
    }

    #[test]
    fn admits_path_answers_for_a_path_the_walk_never_produced() {
        // The property that makes it usable as a guard: for anything the walk
        // DID produce, the two agree by construction — so a per-path read op
        // and a listing cannot disagree about what the vault surfaces.
        let d = fixture();
        for policy in [
            Visibility::ContentNotes,
            Visibility::IncludingUnderscore,
            Visibility::Everything,
        ] {
            let opts = WalkOptions {
                visibility: policy,
                attachments: true,
                ..Default::default()
            };
            for entry in w(&d, &opts) {
                assert!(policy.admits_path(&entry.rel), "{policy:?} {}", entry.rel);
            }
        }
    }

    #[test]
    fn admits_path_hides_a_dot_dir_at_any_depth() {
        let p = Visibility::IncludingUnderscore;
        assert!(p.admits_path("assets/diagram.svg"));
        assert!(p.admits_path("_system/logo.png"), "underscore is visible");
        assert!(p.admits_path("_attachments/photo.jpeg"));
        // A dot component anywhere hides the path — the guard's whole job.
        assert!(!p.admits_path(".obsidian/workspace.json"));
        assert!(!p.admits_path(".trash/Deleted Note.md"));
        assert!(!p.admits_path(".git/config"));
        assert!(!p.admits_path("Notes/.hidden/x.png"));
        assert!(!p.admits_path("Notes/.env"));
        // A leading dot is not the same as a dot in the name.
        assert!(p.admits_path("Notes/v1.2 comparison.md"));
        // Nor does a character that draws nothing hide the dot.
        assert!(!p.admits_path("\u{200c}.obsidian/workspace.json"));
        assert!(!Visibility::ContentNotes.admits_path("\u{feff}_system/x.md"));
        assert!(p.admits_path("\u{feff}Notes/a.md"));
        assert!(!p.admits_path("Notes/\u{200b}.md"));
        assert!(p.admits_path("My ..dotfiles note.md"));
    }

    #[test]
    fn admits_path_tracks_each_policys_own_rule() {
        assert!(!Visibility::ContentNotes.admits_path("_system/config.md"));
        assert!(Visibility::IncludingUnderscore.admits_path("_system/config.md"));
        // `Everything` hides only `.git`, exactly as the walk does.
        assert!(Visibility::Everything.admits_path(".trash/gone.md"));
        assert!(!Visibility::Everything.admits_path(".git/HEAD"));
    }

    fn hiding(entries: &[&str], base: WalkOptions) -> WalkOptions {
        WalkOptions {
            hide: Hide::Rules(Arc::new(HideRules::parse(entries).0)),
            ..base
        }
    }

    #[test]
    fn hide_rules_drop_files_from_content_walks() {
        let d = fixture();
        let got = rels(w(&d, &hiding(&["Notes/"], WalkOptions::content_notes())));
        assert_eq!(got, vec!["Zed/deep/note.md"]);
        let got = rels(w(
            &d,
            &hiding(&["/beta/"], WalkOptions::notes_and_attachments()),
        ));
        assert!(!got.contains(&"Notes/beta.md".to_string()));
        assert!(got.contains(&"Notes/alpha.md".to_string()));
    }

    #[test]
    fn walk_options_stay_send_sync_and_unwind_safe() {
        fn ok<T: Send + Sync + std::panic::UnwindSafe + std::panic::RefUnwindSafe>() {}
        ok::<Hide>();
        ok::<HideSource>();
        ok::<WalkOptions>();
    }

    #[test]
    fn a_hide_source_is_asked_again_at_each_walk_and_admission() {
        use std::sync::Mutex;
        let d = fixture();
        let list = Arc::new(Mutex::new(Arc::new(HideRules::default())));
        let source = {
            let list = Arc::clone(&list);
            HideSource::new(move || Arc::clone(&list.lock().unwrap()))
        };
        let opts = WalkOptions {
            hide: Hide::Source(source),
            ..WalkOptions::content_notes()
        };
        let v = Path::new("/v");
        assert!(rels(w(&d, &opts)).contains(&"Notes/alpha.md".to_string()));
        assert!(opts.admits(&d, v, "Notes/alpha.md"));

        *list.lock().unwrap() = Arc::new(HideRules::parse(&["Notes/"]).0);
        assert_eq!(rels(w(&d, &opts)), vec!["Zed/deep/note.md"]);
        assert!(!opts.admits(&d, v, "Notes/alpha.md"));
        assert!(!format!("{opts:?}").is_empty());
    }

    #[test]
    fn hide_rules_do_not_apply_to_everything_walks() {
        let d = fixture();
        let opts = hiding(
            &["Notes/"],
            WalkOptions {
                visibility: Visibility::Everything,
                attachments: true,
                ..Default::default()
            },
        );
        let got = rels(w(&d, &opts));
        assert!(got.contains(&"Notes/alpha.md".to_string()));
    }

    #[test]
    fn a_root_inside_a_hidden_folder_yields_nothing() {
        let d = fixture();
        let opts = hiding(
            &["zed/"],
            WalkOptions {
                roots: vec!["Zed/deep".into()],
                ..WalkOptions::content_notes()
            },
        );
        assert!(rels(w(&d, &opts)).is_empty());
    }

    #[test]
    fn admits_path_hiding_respects_the_rules() {
        let (hide, _) = HideRules::parse(&["Archive/"]);
        assert!(!Visibility::ContentNotes.admits_path_hiding("Archive/a.md", &hide));
        assert!(!Visibility::IncludingUnderscore.admits_path_hiding("Archive/x/b.png", &hide));
        assert!(Visibility::ContentNotes.admits_path_hiding("Notes/a.md", &hide));
        assert!(!Visibility::ContentNotes.admits_path_hiding("_system/a.md", &hide));
        assert!(Visibility::Everything.admits_path_hiding("Archive/a.md", &hide));
    }

    #[cfg(feature = "native")]
    #[test]
    fn a_relative_vault_root_walks_like_an_absolute_one() {
        // `cargo test` runs with the crate directory as the current directory.
        let got: Vec<String> = crate::native::walk(Path::new("."), &WalkOptions::content_notes())
            .unwrap()
            .into_iter()
            .map(|e| e.rel)
            .collect();
        assert!(got.contains(&"README.md".to_string()), "{got:?}");
    }

    #[test]
    fn the_vaults_own_excluded_files_apply_by_default() {
        let d = fixture();
        mk(
            &d,
            ".obsidian/app.json",
            r#"{"userIgnoreFilters":["Notes/"]}"#,
        );
        assert_eq!(notes(&d), vec!["Zed/deep/note.md"]);
        let off = WalkOptions {
            hide: Hide::Off,
            ..WalkOptions::content_notes()
        };
        assert_eq!(rels(w(&d, &off)).len(), 3);
        // Caller rules replace the vault's list.
        let mine = hiding(&["Zed/"], WalkOptions::content_notes());
        assert_eq!(rels(w(&d, &mine)), vec!["Notes/alpha.md", "Notes/beta.md"]);
    }

    #[test]
    fn a_broken_app_json_hides_nothing_and_does_not_stop_the_walk() {
        let d = fixture();
        mk(&d, ".obsidian/app.json", "{not json");
        assert_eq!(notes(&d).len(), 3);
    }

    #[test]
    fn skip_names_and_prune_dirs_drop_entries_by_name() {
        let d = fixture();
        mk(&d, "Notes/.DS_Store", "x");
        mk(&d, "node_modules/pkg/readme.md", "x");
        mk(&d, ".git/HEAD", "ref");
        let opts = WalkOptions {
            visibility: Visibility::Everything,
            attachments: true,
            skip_names: vec![".DS_Store".into()],
            prune_dirs: vec!["node_modules".into(), ".trash".into()],
            ..Default::default()
        };
        let got = rels(w(&d, &opts));
        assert!(!got.iter().any(|p| p.ends_with(".DS_Store")), "{got:?}");
        assert!(
            !got.iter().any(|p| p.starts_with("node_modules")),
            "{got:?}"
        );
        assert!(!got.iter().any(|p| p.starts_with(".trash")), "{got:?}");
        assert!(got.contains(&"Notes/alpha.md".to_string()));
        // A pruned name is a folder rule: a file of that name stays.
        mk(&d, "Notes/node_modules", "x");
        assert!(rels(w(&d, &opts)).contains(&"Notes/node_modules".to_string()));
    }

    #[test]
    fn entries_carry_the_vfs_size_and_time() {
        let d = fixture();
        d.set_modified_ns(&Path::new(V).join("Notes/alpha.md"), Some(1_234_500_000))
            .unwrap();
        let alpha = w(&d, &WalkOptions::content_notes())
            .into_iter()
            .find(|e| e.rel == "Notes/alpha.md")
            .unwrap();
        assert_eq!(alpha.size, 1);
        assert_eq!(alpha.mtime_ns, Some(1_234_500_000));
        assert_eq!(alpha.mtime_ms(), Some(1234));
        assert_eq!(alpha.mtime_ms_f64(), Some(1_234.5));
        assert_eq!(alpha.abs, Path::new(V).join("Notes").join("alpha.md"));
        assert!(!alpha.is_symlink);
    }

    #[test]
    fn a_missing_vault_is_empty_unless_errors_propagate() {
        let d = MemVfs::new();
        assert!(w(&d, &WalkOptions::content_notes()).is_empty());
        let strict = WalkOptions {
            errors: Errors::Propagate,
            ..WalkOptions::content_notes()
        };
        assert!(matches!(
            walk(&d, Path::new(V), &strict),
            Err(WalkError::Io(e)) if e.is_not_found()
        ));
    }

    #[test]
    fn admits_agrees_with_the_walk_for_every_file() {
        let d = fixture();
        mk(&d, "node_modules/pkg/readme.md", "x");
        mk(&d, "Notes/.DS_Store", "x");
        mk(&d, "Archive/old.md", "x");
        mk(
            &d,
            ".obsidian/app.json",
            r#"{"userIgnoreFilters":["Archive/"]}"#,
        );
        let files = [
            "Notes/alpha.md",
            "Notes/beta.md",
            "Notes/img.png",
            "Notes/.DS_Store",
            "_system/config.md",
            "_attachments/photo.jpeg",
            ".trash/gone.md",
            ".obsidian/app.json",
            "Zed/deep/note.md",
            "node_modules/pkg/readme.md",
            "Archive/old.md",
        ];
        let everything = WalkOptions {
            visibility: Visibility::Everything,
            attachments: true,
            skip_names: vec![".DS_Store".into()],
            prune_dirs: vec!["node_modules".into(), ".obsidian".into()],
            ..Default::default()
        };
        for opts in [
            WalkOptions::content_notes(),
            WalkOptions::notes_and_attachments(),
            WalkOptions {
                hide: Hide::Off,
                ..WalkOptions::notes_and_attachments()
            },
            attachments_in(&["_attachments", "Zed"]),
            hiding(&["Zed/"], WalkOptions::content_notes()),
            WalkOptions {
                exclude: vec!["beta".into()],
                attachment_extensions: vec!["png".into()],
                ..WalkOptions::notes_and_attachments()
            },
            everything,
        ] {
            let walked = rels(w(&d, &opts));
            for rel in files {
                assert_eq!(
                    opts.admits(&d, Path::new(V), rel),
                    walked.iter().any(|w| w == rel),
                    "{rel} under {opts:?}"
                );
            }
            let all: Vec<String> = files.iter().map(|f| f.to_string()).collect();
            let listed = opts
                .admissions(&d, Path::new(V), &all)
                .into_iter()
                .filter(|(_, a)| *a == Admission::Listed)
                .count();
            assert_eq!(listed, walked.len(), "{opts:?}");
        }
        let notes = WalkOptions::content_notes();
        for bad in [
            "",
            "Notes//alpha.md",
            "./Notes/alpha.md",
            "../v/Notes/alpha.md",
        ] {
            assert!(!notes.admits(&d, Path::new(V), bad), "{bad}");
        }
    }

    /// A [`Vfs`] over a [`MemVfs`] that is denied or misled on one call on
    /// one path.
    struct Denied<'a> {
        inner: &'a MemVfs,
        path: PathBuf,
        call: Call,
    }

    #[derive(PartialEq)]
    enum Call {
        /// The file at `path` cannot be statted, as a folder readable but
        /// not searchable leaves it.
        Stat,
        /// The folder at `path` cannot be listed, as one searchable but not
        /// readable leaves it.
        List,
        /// Nothing at or under `path` can be reached, as a folder above it
        /// that is not searchable leaves it.
        Reach,
        /// The file at `path` stats as a folder, as one replaced by a folder
        /// after its folder was listed does.
        Folder,
        /// A stat of `path`, or of a path under it, answers for this other
        /// path, as a case-insensitive or normalization-insensitive file
        /// system answers for another spelling of a file or folder.
        Alias(PathBuf),
    }

    fn denied(path: &Path) -> vfs_seam::VfsError {
        let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        vfs_seam::VfsError::io(path, denied)
    }

    impl Vfs for Denied<'_> {
        fn metadata(&self, path: &Path) -> Result<vfs_seam::Metadata, vfs_seam::VfsError> {
            if let Call::Alias(real) = &self.call
                && let Ok(rest) = path.strip_prefix(&self.path)
            {
                let real = if rest.as_os_str().is_empty() {
                    real.clone()
                } else {
                    real.join(rest)
                };
                return self.inner.metadata(&real);
            }
            if self.call == Call::Reach && path.starts_with(&self.path) {
                return Err(denied(path));
            }
            if path == self.path {
                match &self.call {
                    Call::Stat => return Err(denied(path)),
                    Call::Folder => return Ok(vfs_seam::Metadata::dir_ns(None)),
                    Call::Alias(_) | Call::List | Call::Reach => {}
                }
            }
            self.inner.metadata(path)
        }
        fn read_file(&self, path: &Path) -> Result<Vec<u8>, vfs_seam::VfsError> {
            self.inner.read_file(path)
        }
        fn read_dir(&self, path: &Path) -> Result<Vec<vfs_seam::DirEntry>, vfs_seam::VfsError> {
            if (self.call == Call::List && path == self.path)
                || (self.call == Call::Reach && path.starts_with(&self.path))
            {
                return Err(denied(path));
            }
            if let Call::Alias(real) = &self.call
                && let Ok(rest) = path.strip_prefix(&self.path)
            {
                return self.inner.read_dir(&real.join(rest));
            }
            self.inner.read_dir(path)
        }
        fn write_file(&self, path: &Path, bytes: &[u8]) -> Result<(), vfs_seam::VfsError> {
            self.inner.write_file(path, bytes)
        }
        fn write_if(
            &self,
            path: &Path,
            bytes: &[u8],
            expect: vfs_seam::Expect<'_>,
        ) -> Result<vfs_seam::WriteOutcome, vfs_seam::VfsError> {
            self.inner.write_if(path, bytes, expect)
        }
        fn write_if_guarantee(&self) -> vfs_seam::WriteIfGuarantee {
            self.inner.write_if_guarantee()
        }
        fn create_dir_all(&self, path: &Path) -> Result<(), vfs_seam::VfsError> {
            self.inner.create_dir_all(path)
        }
        fn exists(&self, path: &Path) -> bool {
            !(self.call == Call::Reach && path.starts_with(&self.path)) && self.inner.exists(path)
        }
        fn is_executable(&self, path: &Path) -> bool {
            self.inner.is_executable(path)
        }
        fn set_executable(&self, path: &Path, yes: bool) -> Result<(), vfs_seam::VfsError> {
            self.inner.set_executable(path, yes)
        }
        fn rename(&self, from: &Path, to: &Path) -> Result<(), vfs_seam::VfsError> {
            self.inner.rename(from, to)
        }
        fn remove(&self, path: &Path) -> Result<(), vfs_seam::VfsError> {
            self.inner.remove(path)
        }
    }

    #[test]
    fn admits_a_file_it_cannot_stat_as_the_walk_lists_it() {
        let d = fixture();
        let vfs = Denied {
            inner: &d,
            path: Path::new(V).join("Notes/alpha.md"),
            call: Call::Stat,
        };
        let at = |opts: &WalkOptions, rel| opts.admission(&vfs, Path::new(V), rel);
        let lists = |opts: &WalkOptions| walk(&vfs, Path::new(V), opts).map(rels);

        // A walk that skips errors lists it with size 0 and no time.
        let notes = WalkOptions::content_notes();
        let alpha = walk(&vfs, Path::new(V), &notes)
            .unwrap()
            .into_iter()
            .find(|e| e.rel == "Notes/alpha.md")
            .expect("listed");
        assert_eq!((alpha.size, alpha.mtime_ns), (0, None));
        assert_eq!(at(&notes, "Notes/alpha.md"), Admission::Listed);
        let rooted = WalkOptions {
            roots: vec!["Notes".into()],
            ..WalkOptions::content_notes()
        };
        assert!(
            lists(&rooted)
                .unwrap()
                .contains(&"Notes/alpha.md".to_string())
        );
        assert_eq!(at(&rooted, "Notes/alpha.md"), Admission::Listed);

        // Size 0 is under any `min_bytes`.
        let sized = WalkOptions {
            min_bytes: 1,
            ..WalkOptions::content_notes()
        };
        assert!(
            !lists(&sized)
                .unwrap()
                .contains(&"Notes/alpha.md".to_string())
        );
        assert_eq!(at(&sized, "Notes/alpha.md"), Admission::Unlisted);

        // A walk that propagates errors fails on it.
        let strict = WalkOptions {
            errors: Errors::Propagate,
            ..WalkOptions::content_notes()
        };
        assert!(lists(&strict).is_err());
        assert_eq!(at(&strict, "Notes/alpha.md"), Admission::Unlisted);

        // A gone file is still gone.
        assert_eq!(at(&notes, "Notes/deleted.md"), Admission::Unlisted);
    }

    #[test]
    fn admits_nothing_under_a_folder_it_cannot_list() {
        let d = fixture();
        mk(&d, "Zed/deep/note.md", "x");
        let vfs = Denied {
            inner: &d,
            path: Path::new(V).join("Zed"),
            call: Call::List,
        };
        let rooted = WalkOptions {
            roots: vec!["Zed/deep".into()],
            ..WalkOptions::content_notes()
        };
        for opts in [WalkOptions::content_notes(), rooted.clone()] {
            let walked = rels(walk(&vfs, Path::new(V), &opts).unwrap());
            let rels: Vec<String> = vec!["Zed/deep/note.md".into(), "Notes/alpha.md".into()];
            let admitted: Vec<bool> = opts
                .admissions(&vfs, Path::new(V), &rels)
                .into_iter()
                .map(|(_, a)| a == Admission::Listed)
                .collect();
            let expected: Vec<bool> = rels.iter().map(|r| walked.contains(r)).collect();
            assert_eq!(admitted, expected, "{opts:?}");
            assert_eq!(
                opts.admits(&vfs, Path::new(V), "Zed/deep/note.md"),
                walked.contains(&"Zed/deep/note.md".to_string())
            );
        }
        // The rooted walk starts below the folder it cannot list.
        assert!(rooted.admits(&vfs, Path::new(V), "Zed/deep/note.md"));
        assert_eq!(
            WalkOptions::content_notes().admission(&vfs, Path::new(V), "Zed/deep/note.md"),
            Admission::Unlisted
        );
    }

    #[test]
    fn a_reporting_walk_keeps_going_and_says_what_it_could_not_read() {
        let d = fixture();
        mk(&d, "Zed/deep/more.md", "x");
        let list = Denied {
            inner: &d,
            path: Path::new(V).join("Zed/deep"),
            call: Call::List,
        };
        let report = WalkOptions {
            errors: Errors::Report,
            ..WalkOptions::content_notes()
        };
        let out = walk_reporting(&list, Path::new(V), &report).unwrap();
        assert_eq!(rels(out.entries), ["Notes/alpha.md", "Notes/beta.md"]);
        let paths: Vec<&Path> = out.errors.iter().map(|e| e.path()).collect();
        assert_eq!(paths, [Path::new(V).join("Zed/deep")]);
        // A walk that skips errors lists the same and reports nothing.
        let skip = walk_reporting(&list, Path::new(V), &WalkOptions::content_notes()).unwrap();
        assert_eq!(rels(skip.entries), ["Notes/alpha.md", "Notes/beta.md"]);
        assert!(skip.errors.is_empty());

        // Overlapping roots meet the folder twice; it is reported once.
        let rooted = WalkOptions {
            roots: vec!["Zed".into(), "Zed/deep".into()],
            ..report.clone()
        };
        let out = walk_reporting(&list, Path::new(V), &rooted).unwrap();
        assert_eq!(out.errors.len(), 1);

        // A file it cannot stat is listed with size 0, and reported.
        let stat = Denied {
            inner: &d,
            path: Path::new(V).join("Notes/alpha.md"),
            call: Call::Stat,
        };
        let out = walk_reporting(&stat, Path::new(V), &report).unwrap();
        assert!(
            out.entries
                .iter()
                .any(|e| e.rel == "Notes/alpha.md" && e.size == 0)
        );
        let paths: Vec<&Path> = out.errors.iter().map(|e| e.path()).collect();
        assert_eq!(paths, [Path::new(V).join("Notes/alpha.md")]);
        assert_eq!(
            report.admission(&stat, Path::new(V), "Notes/alpha.md"),
            Admission::Listed,
            "as the reporting walk lists it"
        );

        // With symlinks refused every file is statted, but an attachment
        // a notes walk does not collect is not its error to report.
        let img = Denied {
            inner: &d,
            path: Path::new(V).join("Notes/img.png"),
            call: Call::Stat,
        };
        let refusing = WalkOptions {
            symlinks: Symlinks::Refuse,
            ..report.clone()
        };
        assert!(
            walk_reporting(&img, Path::new(V), &refusing)
                .unwrap()
                .errors
                .is_empty()
        );
        // Nor is a file `min_bytes` drops at the size 0 a failed stat gives.
        let sized = WalkOptions {
            min_bytes: 1,
            ..report.clone()
        };
        assert!(
            walk_reporting(&stat, Path::new(V), &sized)
                .unwrap()
                .errors
                .is_empty()
        );
    }

    #[test]
    fn a_root_that_cannot_be_reached_is_an_error_not_a_missing_root() {
        let d = fixture();
        let vfs = Denied {
            inner: &d,
            path: Path::new(V).join("Zed/deep"),
            call: Call::Reach,
        };
        let opts = |errors| WalkOptions {
            roots: vec!["Notes".into(), "Zed/deep".into(), "nope".into()],
            errors,
            ..WalkOptions::content_notes()
        };
        let notes = ["Notes/alpha.md", "Notes/beta.md"];

        let out = walk_reporting(&vfs, Path::new(V), &opts(Errors::Report)).unwrap();
        assert_eq!(rels(out.entries), notes);
        assert_eq!(out.missing_roots, ["nope"]);
        let paths: Vec<&Path> = out.errors.iter().map(|e| e.path()).collect();
        assert_eq!(paths, [Path::new(V).join("Zed/deep")]);

        assert!(matches!(
            walk(&vfs, Path::new(V), &opts(Errors::Propagate)),
            Err(WalkError::Io(e)) if e.path() == Path::new(V).join("Zed/deep")
        ));

        // A walk that skips errors has nowhere else to say it.
        let out = walk_reporting(&vfs, Path::new(V), &opts(Errors::Skip)).unwrap();
        assert_eq!(rels(out.entries), notes);
        assert_eq!(out.missing_roots, ["Zed/deep", "nope"]);
        assert!(out.errors.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_root_that_is_not_there_is_missing_under_every_error_policy() {
        let dir = tempfile::tempdir().unwrap();
        let v = dir.path();
        std::fs::write(v.join("a.md"), "x").unwrap();
        std::os::unix::fs::symlink(v.join("gone"), v.join("dangling")).unwrap();
        // Nothing there, a path through a file, a link to nothing, and names
        // no file can have.
        let long = "x".repeat(300);
        let roots: Vec<String> = ["nope", "a.md/x", "dangling", &long, "a\0b"]
            .map(String::from)
            .into();
        for errors in [Errors::Skip, Errors::Report, Errors::Propagate] {
            let opts = WalkOptions {
                roots: roots.clone(),
                errors,
                ..WalkOptions::content_notes()
            };
            let out = walk_reporting(&vfs_seam::NativeVfs, v, &opts).unwrap();
            assert_eq!(out.missing_roots, roots, "{errors:?}");
            assert!(out.errors.is_empty(), "{errors:?}");
        }
    }

    #[test]
    fn admits_no_folder_even_where_its_folder_listed_a_file() {
        // In a batch the folder's listing can be older than the stat.
        let d = fixture();
        let vfs = Denied {
            inner: &d,
            path: Path::new(V).join("Notes/alpha.md"),
            call: Call::Folder,
        };
        let notes = WalkOptions::content_notes();
        assert_eq!(
            notes.admission(&vfs, Path::new(V), "Notes/alpha.md"),
            Admission::Unlisted
        );
        assert_eq!(
            notes.admission(&vfs, Path::new(V), "Notes/beta.md"),
            Admission::Listed
        );
    }

    #[test]
    fn admits_only_the_spelling_its_folder_lists() {
        let d = fixture();
        let notes = WalkOptions::content_notes();
        // MemVfs is case-sensitive, so this stat fails; the folder listing
        // decides either way.
        assert_eq!(
            notes.admission(&d, Path::new(V), "Notes/Alpha.md"),
            Admission::Unlisted
        );
        assert_eq!(
            notes.admission(&d, Path::new(V), "Notes/alpha.md"),
            Admission::Listed
        );
    }

    /// A [`Vfs`] whose listings of one folder omit the named files until the
    /// listing numbered with each, as a file created between two listings is.
    struct Late<'a> {
        inner: &'a MemVfs,
        folder: PathBuf,
        /// A file name and the listing (counted from 1) it first appears in.
        appears: Vec<(&'static str, usize)>,
        listings: std::cell::Cell<usize>,
        /// Every folder listed through this file system.
        listed: std::cell::RefCell<Vec<PathBuf>>,
    }

    impl Vfs for Late<'_> {
        fn metadata(&self, path: &Path) -> Result<vfs_seam::Metadata, vfs_seam::VfsError> {
            self.inner.metadata(path)
        }
        fn read_file(&self, path: &Path) -> Result<Vec<u8>, vfs_seam::VfsError> {
            self.inner.read_file(path)
        }
        fn read_dir(&self, path: &Path) -> Result<Vec<vfs_seam::DirEntry>, vfs_seam::VfsError> {
            self.listed.borrow_mut().push(path.to_path_buf());
            let mut entries = self.inner.read_dir(path)?;
            if path == self.folder {
                let n = self.listings.get() + 1;
                self.listings.set(n);
                entries.retain(|e| {
                    self.appears
                        .iter()
                        .all(|&(name, from)| e.name != name || n >= from)
                });
            }
            Ok(entries)
        }
        fn write_file(&self, path: &Path, bytes: &[u8]) -> Result<(), vfs_seam::VfsError> {
            self.inner.write_file(path, bytes)
        }
        fn write_if(
            &self,
            path: &Path,
            bytes: &[u8],
            expect: vfs_seam::Expect<'_>,
        ) -> Result<vfs_seam::WriteOutcome, vfs_seam::VfsError> {
            self.inner.write_if(path, bytes, expect)
        }
        fn write_if_guarantee(&self) -> vfs_seam::WriteIfGuarantee {
            self.inner.write_if_guarantee()
        }
        fn create_dir_all(&self, path: &Path) -> Result<(), vfs_seam::VfsError> {
            self.inner.create_dir_all(path)
        }
        fn exists(&self, path: &Path) -> bool {
            self.inner.exists(path)
        }
        fn is_executable(&self, path: &Path) -> bool {
            self.inner.is_executable(path)
        }
        fn set_executable(&self, path: &Path, yes: bool) -> Result<(), vfs_seam::VfsError> {
            self.inner.set_executable(path, yes)
        }
        fn rename(&self, from: &Path, to: &Path) -> Result<(), vfs_seam::VfsError> {
            self.inner.rename(from, to)
        }
        fn remove(&self, path: &Path) -> Result<(), vfs_seam::VfsError> {
            self.inner.remove(path)
        }
    }

    #[test]
    fn a_file_created_after_the_first_listing_is_listed() {
        let d = fixture();
        mk(&d, "Notes/late1.md", "x");
        mk(&d, "Notes/late2.md", "x");
        let notes = WalkOptions::content_notes();
        let late = |appears| Late {
            inner: &d,
            folder: Path::new(V).join("Notes"),
            appears,
            listings: std::cell::Cell::new(0),
            listed: Default::default(),
        };
        // The second listing has it, so it is a late file, not a respelling.
        let vfs = late(vec![("late1.md", 2)]);
        assert_eq!(
            notes.admission(&vfs, Path::new(V), "Notes/late1.md"),
            Admission::Listed
        );
        // A folder is listed again once per batch: the second late file is
        // still missing from that listing, so it reads as respelled.
        let vfs = late(vec![("late1.md", 2), ("late2.md", 3)]);
        let rels = ["Notes/late1.md".to_string(), "Notes/late2.md".to_string()];
        let got: Vec<_> = notes
            .admissions(&vfs, Path::new(V), &rels)
            .into_iter()
            .map(|(_, a)| a)
            .collect();
        assert_eq!(got, [Admission::Listed, Admission::Respelled]);
    }

    #[test]
    fn a_batch_lists_each_folder_once() {
        let d = fixture();
        let notes = WalkOptions::content_notes();
        let vfs = Late {
            inner: &d,
            folder: Path::new(V).join("Notes"),
            appears: Vec::new(),
            listings: std::cell::Cell::new(0),
            listed: Default::default(),
        };
        let rels = [
            "Notes/alpha.md".to_string(),
            "Notes/beta.md".to_string(),
            "Zed/deep/note.md".to_string(),
            "Zed/deep/missing.md".to_string(),
        ];
        let got: Vec<_> = notes
            .admissions(&vfs, Path::new(V), &rels)
            .into_iter()
            .map(|(_, a)| a)
            .collect();
        assert_eq!(
            got,
            [
                Admission::Listed,
                Admission::Listed,
                Admission::Listed,
                Admission::Unlisted
            ]
        );
        let mut listed = vfs.listed.borrow().clone();
        listed.sort();
        let once: Vec<PathBuf> = ["", "Notes", "Zed", "Zed/deep"]
            .iter()
            .map(|f| Path::new(V).join(f))
            .collect();
        assert_eq!(listed, once, "the root and each folder below it, once");
    }

    #[test]
    fn two_walks_that_share_listings_list_each_folder_once() {
        let d = fixture();
        let vfs = Late {
            inner: &d,
            folder: Path::new(V).join("Notes"),
            appears: Vec::new(),
            listings: std::cell::Cell::new(0),
            listed: Default::default(),
        };
        let rels = [
            "Notes/alpha.md".to_string(),
            "_system/config.md".to_string(),
            "Zed/deep/note.md".to_string(),
        ];
        let mut listings = Listings::default();
        for opts in [
            WalkOptions::notes_and_attachments(),
            WalkOptions::content_notes(),
        ] {
            assert_eq!(
                opts.admissions_sharing(&vfs, Path::new(V), &rels, &mut listings),
                opts.admissions(&d, Path::new(V), &rels),
                "sharing changes no answer"
            );
        }
        let mut listed = vfs.listed.borrow().clone();
        listed.sort();
        let once: Vec<PathBuf> = ["", "Notes", "Zed", "Zed/deep", "_system"]
            .iter()
            .map(|f| Path::new(V).join(f))
            .collect();
        assert_eq!(listed, once);
    }

    #[test]
    fn a_file_created_between_two_walks_that_share_listings_is_listed() {
        let d = fixture();
        let opts = WalkOptions::content_notes();
        let rels = ["Notes/new.md".to_string()];
        let mut listings = Listings::default();
        let mut ask = || opts.admissions_sharing(&d, Path::new(V), &rels, &mut listings)[0].1;
        assert_eq!(ask(), Admission::Unlisted);
        mk(&d, "Notes/new.md", "x");
        assert_eq!(ask(), Admission::Listed);
        d.remove(&Path::new(V).join("Notes/new.md")).unwrap();
        assert_eq!(ask(), Admission::Unlisted);
    }

    #[test]
    fn a_spelling_the_file_system_answers_for_is_respelled() {
        let d = fixture();
        let notes = WalkOptions::content_notes();
        // The folders list `Notes/alpha.md`. A file system that ignores case
        // or Unicode form also answers for another spelling of the file, or
        // of a folder on the way.
        for (asked, real, rel) in [
            ("Notes/Alpha.md", "Notes/alpha.md", "Notes/Alpha.md"),
            ("notes", "Notes", "notes/alpha.md"),
        ] {
            let vfs = Denied {
                inner: &d,
                path: Path::new(V).join(asked),
                call: Call::Alias(Path::new(V).join(real)),
            };
            assert_eq!(
                notes.admission(&vfs, Path::new(V), rel),
                Admission::Respelled
            );
            assert!(!rels(walk(&vfs, Path::new(V), &notes).unwrap()).contains(&rel.to_string()));
        }
        // Below a respelled folder the rest of the path is still checked.
        let vfs = Denied {
            inner: &d,
            path: Path::new(V).join("notes"),
            call: Call::Alias(Path::new(V).join("Notes")),
        };
        assert_eq!(
            notes.admission(&vfs, Path::new(V), "notes/missing.md"),
            Admission::Unlisted
        );
        // A spelling nothing answers for is gone, and a respelled path to a
        // file the walk would not list is simply unlisted.
        assert_eq!(
            notes.admission(&d, Path::new(V), "Notes/gone.md"),
            Admission::Unlisted
        );
        let vfs = Denied {
            inner: &d,
            path: Path::new(V).join("Notes/Alpha.md"),
            call: Call::Alias(Path::new(V).join("Notes/alpha.md")),
        };
        let sized = WalkOptions {
            min_bytes: 2,
            ..WalkOptions::content_notes()
        };
        assert_eq!(
            sized.admission(&vfs, Path::new(V), "Notes/Alpha.md"),
            Admission::Unlisted
        );
    }

    #[cfg(unix)]
    #[test]
    fn admits_nothing_under_a_native_folder_it_cannot_list() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let v = dir.path();
        std::fs::create_dir(v.join("locked")).unwrap();
        std::fs::write(v.join("locked/a.md"), "x").unwrap();
        std::fs::write(v.join("open.md"), "x").unwrap();
        let mode = |m| std::fs::set_permissions(v.join("locked"), PermissionsExt::from_mode(m));
        // Searchable, not readable: a stat inside works, a listing fails.
        mode(0o311).unwrap();
        let listable = std::fs::read_dir(v.join("locked")).is_ok();
        let opts = WalkOptions::content_notes();
        let vfs = vfs_seam::NativeVfs;
        let walked = walk(&vfs, v, &opts).map(rels);
        let locked = opts.admission(&vfs, v, "locked/a.md");
        let open = opts.admission(&vfs, v, "open.md");
        mode(0o755).unwrap();
        if listable {
            return; // Running as root: permissions do not apply.
        }
        assert_eq!(walked.unwrap(), ["open.md"]);
        assert_eq!(locked, Admission::Unlisted);
        assert_eq!(open, Admission::Listed);
    }

    #[test]
    fn a_walk_reads_its_rules_from_the_excluded_files_only_when_it_applies_them() {
        let app = ".obsidian/app.json";
        assert!(WalkOptions::content_notes().reads_rules_from(app));
        assert!(!WalkOptions::content_notes().reads_rules_from("Notes/alpha.md"));
        // The folder that holds the file, reported on its own when it is
        // removed or renamed, but nothing else in it.
        assert!(WalkOptions::content_notes().reads_rules_from(".obsidian"));
        for other in [".obsidian/workspace.json", ".obsidian/app.json.bak", ".obs"] {
            assert!(
                !WalkOptions::content_notes().reads_rules_from(other),
                "{other}"
            );
        }
        let off = WalkOptions {
            hide: Hide::Off,
            ..WalkOptions::content_notes()
        };
        assert!(!off.reads_rules_from(app));
        let everything = WalkOptions {
            visibility: Visibility::Everything,
            ..WalkOptions::content_notes()
        };
        assert!(!everything.reads_rules_from(app), "it ignores them");
    }

    #[test]
    fn admits_reads_size_and_kind_from_the_vfs() {
        let d = fixture();
        let opts = WalkOptions {
            min_bytes: 10,
            ..WalkOptions::notes_and_attachments()
        };
        let walked = rels(w(&d, &opts));
        for rel in ["Notes/alpha.md", "Notes/img.png", "_attachments/photo.jpeg"] {
            assert_eq!(
                opts.admits(&d, Path::new(V), rel),
                walked.iter().any(|w| w == rel),
                "{rel}"
            );
        }
        // The walk's own path, but not listed now: a cache drops it.
        let at = |opts: &WalkOptions, rel| opts.admission(&d, Path::new(V), rel);
        assert_eq!(
            at(&opts, "Notes/alpha.md"),
            Admission::Unlisted,
            "too small"
        );
        assert_eq!(at(&opts, "Notes/deleted.md"), Admission::Unlisted, "gone");
        assert_eq!(at(&opts, "Notes/img.png"), Admission::Listed);
        assert_eq!(at(&opts, ".trash/x.md"), Admission::Outside);
        // A folder is not a file, whatever its name.
        mk(&d, "Folder.md/inner.md", "x");
        let notes = WalkOptions::content_notes();
        assert_eq!(at(&notes, "Folder.md"), Admission::Unlisted);
    }

    #[cfg(unix)]
    #[test]
    fn admits_follows_the_walk_on_symlinks() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let v = dir.path();
        std::fs::create_dir_all(v.join("real/sub")).unwrap();
        std::fs::write(v.join("real/sub/note.md"), "x").unwrap();
        symlink(v.join("real/sub/note.md"), v.join("real/link.md")).unwrap();
        symlink(v.join("real"), v.join("linked")).unwrap();
        let vfs = vfs_seam::NativeVfs;
        let listed = |opts: &WalkOptions| -> Vec<String> {
            walk(&vfs, v, opts).map(rels).unwrap_or_default()
        };

        let lists = WalkOptions::content_notes();
        assert_eq!(listed(&lists), ["real/link.md", "real/sub/note.md"]);
        assert!(lists.admits(&vfs, v, "real/link.md"));
        assert!(lists.admits(&vfs, v, "real/sub/note.md"));
        // Under a symlinked folder: never entered, so not listed.
        assert_eq!(
            lists.admission(&vfs, v, "linked/sub/note.md"),
            Admission::Unlisted
        );

        // A walk that refuses symlinks fails on one, so none is admitted.
        let refuses = WalkOptions {
            symlinks: Symlinks::Refuse,
            ..WalkOptions::content_notes()
        };
        assert!(walk(&vfs, v, &refuses).is_err());
        assert_eq!(
            refuses.admission(&vfs, v, "real/link.md"),
            Admission::Unlisted
        );
        assert!(refuses.admits(&vfs, v, "real/sub/note.md"));

        // A root that is itself a symlinked folder is entered.
        let rooted = WalkOptions {
            roots: vec!["linked".into()],
            ..WalkOptions::content_notes()
        };
        assert!(listed(&rooted).contains(&"linked/sub/note.md".to_string()));
        assert!(rooted.admits(&vfs, v, "linked/sub/note.md"));

        // Also by a walk that refuses the symlinks below its start.
        std::fs::remove_file(v.join("real/link.md")).unwrap();
        let both = WalkOptions {
            symlinks: Symlinks::Refuse,
            ..rooted
        };
        assert_eq!(listed(&both), ["linked/sub/note.md"]);
    }

    #[test]
    fn admits_walks_a_root_inside_a_pruned_folder() {
        let d = fixture();
        mk(&d, "node_modules/pkg/readme.md", "x");
        mk(&d, "node_modules/pkg/node_modules/dep/readme.md", "x");
        mk(&d, "node_modules/pkg/.DS_Store.md", "x");
        let opts = WalkOptions {
            roots: vec!["node_modules/pkg".into()],
            skip_names: vec![".DS_Store.md".into()],
            prune_dirs: vec!["node_modules".into()],
            ..WalkOptions::content_notes()
        };
        let walked = rels(w(&d, &opts));
        assert_eq!(walked, ["node_modules/pkg/readme.md"]);
        for rel in [
            "node_modules/pkg/readme.md",
            "node_modules/pkg/node_modules/dep/readme.md",
            "node_modules/pkg/.DS_Store.md",
            "Notes/alpha.md",
        ] {
            assert_eq!(
                opts.admits(&d, Path::new(V), rel),
                walked.iter().any(|w| w == rel),
                "{rel}"
            );
        }
    }

    #[test]
    fn a_root_that_climbs_out_yields_nothing() {
        let d = fixture();
        #[cfg(windows)]
        for root in ["C:/v", "D:", "Notes/C:/v"] {
            let opts = attachments_in(&[root]);
            let out = walk_reporting(&d, Path::new(V), &opts).unwrap();
            assert!(
                out.entries.is_empty() && out.missing_roots.is_empty(),
                "{root}"
            );
            let inside = format!("{root}/a.md");
            assert_eq!(
                opts.admission(&d, Path::new(V), &inside),
                Admission::Outside
            );
        }
        // With no roots, only the check on the path itself refuses these.
        #[cfg(windows)]
        for rel in ["Notes/C:/v/a.md", "D:/a.md"] {
            let opts = WalkOptions::notes_and_attachments();
            assert_eq!(opts.admission(&d, Path::new(V), rel), Admission::Outside);
        }
        assert!(climbs_out(Path::new(V), Path::new("/elsewhere")));
        assert!(climbs_out(Path::new(V), Path::new("/vb/Notes")));
        for (vault, root) in [
            (V, ""),
            (V, "Notes"),
            ("/v/", "Notes"),
            ("v", "Notes"),
            (".", "Notes"),
            ("", "Notes"),
        ] {
            let vault = Path::new(vault);
            assert!(
                !climbs_out(vault, &join_rel(vault, root)),
                "{vault:?} {root}"
            );
        }
        assert!(rels(w(&d, &attachments_in(&["../v"]))).is_empty());
    }

    #[cfg(all(unix, feature = "native"))]
    #[test]
    fn a_symlink_is_listed_by_default_and_refused_on_request() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("real.md"), "x").unwrap();
        std::os::unix::fs::symlink(d.path().join("real.md"), d.path().join("link.md")).unwrap();
        std::fs::create_dir(d.path().join("dir")).unwrap();
        std::fs::write(d.path().join("dir/inner.md"), "x").unwrap();
        std::os::unix::fs::symlink(d.path().join("dir"), d.path().join("dirlink")).unwrap();

        let entries = crate::native::walk(d.path(), &WalkOptions::content_notes()).unwrap();
        let link = entries.iter().find(|e| e.rel == "link.md").unwrap();
        assert!(link.is_symlink);
        // A linked folder is never entered.
        assert!(!entries.iter().any(|e| e.rel.starts_with("dirlink/")));

        let strict = WalkOptions {
            symlinks: Symlinks::Refuse,
            ..WalkOptions::content_notes()
        };
        let err = crate::native::walk(d.path(), &strict).unwrap_err();
        assert!(matches!(err, WalkError::Symlink(_)), "{err}");

        // A refused link fails the walk even when the walk would not collect
        // it: a notes-only walk still refuses a linked image.
        std::fs::remove_file(d.path().join("link.md")).unwrap();
        std::fs::remove_file(d.path().join("dirlink")).unwrap();
        std::os::unix::fs::symlink(d.path().join("real.md"), d.path().join("link.png")).unwrap();
        let err = crate::native::walk(d.path(), &strict).unwrap_err();
        assert!(matches!(err, WalkError::Symlink(_)), "{err}");
        // Without refusal the notes-only walk does not list it.
        let entries = crate::native::walk(d.path(), &WalkOptions::content_notes()).unwrap();
        assert!(!entries.iter().any(|e| e.rel == "link.png"));
    }

    #[cfg(unix)]
    #[test]
    fn a_default_walk_leaves_out_links_to_what_the_vault_does_not_show() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let v = dir.path().join("vault");
        for rel in [
            "vault/real.md",
            "vault/_system/config.md",
            "vault/.git/config",
            "vault/.trash/old.md",
            "vault/Archive/old.md",
            "vault/dir/inner.md",
            "outside.md",
        ] {
            let p = dir.path().join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, "x").unwrap();
        }
        std::fs::create_dir(v.join(".obsidian")).unwrap();
        std::fs::write(
            v.join(".obsidian/app.json"),
            r#"{"userIgnoreFilters": ["Archive/"]}"#,
        )
        .unwrap();
        let links = [
            ("to-real.md", "real.md"),
            ("to-system.md", "_system/config.md"),
            ("to-git.md", ".git/config"),
            ("to-trash.md", ".trash/old.md"),
            ("to-excluded.md", "Archive/old.md"),
            ("to-outside.md", "../outside.md"),
            ("to-folder.md", "dir"),
            ("to-nothing.md", "gone.md"),
        ];
        for (link, target) in links {
            symlink(target, v.join(link)).unwrap();
        }
        let vfs = vfs_seam::NativeVfs;
        // The links each walk lists. The admission of each link must agree.
        let listed = |opts: &WalkOptions| -> Vec<String> {
            let entries = walk(&vfs, &v, opts).unwrap();
            let listed: Vec<String> = entries
                .into_iter()
                .filter(|e| e.is_symlink)
                .map(|e| e.rel)
                .collect();
            for (link, _) in links {
                let admitted = opts.admission(&vfs, &v, link);
                let expected = if listed.iter().any(|l| l == link) {
                    Admission::Listed
                } else {
                    Admission::Unlisted
                };
                assert_eq!(admitted, expected, "{link} under {opts:?}");
            }
            listed
        };

        let default = WalkOptions::content_notes();
        assert_eq!(listed(&default), ["to-real.md", "to-system.md"]);
        assert_eq!(
            listed(&WalkOptions::notes_and_attachments()),
            ["to-real.md", "to-system.md"]
        );
        assert_eq!(
            listed(&WalkOptions {
                hide: Hide::Off,
                ..default.clone()
            }),
            ["to-excluded.md", "to-real.md", "to-system.md"]
        );
        // `Everything` hides only `.git`.
        assert_eq!(
            listed(&WalkOptions {
                visibility: Visibility::Everything,
                ..default.clone()
            }),
            [
                "to-excluded.md",
                "to-real.md",
                "to-system.md",
                "to-trash.md"
            ]
        );
        // On request, every link.
        assert_eq!(
            listed(&WalkOptions {
                symlinks: Symlinks::List,
                ..default.clone()
            })
            .len(),
            links.len()
        );
        assert!(
            listed(&WalkOptions {
                symlinks: Symlinks::Skip,
                ..default
            })
            .is_empty()
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_judged_by_its_target_in_every_rule_but_the_roots() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let v = dir.path();
        for (rel, text) in [
            ("Private/p.md", "long enough"),
            ("node_modules/pkg/r.md", "long enough"),
            ("Other/o.md", "long enough"),
            ("Other/tiny.md", "x"),
        ] {
            let p = v.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        }
        std::fs::create_dir(v.join("Notes")).unwrap();
        let links = [
            ("Notes/other.md", "../Other/o.md"),
            ("Notes/pkg.md", "../node_modules/pkg/r.md"),
            ("Notes/private.md", "../Private/p.md"),
            ("Notes/tiny.md", "../Other/../Other/../Other/tiny.md"),
            ("node_modules/pkg/beside.md", "r.md"),
        ];
        for (link, target) in links {
            symlink(target, v.join(link)).unwrap();
        }
        let vfs = vfs_seam::NativeVfs;
        let listed = |opts: WalkOptions| -> Vec<String> {
            let mut listed = rels(walk(&vfs, v, &opts).unwrap());
            listed.retain(|rel| links.iter().any(|(link, _)| link == rel));
            for (link, _) in links {
                assert_eq!(
                    opts.admits(&vfs, v, link),
                    listed.iter().any(|l| l == link),
                    "{link} under {opts:?}"
                );
            }
            listed
        };
        let base = WalkOptions::content_notes;

        assert_eq!(listed(base()).len(), links.len());
        assert_eq!(
            listed(WalkOptions {
                exclude: vec!["Private/".into()],
                prune_dirs: vec!["node_modules".into()],
                // The link text is longer than this, the file is not.
                min_bytes: 5,
                ..base()
            }),
            ["Notes/other.md"]
        );
        assert_eq!(
            listed(WalkOptions {
                skip_names: vec!["o.md".into(), "r.md".into()],
                roots: vec!["Notes".into()],
                ..base()
            }),
            ["Notes/private.md", "Notes/tiny.md"]
        );
        // A root inside a pruned folder: a link to a file under it counts.
        assert_eq!(
            listed(WalkOptions {
                prune_dirs: vec!["node_modules".into()],
                roots: vec!["node_modules/pkg".into()],
                ..base()
            }),
            ["node_modules/pkg/beside.md"]
        );
    }
}
