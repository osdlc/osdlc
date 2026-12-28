use std::rc::Rc;

use vfs_seam::{FixedClock, MemVfs};
use yaml_splice::Value;

use super::*;
use crate::Errors;
#[cfg(all(unix, feature = "native"))]
use crate::Symlinks;
use crate::links::hooks::{mid_apply, mid_sweep};

const V: &str = "/v";

fn root() -> &'static Path {
    Path::new(V)
}

fn put(vfs: &MemVfs, rel: &str, content: &str) {
    vfs.insert(join_rel(root(), rel), content).unwrap();
}

fn vault() -> Rc<MemVfs> {
    let d = MemVfs::new();
    put(
        &d,
        "Notes/a.md",
        "---\ntitle: A\nstatus: draft\n---\nbody\n",
    );
    put(&d, "Notes/b.md", "---\ntitle: B\n---\nbody\n");
    put(&d, "_system/config.md", "---\nx: 1\n---\nbody\n");
    Rc::new(d)
}

fn status(index: &FrontmatterIndex, rel: &str) -> Option<String> {
    index
        .get(rel)?
        .frontmatter
        .get("status")
        .and_then(Value::as_str)
        .map(str::to_string)
}

#[test]
fn the_first_refresh_indexes_every_visible_note() {
    let d = vault();
    let index = FrontmatterIndex::new();
    let stats = index.refresh(&*d, &FixedClock::new(0), root());
    assert_eq!(stats.added, 2, "_system/ is not a content note");
    assert_eq!(stats.unchanged, 0);
    assert_eq!(index.len(), 2);
}

#[test]
fn parsed_frontmatter_is_available_without_re_reading_the_note() {
    let d = vault();
    let index = FrontmatterIndex::new();
    index.refresh(&*d, &FixedClock::new(0), root());
    let note = index.get("Notes/a.md").unwrap();
    assert_eq!(note.title, "a", "title is the basename, not `title: A`");
    assert_eq!(status(&index, "Notes/a.md").as_deref(), Some("draft"));
    assert!(note.parse_error.is_none());
}

#[test]
fn a_second_refresh_reuses_every_parse() {
    let d = vault();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.refresh(&*d, &c, root());
    let stats = index.refresh_now(&*d, &c, root());
    assert_eq!(stats.unchanged, 2);
    assert!(stats.is_empty(), "nothing moved");
    assert_eq!(index.sweeps(), 2);
}

#[test]
fn a_burst_of_refreshes_inside_the_ttl_shares_one_walk() {
    let d = vault();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    assert_eq!(index.refresh(&*d, &c, root()).added, 2);
    for _ in 0..20 {
        c.advance(10);
        let stats = index.refresh(&*d, &c, root());
        assert_eq!(stats.unchanged, 2, "a coalesced walk reports the cache");
        assert!(stats.is_empty());
    }
    assert_eq!(index.sweeps(), 1, "twenty pages cost one walk");
    c.advance(REFRESH_TTL_MS);
    index.refresh(&*d, &c, root());
    assert_eq!(index.sweeps(), 2, "past the TTL it walks");
    assert_eq!(index.refresh_now(&*d, &c, root()).unchanged, 2);
    assert_eq!(index.sweeps(), 3);
}

#[test]
fn one_page_clones_one_page_and_reports_the_whole_index() {
    let d = vault();
    let index = FrontmatterIndex::new();
    index.refresh(&*d, &FixedClock::new(0), root());
    let (window, total) = index.page(0, Some(1));
    assert_eq!(window.len(), 1);
    assert_eq!(total, 2);
    assert_eq!(window[0].path, "Notes/a.md");
    assert_eq!(index.page(1, Some(1)).0[0].path, "Notes/b.md");
    assert!(index.page(99, Some(1)).0.is_empty());
    assert!(Arc::ptr_eq(&window[0], &index.page(0, Some(1)).0[0]));
    assert_eq!(index.all().len(), 2);
}

#[test]
fn a_watched_index_stays_fresh_past_the_short_ttl_until_marked_stale() {
    let d = vault();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.set_watched();
    index.refresh(&*d, &c, root());
    c.advance(600);
    index.refresh(&*d, &c, root());
    assert_eq!(index.sweeps(), 1, "past 500ms, a watched index reuses");
    index.mark_stale();
    index.refresh(&*d, &c, root());
    assert_eq!(index.sweeps(), 2);
}

#[test]
fn mark_stale_during_a_sweep_survives_the_swap() {
    let d = vault();
    let (index, c) = (Arc::new(FrontmatterIndex::new()), FixedClock::new(0));
    index.set_watched();
    index.refresh(&*d, &c, root());

    let (i, dd) = (Arc::clone(&index), Rc::clone(&d));
    mid_sweep(move || {
        dd.rename(&join_rel(root(), "Notes"), &join_rel(root(), "Moved"))
            .unwrap();
        i.mark_stale();
    });
    index.refresh_now(&*d, &c, root());

    index.refresh(&*d, &c, root());
    assert_eq!(
        index.sweeps(),
        3,
        "the stale mark made the next refresh walk"
    );
    assert!(index.get("Notes/a.md").is_none());
    assert!(index.get("Moved/a.md").is_some());
}

#[test]
fn invalidate_during_a_sweep_is_not_undone_by_the_swap() {
    let d = vault();
    let (index, c) = (Arc::new(FrontmatterIndex::new()), FixedClock::new(0));
    index.set_watched();
    index.refresh(&*d, &c, root());

    let (i, dd) = (Arc::clone(&index), Rc::clone(&d));
    mid_sweep(move || {
        put(
            &dd,
            "Notes/a.md",
            "---\ntitle: A\nstatus: shipped\n---\nbody\n",
        );
        i.invalidate("Notes/a.md");
    });
    index.refresh_now(&*d, &c, root());

    index.refresh(&*d, &c, root());
    assert_eq!(status(&index, "Notes/a.md").as_deref(), Some("shipped"));
}

#[test]
fn clear_during_a_sweep_is_not_undone_by_the_swap() {
    let d = vault();
    let (index, c) = (Arc::new(FrontmatterIndex::new()), FixedClock::new(0));
    index.set_watched();
    index.refresh(&*d, &c, root());

    let i = Arc::clone(&index);
    mid_sweep(move || i.clear());
    index.refresh_now(&*d, &c, root());

    assert!(index.is_empty(), "the cleared entries did not come back");
    assert_eq!(index.refresh(&*d, &c, root()).added, 2);
}

#[test]
fn apply_change_during_a_cold_sweep_is_not_lost() {
    let d = vault();
    let (index, c) = (Arc::new(FrontmatterIndex::new()), FixedClock::new(0));
    index.set_watched();

    let (i, dd) = (Arc::clone(&index), Rc::clone(&d));
    mid_sweep(move || {
        put(
            &dd,
            "Notes/a.md",
            "---\ntitle: A\nstatus: NEW-and-longer\n---\nbody\n",
        );
        i.apply_change(&*dd, root(), "Notes/a.md");
    });
    index.refresh(&*d, &c, root());

    index.refresh(&*d, &c, root());
    assert_eq!(
        status(&index, "Notes/a.md").as_deref(),
        Some("NEW-and-longer")
    );
}

#[test]
fn a_walk_dropped_for_an_apply_walks_again() {
    let d = vault();
    let (index, c) = (Arc::new(FrontmatterIndex::new()), FixedClock::new(0));
    index.set_watched();
    index.refresh(&*d, &c, root());

    put(&d, "Notes/mine.md", "---\nstatus: mine\n---\n");
    let (i, dd) = (Arc::clone(&index), Rc::clone(&d));
    mid_sweep(move || {
        put(&dd, "Notes/b.md", "---\nstatus: applied\n---\n");
        i.apply_change(&*dd, root(), "Notes/b.md");
    });
    assert_eq!(index.refresh_now(&*d, &c, root()).added, 1);
    assert_eq!(status(&index, "Notes/mine.md").as_deref(), Some("mine"));
    assert_eq!(status(&index, "Notes/b.md").as_deref(), Some("applied"));
}

#[test]
fn a_walk_that_loses_every_try_to_an_apply_is_not_fresh() {
    let d = vault();
    let (index, c) = (Arc::new(FrontmatterIndex::new()), FixedClock::new(0));
    index.set_watched();
    index.refresh(&*d, &c, root());

    put(&d, "Notes/mine.md", "---\nstatus: mine\n---\n");
    apply_mid_sweep(&index, &d, MAX_TRIES);
    index.refresh_now(&*d, &c, root());
    assert_eq!(index.sweeps(), 1 + u64::from(MAX_TRIES));
    assert!(index.get("Notes/mine.md").is_none());
    // Inside the TTL, yet the next refresh walks.
    assert_eq!(index.refresh(&*d, &c, root()).added, 1);
}

/// Lands an apply in each of the next `times` walks.
fn apply_mid_sweep(index: &Arc<FrontmatterIndex>, d: &Rc<MemVfs>, times: u32) {
    if times == 0 {
        return;
    }
    let (index, d) = (Arc::clone(index), Rc::clone(d));
    mid_sweep(move || {
        index.apply_change(&*d, root(), "Notes/b.md");
        apply_mid_sweep(&index, &d, times - 1);
    });
}

#[test]
fn a_walk_does_not_overwrite_one_that_started_after_it() {
    let d = vault();
    let (index, c) = (Arc::new(FrontmatterIndex::new()), FixedClock::new(0));
    index.set_watched();
    index.refresh(&*d, &c, root());

    let (i, dd) = (Arc::clone(&index), Rc::clone(&d));
    mid_sweep(move || {
        // The slow walk has read the note; this one reads it after the edit.
        put(&dd, "Notes/a.md", "---\nstatus: shipped\n---\n");
        i.refresh_now(&*dd, &FixedClock::new(1), root());
    });
    index.refresh_now(&*d, &c, root());
    assert_eq!(status(&index, "Notes/a.md").as_deref(), Some("shipped"));
}

#[test]
fn a_walk_dropped_for_an_invalidate_or_a_stale_apply_walks_again() {
    for stale in [false, true] {
        let d = vault();
        let (index, c) = (Arc::new(FrontmatterIndex::new()), FixedClock::new(0));
        index.set_watched();
        index.refresh(&*d, &c, root());

        put(&d, "Notes/mine.md", "---\nstatus: mine\n---\n");
        let (i, dd) = (Arc::clone(&index), Rc::clone(&d));
        mid_sweep(move || {
            if stale {
                i.apply_change(&*dd, root(), "Notes/a.md");
                i.mark_stale();
            } else {
                i.invalidate("Notes/a.md");
            }
        });
        index.refresh_now(&*d, &c, root());
        assert_eq!(status(&index, "Notes/mine.md").as_deref(), Some("mine"));
        assert_eq!(status(&index, "Notes/a.md").as_deref(), Some("draft"));
    }
}

#[test]
fn an_apply_does_not_overwrite_a_walk_that_started_after_it() {
    let d = vault();
    let (index, c) = (Arc::new(FrontmatterIndex::new()), FixedClock::new(0));
    index.set_watched();
    index.refresh(&*d, &c, root());

    put(&d, "Notes/a.md", "---\nstatus: applied\n---\n");
    put(&d, "Notes/b.md", "---\nstatus: applied\n---\n");
    let (i, dd) = (Arc::clone(&index), Rc::clone(&d));
    mid_apply(move || {
        // The apply has read the first note; this walk reads it after
        // another edit.
        put(&dd, "Notes/a.md", "---\nstatus: shipped\n---\n");
        i.refresh_now(&*dd, &FixedClock::new(0), root());
    });
    let both = ["Notes/a.md".to_string(), "Notes/b.md".to_string()];
    index.apply_changes(&*d, root(), &both);
    assert_eq!(status(&index, "Notes/a.md").as_deref(), Some("shipped"));
    assert_eq!(status(&index, "Notes/b.md").as_deref(), Some("applied"));
    // Nothing went stale: a refresh inside the TTL does not walk.
    let sweeps = index.sweeps();
    index.refresh(&*d, &c, root());
    assert_eq!(index.sweeps(), sweeps);
}

#[test]
fn an_apply_that_loses_every_try_to_a_walk_lands_and_marks_the_index_stale() {
    fn sweep_mid_apply(index: &Arc<FrontmatterIndex>, d: &Rc<MemVfs>, times: u32) {
        if times == 0 {
            return;
        }
        let (index, d) = (Arc::clone(index), Rc::clone(d));
        mid_apply(move || {
            index.refresh_now(&*d, &FixedClock::new(0), root());
            sweep_mid_apply(&index, &d, times - 1);
        });
    }
    let d = vault();
    let (index, c) = (Arc::new(FrontmatterIndex::new()), FixedClock::new(0));
    index.set_watched();
    index.refresh(&*d, &c, root());

    put(&d, "Notes/a.md", "---\nstatus: shipped\n---\n");
    sweep_mid_apply(&index, &d, MAX_TRIES);
    index.apply_change(&*d, root(), "Notes/a.md");
    assert_eq!(status(&index, "Notes/a.md").as_deref(), Some("shipped"));
    let sweeps = index.sweeps();
    index.refresh(&*d, &c, root());
    assert_eq!(index.sweeps(), sweeps + 1, "stale");
}

#[test]
fn an_apply_installs_what_it_read() {
    let d = vault();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.refresh_now(&*d, &c, root());
    put(
        &d,
        "Notes/a.md",
        "---\ntitle: A\nstatus: first\n---\nbody\n",
    );
    let dd = Rc::clone(&d);
    mid_apply(move || {
        put(
            &dd,
            "Notes/a.md",
            "---\ntitle: A\nstatus: second\n---\nbody\n",
        )
    });
    index.apply_change(&*d, root(), "Notes/a.md");
    assert_eq!(status(&index, "Notes/a.md").as_deref(), Some("first"));
    index.refresh_now(&*d, &c, root());
    assert_eq!(status(&index, "Notes/a.md").as_deref(), Some("second"));
}

#[test]
fn a_vault_switch_always_bypasses_the_ttl() {
    let a = vault();
    let b = MemVfs::new();
    b.insert("/w/Only.md", "---\ntitle: Only\n---\nbody\n")
        .unwrap();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.refresh(&*a, &c, root());
    let stats = index.refresh(&b, &c, Path::new("/w"));
    assert_eq!(stats.added, 1);
    assert_eq!(index.len(), 1);
    assert!(index.get("Notes/a.md").is_none());
}

#[test]
fn a_switch_to_an_empty_corpus_counts_as_a_change() {
    let a = vault();
    a.create_dir_all(Path::new("/w")).unwrap();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.refresh(&*a, &c, root());
    let before = index.changes();
    index.refresh(&*a, &c, Path::new("/w"));
    assert!(index.is_empty());
    assert_eq!(index.changes(), before + 1, "two notes became none");
}

#[test]
fn an_apply_cannot_undo_a_later_apply_with_what_it_read_first() {
    // An atomic save: the note is gone for a moment, then back.
    let d = vault();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.refresh(&*d, &c, root());
    d.remove(&join_rel(root(), "Notes/a.md")).unwrap();
    let later_ran = std::cell::Cell::new(false);
    // Apply A lists the note's folder while the note is gone. Before A
    // acts on that, the note comes back and apply B reads it, unless A
    // already holds the apply lock, in which case B must wait for A.
    let vfs = crate::links::hooks::StatHook::after(&*d, join_rel(root(), "Notes/a.md"), || {
        put(&d, "Notes/a.md", "---\nstatus: back\n---\nbody\n");
        if let Ok(free) = index.apply_lock.try_lock() {
            drop(free);
            index.apply_change(&*d, root(), "Notes/a.md");
            later_ran.set(true);
        }
    });
    index.apply_change(&vfs, root(), "Notes/a.md");
    if !later_ran.get() {
        index.apply_change(&*d, root(), "Notes/a.md");
    }
    assert_eq!(status(&index, "Notes/a.md").as_deref(), Some("back"));
}

#[test]
fn a_reporting_index_keeps_a_note_it_cannot_read_and_names_it() {
    let d = vault();
    let b = join_rel(root(), "Notes/b.md");
    let locked = crate::links::hooks::StatHook::unreadable(&*d, b.clone());
    let walk = |errors| WalkOptions {
        errors,
        ..FrontmatterIndex::default_walk()
    };
    let c = FixedClock::new(0);
    let index = FrontmatterIndex::new().with_walk(walk(Errors::Report));
    index.refresh(&locked, &c, root());
    let note = index.get("Notes/b.md").unwrap();
    assert!(note.parse_error.is_some());
    assert_eq!(note.mtime_ns, None, "never fresh");
    let reported: Vec<PathBuf> = index
        .unreadable()
        .iter()
        .map(|e| e.path().to_path_buf())
        .collect();
    assert_eq!(reported, vec![b.clone()]);
    // Tried again on the next sweep: unchanged while still unreadable, then
    // read and no longer reported.
    let changes = index.changes();
    assert!(index.refresh_now(&locked, &c, root()).is_empty());
    assert_eq!(index.changes(), changes);
    assert_eq!(index.unreadable().len(), 1);
    assert_eq!(index.refresh_now(&*d, &c, root()).updated, 1);
    assert!(index.unreadable().is_empty());
    assert!(index.get("Notes/b.md").unwrap().parse_error.is_none());
    // An apply that cannot read it leaves the report to the next refresh,
    // which walks inside the TTL.
    index.apply_change(&locked, root(), "Notes/b.md");
    assert!(index.unreadable().is_empty());
    index.refresh(&locked, &c, root());
    assert_eq!(index.unreadable()[0].path(), b);
    index.apply_change(&*d, root(), "Notes/b.md");
    index.refresh(&*d, &c, root());
    assert!(index.unreadable().is_empty());

    // Skipped: kept as unreadable, nothing reported. Propagated: fails.
    let skip = FrontmatterIndex::new();
    skip.refresh(&locked, &c, root());
    assert!(skip.get("Notes/b.md").unwrap().parse_error.is_some());
    assert!(skip.unreadable().is_empty());
    let strict = FrontmatterIndex::new().with_walk(walk(Errors::Propagate));
    assert!(strict.try_refresh(&locked, &c, root()).is_err());
    // An apply cannot fail, but it makes the next refresh walk, and fail.
    strict.try_refresh(&*d, &c, root()).unwrap();
    strict.apply_change(&locked, root(), "Notes/b.md");
    assert!(strict.try_refresh(&locked, &c, root()).is_err());
}

#[test]
fn a_note_with_no_modification_time_is_retried_instead_of_cached_forever() {
    let d = vault();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    d.set_modified_ns(&join_rel(root(), "Notes/b.md"), None)
        .unwrap();
    index.refresh(&*d, &c, root());
    let second = index.refresh_now(&*d, &c, root());
    assert_eq!(second.unchanged, 1);
    assert_eq!(
        second.updated, 1,
        "a note that cannot be stamped is retried"
    );
}

#[test]
fn a_changed_note_is_re_parsed_and_a_stale_value_never_survives() {
    let d = vault();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.refresh(&*d, &c, root());
    put(
        &d,
        "Notes/a.md",
        "---\ntitle: A\nstatus: published\n---\nbody\n",
    );
    let stats = index.refresh_now(&*d, &c, root());
    assert_eq!(stats.updated, 1);
    assert_eq!(stats.unchanged, 1);
    assert_eq!(status(&index, "Notes/a.md").as_deref(), Some("published"));
}

#[test]
fn a_deleted_note_leaves_the_index() {
    let d = vault();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.refresh(&*d, &c, root());
    d.remove(&join_rel(root(), "Notes/b.md")).unwrap();
    let stats = index.refresh_now(&*d, &c, root());
    assert_eq!(stats.removed, 1);
    assert_eq!(index.len(), 1);
    assert!(index.get("Notes/b.md").is_none());
}

#[test]
fn a_new_note_is_added_without_disturbing_the_others() {
    let d = vault();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.refresh(&*d, &c, root());
    put(&d, "Notes/c.md", "---\ntitle: C\n---\nbody\n");
    let stats = index.refresh_now(&*d, &c, root());
    assert_eq!(stats.added, 1);
    assert_eq!(stats.unchanged, 2);
}

#[test]
fn invalidate_forces_a_re_parse_of_exactly_one_note() {
    let d = vault();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.refresh(&*d, &c, root());
    let before = index.changes();
    index.invalidate("Notes/a.md");
    assert_eq!(index.changes(), before + 1);
    let stats = index.refresh(&*d, &c, root());
    assert_eq!(stats.added, 1, "the forgotten note comes back as added");
    assert_eq!(stats.unchanged, 1);
}

#[test]
fn apply_change_updates_one_note_without_a_walk_and_keeps_freshness() {
    let d = vault();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.refresh(&*d, &c, root());
    assert_eq!(index.sweeps(), 1);

    put(
        &d,
        "Notes/a.md",
        "---\ntitle: A\nstatus: shipped\n---\nbody\n",
    );
    index.apply_change(&*d, root(), "Notes/a.md");
    assert_eq!(status(&index, "Notes/a.md").as_deref(), Some("shipped"));

    d.remove(&join_rel(root(), "Notes/b.md")).unwrap();
    index.apply_change(&*d, root(), "Notes/b.md");
    assert!(index.get("Notes/b.md").is_none(), "a delete removes");

    assert_eq!(index.sweeps(), 1, "no walk happened");
    assert!(index.refresh(&*d, &c, root()).is_empty());
    assert_eq!(index.sweeps(), 1);
}

#[test]
fn apply_change_ignores_paths_the_index_would_never_walk_and_cold_caches() {
    let d = vault();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.apply_change(&*d, root(), "Notes/a.md");
    assert!(index.is_empty());

    index.refresh(&*d, &c, root());
    index.apply_change(&*d, root(), "_system/config.md");
    assert!(index.get("_system/config.md").is_none());
    index.apply_change(&*d, root(), "Notes/photo.png");
    assert!(index.get("Notes/photo.png").is_none());
}

#[test]
fn excluded_files_are_left_out_of_the_walk_and_the_apply() {
    let d = vault();
    put(
        &d,
        ".obsidian/app.json",
        r#"{"userIgnoreFilters":["Notes/b"]}"#,
    );
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.refresh(&*d, &c, root());
    assert!(index.get("Notes/b.md").is_none());
    put(&d, "Notes/b.md", "---\ntitle: B2\n---\n");
    index.apply_change(&*d, root(), "Notes/b.md");
    assert!(index.get("Notes/b.md").is_none());
}

#[test]
fn clear_forgets_everything() {
    let d = vault();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.refresh(&*d, &c, root());
    let before = index.changes();
    index.clear();
    assert!(index.is_empty());
    assert_eq!(index.changes(), before + 1, "emptied");
    index.clear();
    assert_eq!(index.changes(), before + 1, "already empty");
    assert_eq!(index.refresh(&*d, &c, root()).added, 2);
}

#[test]
fn apply_change_drops_the_old_spelling_of_a_case_only_rename() {
    let d = vault();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.refresh(&*d, &c, root());
    d.rename(
        &join_rel(root(), "Notes/a.md"),
        &join_rel(root(), "Notes/A.md"),
    )
    .unwrap();
    // A case-insensitive file system still stats the old spelling.
    let vfs = crate::links::hooks::StatHook::aliased(
        &*d,
        join_rel(root(), "Notes/a.md"),
        join_rel(root(), "Notes/A.md"),
    );
    index.apply_changes(&vfs, root(), &["Notes/a.md".into(), "Notes/A.md".into()]);
    let paths = || -> Vec<String> {
        let (notes, _) = index.page(0, None);
        notes.iter().map(|n| n.path.clone()).collect()
    };
    let applied = paths();
    index.refresh_now(&vfs, &c, root());
    let swept = paths();
    assert_eq!(swept, ["Notes/A.md", "Notes/b.md"]);
    assert_eq!(applied, swept, "the apply agrees with the sweep");
}

#[test]
fn a_note_spelled_otherwise_than_on_disk_makes_the_next_refresh_walk() {
    let d = vault();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.refresh(&*d, &c, root());
    put(&d, "Notes/a.md", "---\nstatus: done\n---\n");
    let vfs = crate::links::hooks::StatHook::aliased(
        &*d,
        join_rel(root(), "Notes/A.md"),
        join_rel(root(), "Notes/a.md"),
    );
    index.apply_change(&vfs, root(), "Notes/A.md");
    assert!(
        index.get("Notes/A.md").is_none(),
        "not keyed by that spelling"
    );
    // Inside the TTL, yet the refresh walks and reads the edit.
    assert_eq!(index.refresh(&vfs, &c, root()).updated, 1);
    assert_eq!(status(&index, "Notes/a.md").as_deref(), Some("done"));
}

#[test]
fn a_change_to_the_obsidian_folder_makes_the_next_refresh_walk() {
    let d = vault();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.refresh(&*d, &c, root());
    let sweeps = index.sweeps();
    index.refresh(&*d, &c, root());
    assert_eq!(index.sweeps(), sweeps, "fresh");
    index.apply_change(&*d, root(), ".obsidian");
    index.refresh(&*d, &c, root());
    assert_eq!(index.sweeps(), sweeps + 1);
}

#[test]
fn a_failed_walk_is_reported_as_the_index_stands() {
    let d = vault();
    let strict = WalkOptions {
        errors: Errors::Propagate,
        ..FrontmatterIndex::default_walk()
    };
    let (index, c) = (
        FrontmatterIndex::new().with_walk(strict),
        FixedClock::new(0),
    );
    index.refresh(&*d, &c, root());
    d.remove(root()).unwrap();
    let stats = index.refresh_now(&*d, &c, root());
    assert_eq!((stats.unchanged, stats.is_empty()), (2, true));
    // A failed walk is not fresh: `refresh`, inside the TTL, walks again.
    let sweeps = index.sweeps();
    assert_eq!(index.refresh(&*d, &c, root()), stats);
    assert_eq!(index.sweeps(), sweeps + 1, "it walked");
    assert_eq!(index.len(), 2);
}

#[test]
fn a_failed_walk_is_never_fresh_whatever_the_ttl_and_the_clock_do_next() {
    // (watched before the failure, watched after it, the next refresh's time)
    for (before, after, next) in [
        (false, false, 900),
        (false, true, 1_000),
        (true, true, 900),
        (true, true, 1_000),
    ] {
        let d = vault();
        let index = FrontmatterIndex::new().with_walk(WalkOptions {
            errors: Errors::Propagate,
            ..FrontmatterIndex::default_walk()
        });
        let c = FixedClock::new(1_000);
        if before {
            index.set_watched();
        }
        index.try_refresh(&*d, &c, root()).unwrap();
        let gone = MemVfs::new();
        assert!(index.try_refresh_now(&gone, &c, root()).is_err());
        if after {
            index.set_watched();
        }
        let next = FixedClock::new(next);
        assert!(
            index.try_refresh(&gone, &next, root()).is_err(),
            "{before} {after} {next:?}"
        );
        // A walk that succeeds is fresh again.
        index.try_refresh(&*d, &next, root()).unwrap();
        assert!(index.try_refresh(&gone, &next, root()).is_ok());
    }
}

#[test]
fn a_malformed_note_is_indexed_with_a_diagnostic_rather_than_skipped() {
    let d = vault();
    put(&d, "Notes/broken.md", "---\na: [1, 2\nb: }{\n---\nBODY\n");
    let index = FrontmatterIndex::new();
    index.refresh(&*d, &FixedClock::new(0), root());
    let note = index.get("Notes/broken.md").expect("still indexed");
    assert!(note.parse_error.is_some());
    assert!(note.frontmatter.is_empty());
    assert_eq!(index.len(), 3);
}

#[test]
fn the_stamp_keeps_the_nanoseconds() {
    let d = vault();
    let b = join_rel(root(), "Notes/b.md");
    d.set_modified_ns(&b, Some(1_784_508_521_000_015_838))
        .unwrap();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.refresh(&*d, &c, root());
    let note = index.get("Notes/b.md").unwrap();
    assert_eq!(note.mtime_ns, Some(1_784_508_521_000_015_838));
    assert_eq!(note.mtime_ms_f64(), Some(1_784_508_521_000.015_9));

    put(&d, "Notes/b.md", "---\ntitle: Z\n---\nbody\n");
    d.set_modified_ns(&b, Some(1_784_508_521_000_015_839))
        .unwrap();
    assert_eq!(index.refresh_now(&*d, &c, root()).updated, 1);
}

#[test]
fn a_same_size_edit_with_the_same_time_is_the_documented_blind_spot() {
    let d = vault();
    let (index, c) = (FrontmatterIndex::new(), FixedClock::new(0));
    index.refresh(&*d, &c, root());
    let before = index.get("Notes/b.md").unwrap();

    put(&d, "Notes/b.md", "---\ntitle: Z\n---\nbody\n");
    d.set_modified_ns(&join_rel(root(), "Notes/b.md"), before.mtime_ns)
        .unwrap();
    let stats = index.refresh_now(&*d, &c, root());
    assert_eq!(stats.unchanged, 2, "the edit is invisible to (mtime, size)");

    index.invalidate("Notes/b.md");
    index.refresh(&*d, &c, root());
    assert_eq!(
        index
            .get("Notes/b.md")
            .unwrap()
            .frontmatter
            .get("title")
            .and_then(Value::as_str),
        Some("Z")
    );
}

#[test]
fn the_index_is_send_and_sync() {
    fn assert_send_sync<T: Send + Sync>() {}
    assert_send_sync::<FrontmatterIndex>();
}

#[cfg(feature = "native")]
mod native {
    use std::sync::mpsc;
    use std::time::Duration;

    use vfs_seam::{NativeVfs, SystemClock};

    use super::*;

    fn write(dir: &Path, rel: &str, content: &str) {
        let p = dir.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, content).unwrap();
    }

    #[test]
    fn overlapping_applies_for_one_note_install_the_later_parse() {
        let d = tempfile::tempdir().unwrap();
        write(d.path(), "Notes/a.md", "---\nstatus: draft\n---\nbody\n");
        let index = Arc::new(FrontmatterIndex::new());
        index.refresh_now(&NativeVfs, &SystemClock, d.path());
        write(d.path(), "Notes/a.md", "---\nstatus: first\n---\nbody\n");

        let (i, root) = (Arc::clone(&index), d.path().to_path_buf());
        let second = Arc::new(Mutex::new(None));
        let slot = Arc::clone(&second);
        mid_apply(move || {
            let (tx, rx) = mpsc::channel();
            let h = std::thread::spawn(move || {
                write(&root, "Notes/a.md", "---\nstatus: second\n---\nbody\n");
                i.apply_change(&NativeVfs, &root, "Notes/a.md");
                let _ = tx.send(());
            });
            let _ = rx.recv_timeout(Duration::from_millis(500));
            *slot.lock().unwrap() = Some(h);
        });
        index.apply_change(&NativeVfs, d.path(), "Notes/a.md");
        second.lock().unwrap().take().unwrap().join().unwrap();
        assert_eq!(status(&index, "Notes/a.md").as_deref(), Some("second"));
    }

    #[test]
    fn a_later_walk_that_moved_nothing_replaces_an_older_one_installed_meanwhile() {
        let d = tempfile::tempdir().unwrap();
        write(d.path(), "Notes/a.md", "---\nstatus: draft\n---\nbody\n");
        let index = Arc::new(FrontmatterIndex::new());
        index.set_watched();
        index.refresh_now(&NativeVfs, &SystemClock, d.path());

        // The older walk finds the ghost and stops before it installs.
        write(d.path(), "Notes/ghost.md", "boo\n");
        let (walked, has_walked) = mpsc::channel();
        let (go, may_go) = mpsc::channel::<()>();
        let (i, root) = (Arc::clone(&index), d.path().to_path_buf());
        let older = std::thread::spawn(move || {
            mid_sweep(move || {
                walked.send(()).unwrap();
                may_go.recv().unwrap();
            });
            i.refresh_now(&NativeVfs, &SystemClock, &root)
        });
        has_walked.recv().unwrap();

        // The later one starts when the ghost is gone again, so it finds
        // nothing moved, and the older one installs just before it.
        std::fs::remove_file(d.path().join("Notes/ghost.md")).unwrap();
        mid_sweep(move || {
            go.send(()).unwrap();
            assert_eq!(older.join().unwrap().added, 1);
        });
        let before = index.changes();
        index.refresh_now(&NativeVfs, &SystemClock, d.path());
        assert!(index.get("Notes/ghost.md").is_none());
        assert_eq!(index.changes(), before + 2, "the ghost came and went");
    }

    #[test]
    fn an_apply_does_not_overwrite_a_walk_that_started_before_it_and_read_later() {
        let d = tempfile::tempdir().unwrap();
        write(d.path(), "Notes/a.md", "a\n");
        write(d.path(), "Notes/b.md", "b\n");
        let index = Arc::new(FrontmatterIndex::new());
        index.set_watched();
        index.refresh_now(&NativeVfs, &SystemClock, d.path());

        // The walk has started when the apply reads b, and reads it itself
        // only after another edit.
        write(d.path(), "Notes/b.md", "---\nstatus: first\n---\n");
        let held = std::cell::RefCell::new(None);
        let vfs =
            crate::links::hooks::StatHook::after(&NativeVfs, d.path().join("Notes/a.md"), || {
                let (read, has_read) = mpsc::channel();
                let (go, may_go) = mpsc::channel::<()>();
                let (i, root) = (Arc::clone(&index), d.path().to_path_buf());
                let apply = std::thread::spawn(move || {
                    mid_apply(move || {
                        read.send(()).unwrap();
                        may_go.recv().unwrap();
                    });
                    i.apply_change(&NativeVfs, &root, "Notes/b.md");
                });
                has_read.recv().unwrap();
                write(d.path(), "Notes/b.md", "---\nstatus: the second\n---\n");
                *held.borrow_mut() = Some((go, apply));
            });
        index.refresh_now(&vfs, &SystemClock, d.path());
        let (go, apply) = held.borrow_mut().take().unwrap();
        go.send(()).unwrap();
        apply.join().unwrap();
        assert_eq!(status(&index, "Notes/b.md").as_deref(), Some("the second"));
    }

    /// The default walk never reads through a link that leads out, whether a
    /// sweep or an apply meets it, and takes one that leads to a note inside.
    #[cfg(unix)]
    #[test]
    fn a_symlink_out_of_the_corpus_is_not_read() {
        use std::os::unix::fs::symlink;
        let d = tempfile::tempdir().unwrap();
        let v = d.path().join("vault");
        write(d.path(), "private.md", "---\nstatus: secret\n---\n");
        write(&v, "Notes/a.md", "---\nstatus: draft\n---\n");
        let link = v.join("Notes/link.md");
        let point_at = |target: &str| {
            let _ = std::fs::remove_file(&link);
            symlink(target, &link).unwrap();
        };
        let index = FrontmatterIndex::new();
        let seen = || status(&index, "Notes/link.md");

        point_at("../../private.md");
        index.refresh_now(&NativeVfs, &SystemClock, &v);
        assert_eq!((index.len(), seen()), (1, None));

        point_at("a.md");
        index.apply_change(&NativeVfs, &v, "Notes/link.md");
        assert_eq!(seen().as_deref(), Some("draft"));

        // Pointed out again: the cached note goes, by an apply or a sweep.
        point_at("../../private.md");
        index.apply_change(&NativeVfs, &v, "Notes/link.md");
        assert_eq!((index.len(), seen()), (1, None));
        point_at("a.md");
        index.refresh_now(&NativeVfs, &SystemClock, &v);
        assert_eq!(seen().as_deref(), Some("draft"));
        point_at("../../private.md");
        index.refresh_now(&NativeVfs, &SystemClock, &v);
        assert_eq!((index.len(), seen()), (1, None));

        // A link whose target arrives later is taken by the next sweep.
        point_at("later.md");
        index.refresh_now(&NativeVfs, &SystemClock, &v);
        assert_eq!(index.len(), 1);
        write(&v, "Notes/later.md", "---\nstatus: final\n---\n");
        index.refresh_now(&NativeVfs, &SystemClock, &v);
        assert_eq!(seen().as_deref(), Some("final"));
    }

    #[cfg(unix)]
    #[test]
    fn a_dangling_symlink_is_retried_until_its_target_arrives() {
        let d = tempfile::tempdir().unwrap();
        write(d.path(), "Notes/a.md", "---\nstatus: draft\n---\nbody\n");
        std::os::unix::fs::symlink(
            d.path().join("Notes/not-yet-there.md"),
            d.path().join("Notes/dangling.md"),
        )
        .unwrap();
        let index = FrontmatterIndex::new().with_walk(WalkOptions {
            symlinks: Symlinks::List,
            ..FrontmatterIndex::default_walk()
        });
        assert_eq!(index.refresh(&NativeVfs, &SystemClock, d.path()).added, 2);
        // Read again, and still unreadable, so unchanged.
        let second = index.refresh_now(&NativeVfs, &SystemClock, d.path());
        assert_eq!((second.unchanged, second.updated), (2, 0));

        write(
            d.path(),
            "Notes/not-yet-there.md",
            "---\nstatus: final\n---\nbody\n",
        );
        index.refresh_now(&NativeVfs, &SystemClock, d.path());
        assert_eq!(
            status(&index, "Notes/dangling.md").as_deref(),
            Some("final")
        );
    }

    #[cfg(unix)]
    #[test]
    fn an_apply_keeps_a_dangling_symlink_the_walk_lists() {
        let d = tempfile::tempdir().unwrap();
        write(d.path(), "Notes/a.md", "---\nstatus: draft\n---\nbody\n");
        std::os::unix::fs::symlink(
            d.path().join("Notes/not-yet-there.md"),
            d.path().join("Notes/dangling.md"),
        )
        .unwrap();
        let index = FrontmatterIndex::new().with_walk(WalkOptions {
            symlinks: Symlinks::List,
            ..FrontmatterIndex::default_walk()
        });
        index.refresh(&NativeVfs, &SystemClock, d.path());
        assert!(index.get("Notes/dangling.md").is_some());
        index.apply_change(&NativeVfs, d.path(), "Notes/dangling.md");
        let kept = index
            .get("Notes/dangling.md")
            .expect("as the walk lists it");
        assert!(kept.parse_error.is_some());
        assert_eq!(kept.mtime_ns, None, "never fresh, so a sweep retries it");
    }
}

#[test]
fn a_hide_source_applies_a_changed_list_at_the_next_refresh_without_re_parsing() {
    use markdown_vault_fs::HideRules;
    use markdown_vault_fs::walk::{Hide, HideSource};
    use std::sync::{Arc, Mutex};

    let d = vault();
    let list = Arc::new(Mutex::new(Arc::new(HideRules::default())));
    let source = {
        let list = Arc::clone(&list);
        HideSource::new(move || Arc::clone(&list.lock().unwrap()))
    };
    let index = FrontmatterIndex::new().with_walk(WalkOptions {
        hide: Hide::Source(source),
        ..FrontmatterIndex::default_walk()
    });
    let clock = FixedClock::new(0);
    assert_eq!(index.refresh_now(&*d, &clock, root()).added, 2);

    *list.lock().unwrap() = Arc::new(HideRules::parse(&["Notes/b"]).0);
    let stats = index.refresh_now(&*d, &clock, root());
    assert_eq!((stats.removed, stats.updated, stats.added), (1, 0, 0));
    assert_eq!(stats.unchanged, 1, "the note still listed is not re-parsed");
    assert!(index.get("Notes/b.md").is_none());

    *list.lock().unwrap() = Arc::new(HideRules::default());
    let stats = index.refresh_now(&*d, &clock, root());
    assert_eq!((stats.added, stats.unchanged), (1, 1));
    assert!(index.get("Notes/b.md").is_some());
}

#[test]
fn the_frontmatter_index_stays_send_sync_and_unwind_safe() {
    fn ok<T: Send + Sync + std::panic::UnwindSafe + std::panic::RefUnwindSafe>() {}
    ok::<FrontmatterIndex>();
}
