//! History, repository-path, config, write, worktree and submodule verbs,
//! `resolve_git_dirs` and `diff --no-index`, on real git.

use std::fs;
use std::path::{Path, PathBuf};

use typed_git::testing::{GitFixture, MakeGitFixtureOptions, make_git_fixture};
use typed_git::{
    CheckoutIndexOptions, CommonDirSource, ConfigScope, DiffNoIndexOptions, DotGitKind, Git,
    GitFailureKind, GrepOptions, LogOptions, LsFilesOptions, MaintenanceRunOptions, RefSets,
    ReflogOptions, ResolveGitDirsOptions, RestoreOptions, RevSelection, RevertOptions,
    RmCachedOptions, StatusChange, StatusReportOptions, SubmoduleSyncOptions, UntrackedFiles,
    WorktreeAddOptions, WorktreePruneOptions, resolve_git_dirs,
};

fn repo() -> GitFixture {
    make_git_fixture(&MakeGitFixtureOptions::new()).unwrap()
}

fn write(dir: &Path, path: &str, text: &str) {
    let path = dir.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn real(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap()
}

// ── history ─────────────────────────────────────────────────────────────────

#[test]
fn log_oneline_rev_list_count_and_a_patch_log() {
    let fx = repo();
    let git = fx.git();
    let first = fx.commit("one", &[("a.md", "a\n")]).unwrap();
    fx.commit("two", &[("a.md", "b\n")]).unwrap();
    let lines = git.log_oneline(&LogOptions::new()).unwrap();
    assert_eq!(lines.len(), 2);
    assert!(lines[0].ends_with(" two") && lines[1].ends_with(" one"));
    assert!(first.starts_with(lines[1].split(' ').next().unwrap()));

    assert_eq!(
        git.rev_list_count(&RevSelection::new().rev("HEAD"))
            .unwrap(),
        2
    );
    assert_eq!(
        git.rev_list_count(&RevSelection::new().range(format!("{first}..HEAD")))
            .unwrap(),
        1
    );
    assert_eq!(
        git.rev_list_count(&RevSelection::new()).unwrap_err().kind(),
        GitFailureKind::Refused
    );
    // What no remote has: `rev-list --count HEAD --branches --not --remotes`.
    git.raw_checked(["update-ref", "refs/remotes/origin/main", "HEAD~1"])
        .unwrap();
    let unpushed = RevSelection::new()
        .rev("HEAD")
        .ref_sets(RefSets::new().all_branches())
        .not_ref_sets(RefSets::new().all_remotes());
    assert_eq!(git.rev_list_count(&unpushed).unwrap(), 1);
    // A pattern with no glob character is a prefix: `main` reads
    // `refs/heads/main/*`.
    assert_eq!(
        git.rev_list_count(&RevSelection::new().ref_sets(RefSets::new().branches_matching("main")))
            .unwrap(),
        0
    );
    assert_eq!(
        git.rev_list_count(&RevSelection::new().ref_sets(RefSets::new().branches_matching("m*")))
            .unwrap(),
        2
    );

    let patch = git
        .log(
            &LogOptions::new()
                .rev("HEAD")
                .max_count(1)
                .format("%s")
                .patch(true)
                .context(0),
        )
        .unwrap();
    assert!(patch.starts_with("two\n"), "{patch}");
    assert!(patch.contains("-a\n+b\n"), "{patch}");
}

#[test]
fn a_branch_named_like_a_folder_is_read_as_the_branch_by_every_rev_verb() {
    let fx = repo();
    let git = fx.git();
    fx.commit("one", &[("docs/a.md", "a\n")]).unwrap();
    git.raw_checked(["branch", "docs"]).unwrap();
    fx.commit("two", &[("docs/a.md", "b\n")]).unwrap();
    // Without `--`, git stops on "ambiguous argument 'docs'".
    assert_ne!(git.raw(["log", "--format=%s", "docs"]).exit_code(), Some(0));
    assert_eq!(
        git.log_oneline(&LogOptions::new().rev("docs"))
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        git.rev_list_count(&RevSelection::new().rev("docs"))
            .unwrap(),
        1
    );
    assert_eq!(
        git.show_at_rev("docs", "docs/a.md").unwrap().as_deref(),
        Some("a\n")
    );
    assert_eq!(
        git.grep("a", &GrepOptions::new().rev("docs")).unwrap(),
        ["docs:docs/a.md:a"]
    );
}

/// A folder `HEAD:docs` holding `a.md` makes the bare `HEAD:docs/a.md` both
/// a revision and a file name; `show` refuses it without `--`. Windows
/// allows no `:` in a file name.
#[cfg(unix)]
#[test]
fn show_at_rev_reads_a_path_spelled_like_its_object_name_as_the_object() {
    let fx = repo();
    let git = fx.git();
    fx.commit("one", &[("docs/a.md", "one\n")]).unwrap();
    write(fx.dir(), "HEAD:docs/a.md", "not the blob\n");
    let bare = git.raw(["show", "HEAD:docs/a.md"]);
    assert_eq!(bare.exit_code(), Some(128));
    assert!(bare.stderr_lossy().contains("both revision and filename"));
    assert_eq!(
        git.show_at_rev("HEAD", "docs/a.md").unwrap().as_deref(),
        Some("one\n")
    );
    assert_eq!(
        git.show_at_rev_checked("HEAD", "docs/a.md").unwrap(),
        "one\n"
    );
}

#[test]
fn reflog_merge_base_independent_and_octopus() {
    let fx = repo();
    let git = fx.git();
    let base = fx.commit("base", &[("a.md", "a\n")]).unwrap();
    git.raw_checked(["branch", "left"]).unwrap();
    git.raw_checked(["branch", "right"]).unwrap();
    let main = fx.commit("main", &[("m.md", "m\n")]).unwrap();
    git.raw_checked(["checkout", "-q", "left"]).unwrap();
    let left = fx.commit("left", &[("l.md", "l\n")]).unwrap();
    git.raw_checked(["checkout", "-q", "right"]).unwrap();
    let right = fx.commit("right", &[("r.md", "r\n")]).unwrap();

    let mut tips = git
        .merge_base_independent(&["main", "left", "right", &base])
        .unwrap();
    tips.sort();
    let mut want = vec![main, left, right.clone()];
    want.sort();
    assert_eq!(tips, want);
    assert_eq!(
        git.merge_base_octopus(&["main", "left", "right"]).unwrap(),
        Some(base.clone())
    );
    assert_eq!(
        git.merge_base_octopus(&["main"]).unwrap_err().kind(),
        GitFailureKind::Refused
    );
    assert_eq!(
        git.merge_base_independent(&[]).unwrap_err().kind(),
        GitFailureKind::Refused
    );

    let entries = git
        .reflog("HEAD", &ReflogOptions::new().max_count(2))
        .unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].sha, right);
    assert_eq!(entries[0].selector, "HEAD@{0}");
    assert!(entries[1].message.starts_with("checkout:"), "{entries:?}");
}

// ── repository paths and config ─────────────────────────────────────────────

#[test]
fn git_path_and_git_paths_follow_a_linked_worktree() {
    let fx = repo();
    let git = fx.git();
    fx.commit("one", &[("a.md", "a\n")]).unwrap();
    assert_eq!(
        real(&git.git_path("info").unwrap()),
        real(&fx.dir().join(".git/info"))
    );
    let parent = tempfile::tempdir().unwrap();
    let wt = parent.path().join("wt");
    git.worktree_add(&wt, &WorktreeAddOptions::new().detach(true))
        .unwrap();
    let at = typed_git::Git::new(&wt);
    let paths = at.git_paths(&["HEAD", "config"]).unwrap();
    // HEAD is the worktree's own; the config is the common one.
    assert!(paths[0].starts_with(real(&fx.dir().join(".git/worktrees"))));
    assert_eq!(real(&paths[1]), real(&fx.dir().join(".git/config")));
    assert_eq!(
        at.git_paths(&[]).unwrap_err().kind(),
        GitFailureKind::Refused
    );
}

#[test]
fn config_add_get_regexp_and_unset_all() {
    let fx = repo();
    let git = fx.git();
    git.config_add("remote.origin.fetch", "+refs/a/*:refs/a/*", None)
        .unwrap();
    git.config_add("remote.origin.fetch", "+refs/b/*:refs/b/*", None)
        .unwrap();
    let entries = git
        .config_get_regexp("^remote\\.origin\\.", Some(ConfigScope::Local))
        .unwrap();
    let values: Vec<_> = entries.iter().map(|e| e.value.as_deref()).collect();
    assert_eq!(
        values,
        [Some("+refs/a/*:refs/a/*"), Some("+refs/b/*:refs/b/*")]
    );
    assert_eq!(entries[0].key, "remote.origin.fetch");
    assert!(
        git.config_get_regexp("^nothing\\.", None)
            .unwrap()
            .is_empty()
    );
    assert!(git.config_unset_all("remote.origin.fetch", None).unwrap());
    assert!(!git.config_unset_all("remote.origin.fetch", None).unwrap());
}

// ── writes ──────────────────────────────────────────────────────────────────

#[test]
fn revert_commits_and_revert_abort_clears_a_conflict() {
    let fx = repo();
    let git = fx.git();
    fx.commit("one", &[("a.md", "a\n")]).unwrap();
    let two = fx.commit("two", &[("a.md", "b\n")]).unwrap();
    git.revert(&two, &RevertOptions::new()).unwrap();
    assert_eq!(fs::read_to_string(fx.dir().join("a.md")).unwrap(), "a\n");
    assert_eq!(
        git.log_subject("HEAD").unwrap().as_deref(),
        Some("Revert \"two\"")
    );

    fx.commit("three", &[("a.md", "c\n")]).unwrap();
    let err = git.revert(&two, &RevertOptions::new()).unwrap_err();
    assert_eq!(err.kind(), GitFailureKind::Exit);
    assert!(fx.dir().join(".git/REVERT_HEAD").exists());
    git.revert_abort().unwrap();
    assert!(!fx.dir().join(".git/REVERT_HEAD").exists());
    assert_eq!(fs::read_to_string(fx.dir().join("a.md")).unwrap(), "c\n");
}

#[test]
fn maintenance_run_runs_a_named_task() {
    let fx = repo();
    fx.commit("one", &[("a.md", "a\n")]).unwrap();
    fx.git()
        .maintenance_run(
            &MaintenanceRunOptions::new()
                .tasks(["pack-refs"])
                .quiet(true),
        )
        .unwrap();
    assert!(fx.dir().join(".git/packed-refs").exists());
}

#[test]
fn rm_cached_restore_and_checkout_index() {
    let fx = repo();
    let git = fx.git();
    fx.commit("one", &[("a.md", "a\n"), ("d/b.md", "b\n")])
        .unwrap();
    git.rm_cached(&["d"], &RmCachedOptions::new().recursive(true).quiet(true))
        .unwrap();
    assert_eq!(
        git.ls_files(&LsFilesOptions::new().cached(true)).unwrap(),
        ["a.md"]
    );
    // `with_tree` also lists what HEAD has.
    assert_eq!(
        git.ls_files(&LsFilesOptions::new().with_tree("HEAD").paths(["d"]))
            .unwrap(),
        ["d/b.md"]
    );
    git.restore(
        &["d/b.md"],
        &RestoreOptions::new().source("HEAD").staged(true),
    )
    .unwrap();
    assert_eq!(
        git.ls_files(&LsFilesOptions::new().cached(true)).unwrap(),
        ["a.md", "d/b.md"]
    );

    write(fx.dir(), "a.md", "changed\n");
    git.restore(&["a.md"], &RestoreOptions::new().worktree(true))
        .unwrap();
    assert_eq!(fs::read_to_string(fx.dir().join("a.md")).unwrap(), "a\n");

    let out = tempfile::tempdir().unwrap();
    let prefix = format!("{}/", out.path().display());
    git.checkout_index(&[], &CheckoutIndexOptions::new().all(true).prefix(&prefix))
        .unwrap();
    assert_eq!(
        fs::read_to_string(out.path().join("d/b.md")).unwrap(),
        "b\n"
    );
    for err in [
        git.checkout_index(&[], &CheckoutIndexOptions::new())
            .unwrap_err(),
        git.checkout_index(&["a.md"], &CheckoutIndexOptions::new().all(true))
            .unwrap_err(),
        git.restore(&[], &RestoreOptions::new()).unwrap_err(),
        git.rm_cached(&[], &RmCachedOptions::new()).unwrap_err(),
    ] {
        assert_eq!(err.kind(), GitFailureKind::Refused);
    }
}

#[test]
fn status_report_lists_ignored_files_and_a_rename_score() {
    let fx = repo();
    let git = fx.git();
    fx.commit(
        "one",
        &[(".gitignore", "*.log\n"), ("old.md", "same text\n")],
    )
    .unwrap();
    write(fx.dir(), "x.log", "l\n");
    git.raw_checked(["mv", "old.md", "new.md"]).unwrap();
    let report = git
        .status_report(&StatusReportOptions::new().ignored(true))
        .unwrap();
    let row = |p: &str| report.entries.iter().find(|e| e.path == p).unwrap();
    assert!(row("x.log").ignored);
    assert_eq!(row("new.md").staged, Some(StatusChange::Renamed));
    assert_eq!(row("new.md").score, Some(100));
    let plain = git
        .status_report(
            &StatusReportOptions::new()
                .no_renames(true)
                .untracked_files(UntrackedFiles::No),
        )
        .unwrap();
    assert!(plain.entries.iter().all(|e| !e.ignored && e.from.is_none()));
}

// ── worktrees and submodules ────────────────────────────────────────────────

#[test]
fn worktree_lock_and_a_dry_run_prune_report() {
    let fx = repo();
    let git = fx.git();
    fx.commit("one", &[("a.md", "a\n")]).unwrap();
    let parent = tempfile::tempdir().unwrap();
    let kept = parent.path().join("kept");
    let gone = parent.path().join("gone");
    for wt in [&kept, &gone] {
        git.worktree_add(wt, &WorktreeAddOptions::new().detach(true))
            .unwrap();
    }
    git.worktree_lock(&kept, Some("on a disk")).unwrap();
    let listed = git.worktrees().unwrap();
    let locked = listed
        .iter()
        .find(|w| real(&w.path) == real(&kept))
        .unwrap();
    assert!(locked.locked);
    assert_eq!(locked.lock_reason.as_deref(), Some("on a disk"));

    fs::remove_dir_all(&gone).unwrap();
    fs::remove_dir_all(&kept).unwrap();
    let would = git
        .worktree_prune(&WorktreePruneOptions::new().dry_run(true))
        .unwrap();
    // The locked one is kept even with its folder gone.
    assert_eq!(would.len(), 1, "{would:?}");
    assert_eq!(would[0].name, "gone");
    assert!(!would[0].reason.is_empty());
    // git prints nothing else, so the strict reading agrees.
    let strict = git
        .worktree_prune(&WorktreePruneOptions::new().dry_run(true).strict(true))
        .unwrap();
    assert_eq!(strict, would);
    assert_eq!(git.worktrees().unwrap().len(), 3);
    let pruned = git.worktree_prune(&WorktreePruneOptions::new()).unwrap();
    assert_eq!(pruned, would);
    assert_eq!(git.worktrees().unwrap().len(), 2);
}

#[test]
fn worktree_create_reads_a_relative_base_from_the_client_and_refuses_a_path_id() {
    let fx = repo();
    fx.commit("one", &[("a.md", "a\n")]).unwrap();
    let git = fx.git();
    let wt = git
        .worktree_create("nested/base", "job", "job", None)
        .unwrap();
    assert_eq!(wt, fx.dir().join("nested/base/job"));
    // Relative paths are read from the client's directory too.
    assert!(git.worktree_is_healthy("nested/base/job").unwrap());
    git.worktree_discard("nested/base/job").unwrap();
    assert!(!wt.exists());
    let err = git
        .worktree_create("nested", "job", "../escape", None)
        .unwrap_err();
    assert_eq!(err.kind(), GitFailureKind::Refused);
}

#[test]
fn submodule_sync_copies_a_changed_url_into_the_config() {
    let sub = repo();
    sub.commit("sub", &[("s.md", "s\n")]).unwrap();
    let top = repo();
    top.commit("top", &[("t.md", "t\n")]).unwrap();
    let git = top.git();
    let url = sub.dir().display().to_string();
    git.raw_checked([
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        "-q",
        &url,
        "sub",
    ])
    .unwrap();
    git.raw_checked([
        "config",
        "-f",
        ".gitmodules",
        "submodule.sub.url",
        "/elsewhere",
    ])
    .unwrap();
    git.submodule_sync(&SubmoduleSyncOptions::new().quiet(true))
        .unwrap();
    assert_eq!(
        git.config_get("submodule.sub.url", None)
            .unwrap()
            .as_deref(),
        Some("/elsewhere")
    );
}

// ── resolve_git_dirs ────────────────────────────────────────────────────────

#[test]
fn resolve_git_dirs_on_a_main_checkout_and_a_linked_worktree() {
    let fx = repo();
    fx.commit("one", &[("a.md", "a\n")]).unwrap();
    let opts = ResolveGitDirsOptions::new();
    let main = resolve_git_dirs(fx.dir(), &opts).unwrap().unwrap();
    assert_eq!(main.dot_git_kind, DotGitKind::Directory);
    assert_eq!(main.common_dir_source, CommonDirSource::Itself);
    assert!(!main.linked);
    assert_eq!(main.main_checkout.as_deref(), Some(fx.dir()));

    let parent = tempfile::tempdir().unwrap();
    let wt = parent.path().join("wt");
    fx.git()
        .worktree_add(&wt, &WorktreeAddOptions::new().detach(true))
        .unwrap();
    let linked = resolve_git_dirs(&wt, &opts).unwrap().unwrap();
    assert_eq!(linked.dot_git_kind, DotGitKind::File);
    assert_eq!(linked.common_dir_source, CommonDirSource::Commondir);
    assert!(linked.linked && linked.git_dir_exists);
    assert_eq!(linked.back_link_matches, Some(true));
    assert_eq!(
        real(&linked.git_dir),
        real(&typed_git::Git::new(&wt).git_dir().unwrap().unwrap())
    );
    assert_eq!(real(&linked.common_dir), real(&fx.dir().join(".git")));

    // A copy of the folder: the record still points at the original.
    let copy = parent.path().join("copy");
    fs::create_dir_all(&copy).unwrap();
    fs::copy(wt.join(".git"), copy.join(".git")).unwrap();
    let copied = resolve_git_dirs(&copy, &opts).unwrap().unwrap();
    assert_eq!(copied.back_link_matches, Some(false));

    // A pruned record: the common directory is inferred from the path.
    fs::remove_dir_all(&linked.git_dir).unwrap();
    let pruned = resolve_git_dirs(&wt, &opts).unwrap().unwrap();
    assert!(!pruned.git_dir_exists);
    assert_eq!(pruned.common_dir_source, CommonDirSource::Inferred);
    assert_eq!(pruned.back_link, None);

    let empty = tempfile::tempdir().unwrap();
    assert_eq!(resolve_git_dirs(empty.path(), &opts).unwrap(), None);
}

// ── diff --no-index ─────────────────────────────────────────────────────────

#[test]
fn diff_no_index_between_two_paths_with_no_repository() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), "x", "a\nb\n");
    write(dir.path(), "y", "a\nc\n");
    write(dir.path(), "z", "a\nb\n");
    write(dir.path(), "d1/f", "a\nb\n");
    write(dir.path(), "d2/f", "a\nc\n");
    let git = Git::new(dir.path());
    // No repository here or above.
    assert_eq!(git.raw(["rev-parse", "--git-dir"]).exit_code(), Some(128));
    let opts = DiffNoIndexOptions::new();

    assert_eq!(git.diff_no_index("x", "z", &opts).unwrap(), "");
    let patch = git.diff_no_index("x", "y", &opts).unwrap();
    assert!(patch.contains("diff --git a/x b/y\n"), "{patch}");
    assert!(patch.contains("@@ -1,2 +1,2 @@\n a\n-b\n+c\n"), "{patch}");
    let tight = git
        .diff_no_index("x", "y", &DiffNoIndexOptions::new().context(0))
        .unwrap();
    assert!(tight.contains("@@ -2 +2 @@ a\n-b\n+c\n"), "{tight}");
    assert_eq!(
        git.diff_no_index("x", "y", &DiffNoIndexOptions::new().numstat(true))
            .unwrap(),
        "1\t1\tx => y\n"
    );
    assert!(
        git.diff_no_index("x", "y", &DiffNoIndexOptions::new().stat(true))
            .unwrap()
            .contains("1 file changed")
    );
    assert!(
        git.diff_no_index("d1", "d2", &opts)
            .unwrap()
            .contains("diff --git a/d1/f b/d2/f\n")
    );
    assert_eq!(
        git.diff_no_index("x", "missing", &opts).unwrap_err().kind(),
        GitFailureKind::Exit
    );
}

#[test]
fn diff_no_index_inside_a_repository_keeps_the_pinned_flags() {
    let fx = repo();
    let git = fx.git();
    fx.commit("one", &[("a.md", "a\n")]).unwrap();
    git.raw_checked(["config", "diff.noprefix", "true"])
        .unwrap();
    let outside = tempfile::tempdir().unwrap();
    write(outside.path(), "b.md", "b\n");
    let patch = git
        .diff_no_index(
            "a.md",
            outside.path().join("b.md"),
            &DiffNoIndexOptions::new(),
        )
        .unwrap();
    assert!(patch.contains("--- a/a.md\n"), "{patch}");
    assert!(patch.contains("@@ -1 +1 @@\n-a\n+b\n"), "{patch}");
}
