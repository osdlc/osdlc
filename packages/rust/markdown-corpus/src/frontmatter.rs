//! The incremental frontmatter index: every content note's parsed
//! frontmatter, kept.
//!
//! [`FrontmatterIndex`] walks the content notes (no `_system/`, no dot
//! folders, no excluded files), reads each note through [`read_note`](crate::read_note) and
//! keeps the parse. It follows [`crate::links`]'s rules: `(size, mtime)`
//! freshness, a TTL from the caller's [`Clock`], reads with no lock held, and
//! a sweep from before a corpus switch, an apply, an invalidate, a clear or
//! another sweep already installed is not installed. One that an apply or an
//! invalidate overtook walks again, and an apply that a sweep overtook reads
//! again, a few times at most.
//!
//! A malformed note is kept with an empty mapping and
//! [`IndexedNote::parse_error`] set: a projection never dies on one bad note
//! and never pretends it is not there.
//!
//! # The walk
//!
//! [`FrontmatterIndex::default_walk`] is the content walk above.
//! [`FrontmatterIndex::with_walk`] replaces it, for example with a tool's own
//! excluded files as [`Hide::Rules`](markdown_vault_fs::walk::Hide::Rules).
//! Every answer follows it: the walk, [`FrontmatterIndex::apply_change`]
//! (which ignores a path outside the walk and drops one the walk would no
//! longer list),
//! [`FrontmatterIndex::changes`], [`FrontmatterIndex::page`] and
//! [`FrontmatterIndex::len`]. [`FrontmatterIndex::with_split`] picks how
//! each note's block is found.
//!
//! A note the walk lists but the index cannot read is kept with
//! [`IndexedNote::parse_error`] set and no time, so every sweep tries it
//! again (and counts it unchanged while it still cannot read it). The
//! walk's [`WalkOptions::errors`] decides the rest, as for the link graph:
//! [`Errors::Report`] keeps the error in [`FrontmatterIndex::unreadable`],
//! and [`Errors::Propagate`] fails the sweep. The report is the last
//! sweep's: an apply that cannot stat or read a note, or that names one the
//! report holds, marks the index stale, so the next refresh walks and
//! replaces the report, or fails.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use markdown_vault_fs::walk::{Admission, Errors, Listings, WalkError, WalkOptions, is_note};
use vfs_seam::{Clock, Vfs, VfsError};
use yaml_splice::Mapping;

use crate::links::{
    MAX_TRIES, REFRESH_TTL_MS, Unread, WATCHED_TTL_MS, apply_met, join_rel, read_error,
    stamp_listed, stamp_of,
};
use crate::note::{SplitMode, note_title, read_note_with};

/// One note's cached parse.
#[derive(Debug, Clone, PartialEq)]
pub struct IndexedNote {
    /// Corpus-relative path.
    pub path: String,
    /// The file name without `.md` ([`note_title`]).
    pub title: String,
    /// The parsed frontmatter. Empty for a note with none, and for one whose
    /// frontmatter does not parse.
    pub frontmatter: Mapping,
    /// Why the frontmatter did not parse, when it did not.
    pub parse_error: Option<String>,
    /// Size in bytes when read.
    pub size: u64,
    /// Modification time in nanoseconds when read. `None` is never fresh.
    pub mtime_ns: Option<i64>,
}

impl IndexedNote {
    /// [`IndexedNote::mtime_ns`] in fractional milliseconds, equal to node's
    /// `statSync().mtimeMs` for the file as read ([`vfs_seam::ns_to_ms_f64`]).
    pub fn mtime_ms_f64(&self) -> Option<f64> {
        self.mtime_ns.map(vfs_seam::ns_to_ms_f64)
    }
}

/// What a refresh changed.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RefreshStats {
    /// Notes seen for the first time.
    pub added: usize,
    /// Notes re-parsed because their stamp moved.
    pub updated: usize,
    /// Notes that are gone.
    pub removed: usize,
    /// Notes whose stamp matched, so their parse was reused.
    pub unchanged: usize,
}

impl RefreshStats {
    /// Whether nothing moved.
    pub fn is_empty(&self) -> bool {
        self.added == 0 && self.updated == 0 && self.removed == 0
    }
}

type NoteMap = BTreeMap<String, Arc<IndexedNote>>;

#[derive(Debug, Default)]
struct IndexState {
    entries: Arc<NoteMap>,
    for_vault: Option<PathBuf>,
    walked_at: Option<i64>,
    /// `walked_at` no longer counts as fresh, whatever the clock says, but
    /// the index still takes applies.
    spent: bool,
    /// Bumped by a corpus switch and a clear; a walk from before one is
    /// discarded.
    generation: u64,
    /// Bumped by an apply and an invalidate; what a walk from before one
    /// found is not installed.
    applied: u64,
    stale_marks: u64,
    /// How many walks have started. Each takes the new count as its number.
    started: u64,
    /// The number of the walk behind `entries`. A walk with a lower number
    /// started earlier, and is discarded.
    installed: u64,
    /// What the last walk could not read.
    unreadable: Arc<Vec<Arc<VfsError>>>,
}

/// A cached, incrementally refreshed parse of every content note. `Send +
/// Sync`: the file system and clock are passed to each call.
#[derive(Debug, Default)]
pub struct FrontmatterIndex {
    state: Mutex<IndexState>,
    sweeps: AtomicU64,
    changes: AtomicU64,
    watched: AtomicBool,
    apply_lock: Mutex<()>,
    walk: WalkOptions,
    split: SplitMode,
}

impl FrontmatterIndex {
    /// An empty index.
    pub fn new() -> Self {
        FrontmatterIndex::default()
    }

    /// The walk an index uses unless told otherwise: content notes only (no
    /// `_system/`, no dot folders) and the corpus's own excluded files.
    pub fn default_walk() -> WalkOptions {
        WalkOptions::content_notes()
    }

    /// This index, walking with `walk` instead of [`Self::default_walk`].
    /// Only notes are indexed, whatever else the walk lists. Set it before
    /// the first refresh.
    pub fn with_walk(mut self, walk: WalkOptions) -> Self {
        self.walk = walk;
        self
    }

    /// This index, finding each note's frontmatter by `split`.
    pub fn with_split(mut self, split: SplitMode) -> Self {
        self.split = split;
        self
    }

    /// The walk this index sweeps with.
    pub fn walk_options(&self) -> &WalkOptions {
        &self.walk
    }

    /// Walks the corpus and brings the index up to date, reusing a walk
    /// younger than the TTL over the same corpus. A reused walk reports the
    /// index as `unchanged`. A walk error leaves the index as it was (empty
    /// when `vault_dir` is another corpus) and reports it as it stands on
    /// return, every note `unchanged`; [`Self::try_refresh`] returns the
    /// error. A failed walk is never fresh: the next refresh walks again.
    pub fn refresh(&self, vfs: &dyn Vfs, clock: &dyn Clock, vault_dir: &Path) -> RefreshStats {
        self.try_refresh(vfs, clock, vault_dir)
            .unwrap_or_else(|_| unchanged(&self.state.lock().unwrap()))
    }

    /// [`Self::refresh`] that always walks.
    pub fn refresh_now(&self, vfs: &dyn Vfs, clock: &dyn Clock, vault_dir: &Path) -> RefreshStats {
        self.try_refresh_now(vfs, clock, vault_dir)
            .unwrap_or_else(|_| unchanged(&self.state.lock().unwrap()))
    }

    /// [`Self::refresh`] that returns a walk error instead of leaving the
    /// index as it was. Only a walk that refuses symlinks or propagates
    /// errors can fail.
    pub fn try_refresh(
        &self,
        vfs: &dyn Vfs,
        clock: &dyn Clock,
        vault_dir: &Path,
    ) -> Result<RefreshStats, WalkError> {
        self.sweep(vfs, clock.now_ms(), vault_dir, true)
    }

    /// [`Self::refresh_now`] that returns a walk error.
    pub fn try_refresh_now(
        &self,
        vfs: &dyn Vfs,
        clock: &dyn Clock,
        vault_dir: &Path,
    ) -> Result<RefreshStats, WalkError> {
        self.sweep(vfs, clock.now_ms(), vault_dir, false)
    }

    /// How many walks this index has done.
    pub fn sweeps(&self) -> u64 {
        self.sweeps.load(Ordering::SeqCst)
    }

    /// How many times the entries changed. Bumped with the data, inside the
    /// swap, so a reader that sees a new count reads the new entries. The
    /// counter a derived cache keys on.
    pub fn changes(&self) -> u64 {
        self.changes.load(Ordering::SeqCst)
    }

    /// Says the corpus is under a filesystem watch, so a walk stays fresh for
    /// [`WATCHED_TTL_MS`]. One-way.
    pub fn set_watched(&self) {
        self.watched.store(true, Ordering::SeqCst);
    }

    /// Drops the freshness stamp so the next refresh walks, keeping the
    /// entries for reuse.
    pub fn mark_stale(&self) {
        mark_stale_locked(&mut self.state.lock().unwrap());
    }

    /// After a walk that failed, or that applies kept overtaking: the last
    /// good walk stays, and keeps taking applies, but no longer counts as
    /// fresh, so the next refresh walks again.
    fn spend_ttl(&self, vault_dir: &Path) {
        let mut state = self.state.lock().unwrap();
        if state.for_vault.as_deref() == Some(vault_dir) {
            state.spent = true;
        }
    }

    fn ttl(&self) -> i64 {
        if self.watched.load(Ordering::SeqCst) {
            WATCHED_TTL_MS
        } else {
            REFRESH_TTL_MS
        }
    }

    fn sweep(
        &self,
        vfs: &dyn Vfs,
        now: i64,
        vault_dir: &Path,
        honor_ttl: bool,
    ) -> Result<RefreshStats, WalkError> {
        let mut walks = 1;
        loop {
            let (stats, overtaken) = self
                .walk_and_swap(vfs, now, vault_dir, honor_ttl)
                .inspect_err(|_| self.spend_ttl(vault_dir))?;
            if !overtaken {
                return Ok(stats);
            }
            if walks == MAX_TRIES {
                self.spend_ttl(vault_dir);
                return Ok(stats);
            }
            walks += 1;
        }
    }

    /// One walk, and whether an apply or an invalidate that landed during it
    /// kept its result from being installed.
    fn walk_and_swap(
        &self,
        vfs: &dyn Vfs,
        now: i64,
        vault_dir: &Path,
        honor_ttl: bool,
    ) -> Result<(RefreshStats, bool), WalkError> {
        let (generation, applied, stale_marks, number, installed, cache) = {
            let mut state = self.state.lock().unwrap();
            if state.for_vault.as_deref() == Some(vault_dir) {
                if honor_ttl
                    && !state.spent
                    && let Some(done) = state.walked_at
                    && (0..self.ttl()).contains(&(now - done))
                {
                    return Ok((unchanged(&state), false));
                }
            } else {
                // Emptying the index is a change, even if the walk below then
                // fails or finds nothing.
                if !state.entries.is_empty() {
                    self.changes.fetch_add(1, Ordering::SeqCst);
                }
                state.entries = Arc::default();
                state.unreadable = Arc::default();
                state.for_vault = Some(vault_dir.to_path_buf());
                state.walked_at = None;
                state.generation += 1;
            }
            state.started += 1;
            (
                state.generation,
                state.applied,
                state.stale_marks,
                state.started,
                state.installed,
                Arc::clone(&state.entries),
            )
        };
        self.sweeps.fetch_add(1, Ordering::SeqCst);

        let walked = markdown_vault_fs::walk::walk_reporting(vfs, vault_dir, &self.walk)?;
        let entries = walked.entries;
        let mut unread = Unread::new(self.walk.errors).walked(walked.errors, vault_dir);
        let mut stats = RefreshStats::default();
        let mut seen: NoteMap = BTreeMap::new();

        for entry in entries.into_iter().filter(|e| e.is_note) {
            let stamp = if entry.is_symlink {
                stamp_of(vfs, &entry.abs)
            } else {
                entry.mtime_ns.map(|m| (entry.size, m))
            };
            if let Some((size, mtime)) = stamp
                && let Some(cached) = cache.get(&entry.rel)
                && cached.size == size
                && cached.mtime_ns == Some(mtime)
            {
                stats.unchanged += 1;
                seen.insert(entry.rel.clone(), Arc::clone(cached));
                continue;
            }
            let (size, mtime) = match stamp {
                Some((size, mtime)) => (size, Some(mtime)),
                None => (entry.size, None),
            };
            let cached = cache.get(&entry.rel);
            let (note, error) = parse_one(vfs, self.split, &entry.rel, &entry.abs, size, mtime);
            if let Some(e) = error {
                unread.met(e)?;
            }
            // Unreadable before too: nothing moved.
            let unread_now = note.parse_error.as_deref() == Some(UNREAD);
            if unread_now
                && let Some(prev) = cached.filter(|c| c.parse_error.as_deref() == Some(UNREAD))
            {
                stats.unchanged += 1;
                seen.insert(entry.rel, Arc::clone(prev));
                continue;
            }
            if cached.is_some() {
                stats.updated += 1;
            } else {
                stats.added += 1;
            }
            seen.insert(entry.rel, Arc::new(note));
        }
        stats.removed = cache.keys().filter(|k| !seen.contains_key(*k)).count();

        #[cfg(test)]
        crate::links::hooks::run_mid_sweep();

        let mut state = self.state.lock().unwrap();
        if state.generation != generation || state.installed > number {
            return Ok((stats, false));
        }
        if state.applied != applied {
            return Ok((stats, true));
        }
        // Clean against the older entries says nothing about ones another
        // walk installed meanwhile.
        let moved = !stats.is_empty() || state.installed != installed;
        state.installed = number;
        state.entries = Arc::new(seen);
        state.unreadable = Arc::new(unread.into_errors());
        if state.stale_marks == stale_marks {
            state.walked_at = Some(now);
            state.spent = false;
        }
        if moved {
            self.changes.fetch_add(1, Ordering::SeqCst);
        }
        Ok((stats, false))
    }

    /// One note's cached parse. Does not refresh.
    pub fn get(&self, rel: &str) -> Option<Arc<IndexedNote>> {
        self.state.lock().unwrap().entries.get(rel).cloned()
    }

    /// Every note, ascending by path.
    pub fn all(&self) -> Vec<Arc<IndexedNote>> {
        self.state
            .lock()
            .unwrap()
            .entries
            .values()
            .cloned()
            .collect()
    }

    /// One window of [`Self::all`], and the total it came out of. Clones the
    /// window only.
    pub fn page(&self, offset: usize, limit: Option<usize>) -> (Vec<Arc<IndexedNote>>, usize) {
        let entries = &self.state.lock().unwrap().entries;
        let window = entries
            .values()
            .skip(offset)
            .take(limit.unwrap_or(usize::MAX))
            .cloned()
            .collect();
        (window, entries.len())
    }

    /// What the index could not read, under [`Errors::Report`]: each folder
    /// the last walk could not list and each file it could not stat (in walk
    /// order), then each note it listed but could not read, once per path.
    /// Empty under the other [`Errors`] policies. An apply leaves it as it
    /// is; one that would change it marks the index stale, so the next
    /// refresh replaces it whole.
    ///
    /// Each path is the corpus folder joined with the corpus-relative path.
    /// An entry for a note [`Self::get`] has is one the index could not stat
    /// or read; any other entry is a folder, or a file that is not a note
    /// when the walk lists those too. See
    /// [`LinkGraph::unreadable`](crate::LinkGraph::unreadable).
    pub fn unreadable(&self) -> Vec<Arc<VfsError>> {
        (*self.state.lock().unwrap().unreadable).clone()
    }

    /// How many notes are indexed.
    pub fn len(&self) -> usize {
        self.state.lock().unwrap().entries.len()
    }

    /// Whether no note is indexed.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Brings one note's entry up to date (re-stat, re-parse, or remove when
    /// it is gone) without a walk, keeping the freshness stamp.
    ///
    /// A path outside the index's walk ([`WalkOptions::admission`]), a file
    /// that is not a note, or a call against another corpus, does nothing. A
    /// note the walk would no longer list (gone, too small, a refused
    /// symlink) is removed. So is a note its folder lists under another
    /// spelling ([`Admission::Respelled`]), which also marks the index stale,
    /// so the next refresh walks and finds the note by the spelling on disk.
    /// Before the first walk is in, or after a stale mark, it only marks the
    /// index, so a walk that read the note before the change is not stamped
    /// fresh. A walk whose TTL ran out still takes applies.
    ///
    /// A change to the excluded-files list the walk reads
    /// ([`WalkOptions::reads_rules_from`]) marks the index stale, so the next
    /// refresh walks.
    pub fn apply_change(&self, vfs: &dyn Vfs, vault_dir: &Path, rel: &str) {
        self.apply_changes(vfs, vault_dir, &[rel.to_string()]);
    }

    /// [`Self::apply_change`] for each of `rels`, reading the excluded files
    /// once ([`WalkOptions::admissions`]).
    pub(crate) fn apply_changes(&self, vfs: &dyn Vfs, vault_dir: &Path, rels: &[String]) {
        self.start_apply()
            .run(vfs, vault_dir, rels, Listings::default());
    }

    /// Takes the apply lock and notes which walk is behind the index. Folder
    /// listings read from here on are safe to pass to [`IndexApply::run`]. The
    /// lock is held until then: an apply that read a note before another
    /// apply must not install after it.
    pub(crate) fn start_apply(&self) -> IndexApply<'_> {
        let lock = self.apply_lock.lock().unwrap();
        IndexApply {
            index: self,
            installed: self.state.lock().unwrap().installed,
            _lock: lock,
        }
    }

    /// Whether an apply holds the apply lock now.
    #[cfg(test)]
    pub(crate) fn is_applying(&self) -> bool {
        self.apply_lock.try_lock().is_err()
    }

    /// [`Self::apply_change`] for a note, given what the walk makes of it.
    /// The caller holds the apply lock. `false`, with nothing done, when
    /// the walk behind the index is no longer number `installed`: the new one
    /// may have read the note later than this did. On the `last` try the index takes
    /// the note all the same, and is marked stale.
    fn apply_admitted(
        &self,
        vfs: &dyn Vfs,
        vault_dir: &Path,
        rel: &str,
        admission: Admission,
        installed: u64,
        last: bool,
    ) -> bool {
        if admission == Admission::Outside {
            return true;
        }
        {
            let mut state = self.state.lock().unwrap();
            // A sweep may have claimed another corpus during the admissions.
            if state.for_vault.as_deref() != Some(vault_dir) {
                return true;
            }
            if state.walked_at.is_none() {
                state.stale_marks += 1;
                return true;
            }
        }
        let abs = join_rel(vault_dir, rel);
        // As in the sweep, a listed note that cannot be stamped (a dangling
        // link) is kept with the size of the link and never fresh.
        // An error the walk would report or propagate leaves the report to
        // the next sweep: the apply marks the index stale.
        let errors = self.walk.errors;
        let mut stale = false;
        // A walk that propagates errors fails on a note it cannot stat,
        // rather than leaving it out.
        if admission == Admission::Unlisted
            && errors == Errors::Propagate
            && let Err(e) = vfs.metadata(&abs)
        {
            stale |= apply_met(errors, &e);
        }
        let parsed = (admission == Admission::Listed).then(|| {
            let (size, mtime) = stamp_listed(vfs, &abs).unwrap_or_else(|e| {
                stale |= apply_met(errors, &e);
                (0, None)
            });
            let (note, error) = parse_one(vfs, self.split, rel, &abs, size, mtime);
            stale |= error.is_some_and(|e| apply_met(errors, &e));
            note
        });

        #[cfg(test)]
        crate::links::hooks::run_mid_apply();

        let mut state = self.state.lock().unwrap();
        if state.for_vault.as_deref() != Some(vault_dir) {
            return true;
        }
        if state.installed != installed {
            if !last {
                return false;
            }
            stale = true;
        }
        state.applied += 1;
        // A note the report names may read differently now; only a sweep
        // replaces the report.
        stale |= state.unreadable.iter().any(|e| e.path() == abs);
        if stale {
            mark_stale_locked(&mut state);
        }
        let entries = Arc::make_mut(&mut state.entries);
        match parsed {
            Some(note) => {
                entries.insert(rel.to_string(), Arc::new(note));
            }
            None => {
                entries.remove(rel);
            }
        }
        // Counted even when the re-parse is identical: over-counting costs a
        // derived cache one rebuild, under-counting would leave it stale.
        self.changes.fetch_add(1, Ordering::SeqCst);
        true
    }

    /// Forgets one note, so the next refresh re-parses it, and drops the
    /// freshness stamp so that refresh walks.
    pub fn invalidate(&self, rel: &str) {
        let mut state = self.state.lock().unwrap();
        if state.entries.contains_key(rel) {
            Arc::make_mut(&mut state.entries).remove(rel);
            self.changes.fetch_add(1, Ordering::SeqCst);
        }
        state.walked_at = None;
        state.applied += 1;
    }

    /// Forgets everything. Emptying the entries moves [`Self::changes`]. A
    /// walk under way does not bring them back; the next refresh does.
    pub fn clear(&self) {
        let mut state = self.state.lock().unwrap();
        if !state.entries.is_empty() {
            self.changes.fetch_add(1, Ordering::SeqCst);
        }
        state.entries = Arc::default();
        state.unreadable = Arc::default();
        state.walked_at = None;
        state.generation += 1;
    }
}

/// One batch of applies under way. See [`FrontmatterIndex::start_apply`].
pub(crate) struct IndexApply<'a> {
    index: &'a FrontmatterIndex,
    /// [`IndexState::installed`] before anything was read for this batch.
    installed: u64,
    _lock: MutexGuard<'a, ()>,
}

impl IndexApply<'_> {
    /// [`FrontmatterIndex::apply_change`] for each of `rels`, using the
    /// folder listings already in `listings`. They must have been read since
    /// this apply started.
    pub(crate) fn run(
        mut self,
        vfs: &dyn Vfs,
        vault_dir: &Path,
        rels: &[String],
        mut listings: Listings,
    ) {
        let index = self.index;
        let mut notes: Vec<String> = rels.iter().filter(|rel| is_note(rel)).cloned().collect();
        let mut respelled = false;
        let mut attempt = 1;
        loop {
            {
                let state = index.state.lock().unwrap();
                // Another corpus: nothing below applies, so skip the listings.
                if state.for_vault.as_deref() != Some(vault_dir) {
                    return;
                }
                if state.installed != self.installed {
                    // That walk may have listed a folder later than `listings` did.
                    self.installed = state.installed;
                    listings = Listings::default();
                }
            }
            if notes.is_empty() {
                break;
            }
            let last = attempt == MAX_TRIES;
            let mut overtaken = Vec::new();
            for (rel, admission) in
                index
                    .walk
                    .admissions_sharing(vfs, vault_dir, &notes, &mut listings)
            {
                respelled |= admission == Admission::Respelled;
                if !index.apply_admitted(vfs, vault_dir, rel, admission, self.installed, last) {
                    overtaken.push(rel.clone());
                }
            }
            notes = overtaken;
            attempt += 1;
        }
        // A respelled note is there by the disk's spelling, which only a walk
        // finds, and the excluded files can move any note. Marked after the
        // batch, so the rest of it still applies.
        if respelled || rels.iter().any(|rel| index.walk.reads_rules_from(rel)) {
            let mut state = index.state.lock().unwrap();
            if state.for_vault.as_deref() == Some(vault_dir) {
                mark_stale_locked(&mut state);
            }
        }
    }
}

/// Drops the freshness stamp so the next refresh walks.
fn mark_stale_locked(state: &mut IndexState) {
    state.walked_at = None;
    state.stale_marks += 1;
}

/// The index as it stands, every note counted unchanged: what a reused
/// walk, or a failed one, reports.
fn unchanged(state: &IndexState) -> RefreshStats {
    RefreshStats {
        unchanged: state.entries.len(),
        ..RefreshStats::default()
    }
}

/// [`IndexedNote::parse_error`] for a note that could not be read.
const UNREAD: &str = "could not read the file";

/// Reads and parses one note. A note that cannot be read is kept with a
/// parse error and no time, so it is never fresh, and the error to report
/// beside it ([`read_error`]).
fn parse_one(
    vfs: &dyn Vfs,
    split: SplitMode,
    rel: &str,
    abs: &Path,
    size: u64,
    mtime_ns: Option<i64>,
) -> (IndexedNote, Option<VfsError>) {
    let title = note_title(rel);
    let bytes = match vfs.read_file(abs) {
        Ok(bytes) => bytes,
        Err(e) => {
            let note = IndexedNote {
                path: rel.to_string(),
                title,
                frontmatter: Mapping::new(),
                parse_error: Some(UNREAD.into()),
                size,
                mtime_ns: None,
            };
            return (note, read_error(vfs, abs, e));
        }
    };
    let note = read_note_with(&String::from_utf8_lossy(&bytes), split);
    let note = IndexedNote {
        path: rel.to_string(),
        title,
        frontmatter: note.frontmatter,
        parse_error: note.parse_error,
        size,
        mtime_ns,
    };
    (note, None)
}

#[cfg(test)]
#[path = "frontmatter_tests.rs"]
mod tests;
