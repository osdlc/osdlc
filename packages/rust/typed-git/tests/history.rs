//! The diff, log and history verbs on real git, in throwaway repositories.

use std::fs;
use std::path::{Path, PathBuf};

use typed_git::testing::{GitFixture, MakeGitFixtureOptions, make_git_fixture};
use typed_git::{
    AheadBehind, CallOptions, DiffCheckOptions, DiffEntryKind, DiffIgnoreSubmodules,
    DiffNameOnlyOptions, DiffNameStatusOptions, DiffStatOptions, DiffTextOptions, DiffTreeOptions,
    Git, GitFailureKind, GrepOptions, LogOptions, RefSets, SoftResult,
};

fn repo() -> GitFixture {
    make_git_fixture(&MakeGitFixtureOptions::new()).unwrap()
}

fn config(fx: &GitFixture, key: &str, value: &str) {
    fx.git().raw_checked(["config", key, value]).unwrap();
}

fn write(fx: &GitFixture, path: &str, text: &str) {
    let path = fx.dir().join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn outside() -> (tempfile::TempDir, Git) {
    let dir = tempfile::tempdir().unwrap();
    let git = Git::new(dir.path());
    (dir, git)
}

/// `(status, path, from)` rows, for comparing.
fn rows(entries: &[typed_git::DiffEntry]) -> Vec<(String, String, Option<String>)> {
    entries
        .iter()
        .map(|e| {
            (
                e.status.clone(),
                e.path.to_string_lossy().into_owned(),
                e.from.as_deref().map(|p| p.to_string_lossy().into_owned()),
            )
        })
        .collect()
}

fn row(status: &str, path: &str, from: Option<&str>) -> (String, String, Option<String>) {
    (status.into(), path.into(), from.map(Into::into))
}

/// The `@@` lines of a patch.
fn hunks(text: &str) -> Vec<&str> {
    text.lines().filter(|l| l.starts_with("@@")).collect()
}

fn twelve_lines() -> String {
    (1..=12).map(|i| format!("{i}\n")).collect()
}

fn apply_check(git: &Git, args: &[&str], patch: &str) {
    let mut argv = vec!["apply"];
    argv.extend_from_slice(args);
    argv.push("--check");
    git.with_call(&CallOptions::new().input(patch.as_bytes().to_vec()))
        .raw_checked(argv)
        .unwrap();
}

#[test]
fn diff_text_and_diff_added_file_follow_the_failure_contract() {
    let fx = repo();
    fx.commit("first", &[("a.md", "one\n")]).unwrap();
    let git = fx.git();
    assert_eq!(git.diff_text(None, &DiffTextOptions::new()).unwrap(), "");
    write(&fx, "a.md", "two\n");
    assert!(
        git.diff_text(Some("HEAD"), &DiffTextOptions::new())
            .unwrap()
            .contains("+two")
    );
    let bad = git
        .diff_text(Some("does-not-exist"), &DiffTextOptions::new())
        .unwrap_err();
    assert_eq!(bad.exit_code(), Some(128));
    let (_dir, out) = outside();
    assert_eq!(
        out.diff_text(None, &DiffTextOptions::new())
            .unwrap_err()
            .exit_code(),
        Some(129)
    );

    write(&fx, "new.md", "hello\n");
    write(&fx, "empty.md", "");
    assert!(
        git.diff_added_file("new.md", None)
            .unwrap()
            .contains("+hello")
    );
    // An empty file is still a real diff, not a failure.
    assert!(
        git.diff_added_file("empty.md", None)
            .unwrap()
            .contains("new file mode")
    );
    assert!(git.diff_added_file("missing.md", None).is_err());
}

/// A repository with `a.md` modified and `new.md` untracked, under `settings`.
fn changed_under(settings: &[(&str, &str)]) -> GitFixture {
    let fx = repo();
    fx.commit(
        "first",
        &[("a.md", "one\n"), (".gitattributes", "*.md diff=upper\n")],
    )
    .unwrap();
    for (key, value) in settings {
        config(&fx, key, value);
    }
    write(&fx, "a.md", "two\n");
    write(&fx, "new.md", "fresh\n");
    fx
}

#[test]
fn no_escape_codes_under_color_ui_always() {
    let fx = changed_under(&[("color.ui", "always"), ("color.diff", "always")]);
    let text = fx.git().diff_text(None, &DiffTextOptions::new()).unwrap();
    assert!(text.contains("+two") && !text.contains('\u{1b}'));
    let added = fx.git().diff_added_file("new.md", None).unwrap();
    assert!(added.contains("+fresh") && !added.contains('\u{1b}'));
}

#[test]
fn the_a_and_b_prefixes_stay_under_the_prefix_settings() {
    for settings in [
        &[("diff.noprefix", "true")][..],
        &[("diff.mnemonicPrefix", "true")][..],
        &[("diff.srcPrefix", "x/"), ("diff.dstPrefix", "y/")][..],
    ] {
        let fx = changed_under(settings);
        let text = fx.git().diff_text(None, &DiffTextOptions::new()).unwrap();
        assert!(text.starts_with("diff --git a/a.md b/a.md\n"), "{text}");
        let added = fx.git().diff_added_file("new.md", None).unwrap();
        assert!(
            added.starts_with("diff --git a/new.md b/new.md\n"),
            "{added}"
        );
    }
}

// Both settings are shell command lines, which git runs through `sh`.
#[cfg(unix)]
#[test]
fn an_external_diff_tool_and_a_textconv_driver_are_not_run() {
    for settings in [
        ("diff.external", "echo EXTERNAL"),
        ("diff.upper.command", "echo EXTERNAL"),
        ("diff.upper.textconv", "tr a-z A-Z <"),
    ] {
        let fx = changed_under(&[settings]);
        let text = fx.git().diff_text(None, &DiffTextOptions::new()).unwrap();
        assert!(text.starts_with("diff --git a/a.md b/a.md\n"), "{text}");
        assert!(text.contains("-one\n+two\n"), "{text}");
        let added = fx.git().diff_added_file("new.md", None).unwrap();
        assert!(added.contains("+fresh\n"), "{added}");
    }
}

#[test]
fn diff_relative_does_not_cut_the_result_to_a_cwd_below_the_root() {
    let fx = repo();
    fx.commit("first", &[("sub/in.md", "in\n"), ("top.md", "top\n")])
        .unwrap();
    config(&fx, "diff.relative", "true");
    write(&fx, "sub/in.md", "in2\n");
    write(&fx, "top.md", "top2\n");
    let below = fx.git().at(fx.dir().join("sub"));
    assert_eq!(
        rows(
            &below
                .diff_name_status(&DiffNameStatusOptions::new())
                .unwrap()
        ),
        [row("M", "sub/in.md", None), row("M", "top.md", None)]
    );
    let text = below.diff_text(None, &DiffTextOptions::new()).unwrap();
    assert!(text.contains("diff --git a/sub/in.md b/sub/in.md\n"));
    assert!(text.contains("diff --git a/top.md b/top.md\n"));
}

#[test]
fn context_is_pinned_whatever_diff_context_says() {
    let fx = repo();
    let before = twelve_lines();
    fx.commit("first", &[("a.md", &before)]).unwrap();
    config(&fx, "diff.context", "0");
    write(&fx, "a.md", &before.replace("6\n", ""));
    let text = fx.git().diff_text(None, &DiffTextOptions::new()).unwrap();
    assert!(text.contains("\n@@ -3,7 +3,6 @@\n"), "{text}");
    // `git apply` refuses a hunk with no context lines.
    write(&fx, "a.md", &before);
    apply_check(fx.git(), &[], &text);

    config(&fx, "diff.context", "8");
    write(&fx, "a.md", &before.replace("6\n", ""));
    write(&fx, "new.md", "x\ny\n");
    let git = fx.git();
    let at = |n| {
        git.diff_text(None, &DiffTextOptions::new().context(n))
            .unwrap()
    };
    assert!(at(0).contains("\n@@ -6 +5,0 @@\n"));
    assert!(at(1).contains("\n@@ -5,3 +5,2 @@\n"));
    // A diff from /dev/null has no context lines, so context changes nothing.
    assert_eq!(
        git.diff_added_file("new.md", Some(0)).unwrap(),
        git.diff_added_file("new.md", None).unwrap()
    );
}

#[test]
fn a_submodule_change_is_a_subproject_commit_patch_under_diff_submodule_log() {
    let fx = repo();
    fx.commit("first", &[("a.md", "one\n")]).unwrap();
    let sub = make_git_fixture(&MakeGitFixtureOptions::new().dir(fx.dir().join("sub"))).unwrap();
    let before = sub.commit("in sub", &[("f.md", "f\n")]).unwrap();
    fx.commit("add sub", &[]).unwrap();
    let after = sub.commit("more in sub", &[("f.md", "f2\n")]).unwrap();
    fx.git().raw_checked(["add", "sub"]).unwrap();
    config(&fx, "diff.submodule", "log");

    let text = fx
        .git()
        .diff_text(None, &DiffTextOptions::new().staged(true))
        .unwrap();
    assert!(text.starts_with("diff --git a/sub b/sub\n"), "{text}");
    assert!(text.contains(&format!(
        "\n-Subproject commit {before}\n+Subproject commit {after}\n"
    )));
    fx.git()
        .raw_checked(["reset", "--quiet", "HEAD", "--", "sub"])
        .unwrap();
    apply_check(fx.git(), &["--cached"], &text);

    // diff_name_status pins whether a submodule counts.
    let listed = DiffNameStatusOptions::new().ignore_submodules(DiffIgnoreSubmodules::None);
    let hidden = DiffNameStatusOptions::new().ignore_submodules(DiffIgnoreSubmodules::All);
    config(&fx, "diff.ignoreSubmodules", "all");
    assert_eq!(
        rows(&fx.git().diff_name_status(&listed).unwrap()),
        [row("M", "sub", None)]
    );
    config(&fx, "diff.ignoreSubmodules", "none");
    assert!(fx.git().diff_name_status(&hidden).unwrap().is_empty());
}

#[test]
fn find_renames_reads_a_move_as_a_rename_under_diff_renames_false() {
    let fx = repo();
    let body: String = (0..10).map(|i| format!("line {i}\n")).collect();
    fx.commit("first", &[("old.md", &body)]).unwrap();
    config(&fx, "diff.renames", "false");
    fx.git().raw_checked(["mv", "old.md", "moved.md"]).unwrap();
    let git = fx.git();

    let plain = git
        .diff_text(None, &DiffTextOptions::new().staged(true))
        .unwrap();
    assert!(plain.contains("deleted file mode") && !plain.contains("rename from"));
    let renamed = git
        .diff_text(
            None,
            &DiffTextOptions::new().staged(true).find_renames(true),
        )
        .unwrap();
    assert!(renamed.contains("rename from old.md\nrename to moved.md"));
    assert!(!renamed.contains("deleted file mode"));

    let cached = DiffNameStatusOptions::new().cached(true);
    assert_eq!(
        rows(
            &git.diff_name_status(&cached.clone().no_renames(true))
                .unwrap()
        ),
        [row("A", "moved.md", None), row("D", "old.md", None)]
    );
    // Renames are found by default, whatever `diff.renames` says.
    let pinned = git.diff_name_status(&cached.clone()).unwrap();
    assert_eq!(rows(&pinned), [row("R100", "moved.md", Some("old.md"))]);
    assert_eq!(pinned[0].kind(), DiffEntryKind::Renamed);
    assert_eq!(pinned[0].score(), Some(100));
    config(&fx, "diff.renames", "true");
    assert_eq!(
        git.diff_name_status(&cached.no_renames(true))
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn find_renames_reads_a_copy_as_a_plain_add_under_diff_renames_copies() {
    let fx = repo();
    let body: String = (0..10).map(|i| format!("line {i}\n")).collect();
    fx.commit("first", &[("old.md", &body)]).unwrap();
    config(&fx, "diff.renames", "copies");
    // Without --find-copies-harder git takes a copy's source only from a
    // changed file, so change old.md as well.
    write(&fx, "old.md", &format!("{body}more\n"));
    write(&fx, "copy.md", &body);
    fx.git().raw_checked(["add", "."]).unwrap();
    let git = fx.git();
    let plain = git
        .diff_text(None, &DiffTextOptions::new().staged(true))
        .unwrap();
    assert!(plain.contains("copy from old.md\ncopy to copy.md"));
    let pinned = git
        .diff_text(
            None,
            &DiffTextOptions::new().staged(true).find_renames(true),
        )
        .unwrap();
    assert!(!pinned.contains("copy from"));
    assert!(pinned.contains("diff --git a/copy.md b/copy.md\nnew file mode"));
}

/// A 12-line `a.md` with lines 5 and 9 changed in the working tree.
fn two_hunks_under(settings: &[(&str, &str)]) -> GitFixture {
    let fx = repo();
    let before = twelve_lines();
    fx.commit("first", &[("a.md", &before)]).unwrap();
    for (key, value) in settings {
        config(&fx, key, value);
    }
    write(
        &fx,
        "a.md",
        &before.replace("5\n", "five\n").replace("9\n", "nine\n"),
    );
    write(&fx, "new.md", "x\ny\n");
    fx
}

#[test]
fn context_0_keeps_two_hunks_apart_under_diff_inter_hunk_context() {
    let fx = two_hunks_under(&[("diff.interHunkContext", "10")]);
    let merged = fx.git().raw_checked(["diff", "--unified=0"]).unwrap();
    assert_eq!(hunks(&merged.stdout_lossy()), ["@@ -5,5 +5,5 @@"]);
    let text = fx
        .git()
        .diff_text(None, &DiffTextOptions::new().context(0))
        .unwrap();
    assert_eq!(hunks(&text), ["@@ -5 +5 @@", "@@ -9 +9 @@"]);
    assert!(!text.contains("\n 6\n"));
}

#[test]
fn git_diff_opts_in_the_environment_does_not_change_the_context() {
    let fx = two_hunks_under(&[]);
    // Set on the client, not the process, so no other test sees it.
    let git = fx
        .git()
        .with_call(&CallOptions::new().env("GIT_DIFF_OPTS", "-u2"));
    let widened = git.raw_checked(["diff", "--unified=0"]).unwrap();
    assert_eq!(hunks(&widened.stdout_lossy()), ["@@ -3,9 +3,9 @@"]);
    let text = git
        .diff_text(None, &DiffTextOptions::new().context(0))
        .unwrap();
    assert_eq!(hunks(&text), ["@@ -5 +5 @@", "@@ -9 +9 @@"]);
    assert!(
        git.diff_text(None, &DiffTextOptions::new())
            .unwrap()
            .contains("\n@@ -2,11 +2,11 @@\n")
    );
    assert!(
        git.diff_added_file("new.md", None)
            .unwrap()
            .contains("\n@@ -0,0 +1,2 @@\n+x\n+y\n")
    );
}

#[test]
fn diff_text_binary_gives_a_patch_that_git_apply_replays() {
    let fx = repo();
    let before = [0u8, 1, 2, 3, 0xff, 0xfe, 0, 9];
    let after = [0u8, 1, 2, 3, 0xfe, 0xff, 0, 8, 7];
    fs::write(fx.dir().join("img.bin"), before).unwrap();
    fx.commit("add a binary file", &[]).unwrap();
    fs::write(fx.dir().join("img.bin"), after).unwrap();
    let git = fx.git();
    assert!(
        git.diff_text(None, &DiffTextOptions::new())
            .unwrap()
            .contains("Binary files")
    );
    let patch = git
        .diff_text(None, &DiffTextOptions::new().binary(true))
        .unwrap();
    assert!(patch.contains("GIT binary patch"));
    git.raw_checked(["checkout", "--", "img.bin"]).unwrap();
    assert_eq!(fs::read(fx.dir().join("img.bin")).unwrap(), before);
    git.with_call(&CallOptions::new().input(patch.into_bytes()))
        .raw_checked(["apply"])
        .unwrap();
    assert_eq!(fs::read(fx.dir().join("img.bin")).unwrap(), after);
}

#[test]
fn a_file_name_is_not_a_rev_and_a_branch_named_like_a_folder_is_one() {
    let fx = repo();
    let first = fx.commit("first", &[("a.md", "one\n")]).unwrap();
    let git = fx.git();
    git.raw_checked(["branch", "docs"]).unwrap();
    let second = fx.commit("second", &[("a.md", "two\n")]).unwrap();
    write(&fx, "a.md", "three\n");

    // `a.md` is a modified file and no revision.
    assert!(
        git.diff_text(Some("a.md"), &DiffTextOptions::new())
            .is_err()
    );
    assert!(
        git.diff_name_status(&DiffNameStatusOptions::new().range("a.md"))
            .is_err()
    );
    assert!(git.log(&LogOptions::new().rev("a.md")).is_err());

    // A branch and a folder share the name `docs`; the branch is meant.
    write(&fx, "docs/d.md", "d\n");
    // Without `--`, git cannot tell which is meant.
    let ambiguous = git
        .with_call(&CallOptions::new().env("LC_ALL", "C"))
        .raw(["log", "-1", "docs"]);
    assert_eq!(ambiguous.exit_code(), Some(128));
    assert!(
        ambiguous
            .stderr_lossy()
            .contains("both revision and filename")
    );
    let text = git
        .diff_text(Some("docs"), &DiffTextOptions::new())
        .unwrap();
    assert!(text.contains("-one") && text.contains("+three"));
    assert_eq!(
        rows(
            &git.diff_name_status(&DiffNameStatusOptions::new().range("docs"))
                .unwrap()
        ),
        [row("M", "a.md", None)]
    );
    assert_eq!(
        git.diff_name_only(&DiffNameOnlyOptions::new().range_args(["docs", "HEAD"]))
            .unwrap(),
        [PathBuf::from("a.md")]
    );
    assert!(
        git.diff_stat(&DiffStatOptions::new().range_args(["docs", "HEAD"]))
            .unwrap()
            .contains("a.md")
    );
    assert_eq!(
        git.log_lines(&LogOptions::new().rev("docs").format("%s"))
            .unwrap(),
        ["first"]
    );
    assert_eq!(
        git.log_lines(&LogOptions::new().range("docs..HEAD").format("%s"))
            .unwrap(),
        ["second"]
    );
    assert_eq!(
        git.log_lines(
            &LogOptions::new()
                .rev("HEAD")
                .not_refs(["docs"])
                .format("%s")
        )
        .unwrap(),
        ["second"]
    );
    assert_eq!(git.log_subject("docs").unwrap().as_deref(), Some("first"));
    assert_eq!(
        rows(
            &git.diff_tree("docs", &DiffTreeOptions::new().root(true))
                .unwrap()
        ),
        [row("A", "a.md", None)]
    );
    assert_eq!(
        git.diff_tree_numstat("docs", &DiffTreeOptions::new().root(true))
            .unwrap()
            .len(),
        1
    );
    assert_eq!(git.commit_paths("docs").unwrap(), [PathBuf::from("a.md")]);
    assert_eq!(git.ahead_behind("docs", "HEAD").unwrap().counts(), (1, 0));
    assert_eq!(
        git.show_at_rev("docs", "a.md").unwrap().as_deref(),
        Some("one\n")
    );
    assert_eq!(git.show_at_rev_checked("docs", "a.md").unwrap(), "one\n");
    assert_eq!(git.merge_base("docs", "HEAD").unwrap(), Some(first.clone()));
    assert!(git.is_ancestor("docs", "HEAD").unwrap());
    assert_eq!(git.cherry("docs", None).unwrap()[0].sha, second);
    assert!(first.starts_with(&git.short_sha("docs", None).unwrap().unwrap()));
}

/// `(ahead, behind)`: `AheadBehind` is non-exhaustive, so tests read its
/// fields.
trait Counts {
    fn counts(self) -> (u64, u64);
}

impl Counts for AheadBehind {
    fn counts(self) -> (u64, u64) {
        (self.ahead, self.behind)
    }
}

#[test]
fn log_not_ref_sets_lists_only_the_commits_no_remote_tracking_ref_has() {
    let fx = repo();
    let pushed = fx.commit("pushed", &[]).unwrap();
    fx.git()
        .raw_checked(["update-ref", "refs/remotes/origin/main", &pushed])
        .unwrap();
    fx.commit("local one", &[]).unwrap();
    fx.commit("local two", &[]).unwrap();
    let subjects = |sets: RefSets| {
        fx.git()
            .log_lines(
                &LogOptions::new()
                    .rev("HEAD")
                    .not_ref_sets(sets)
                    .format("%s"),
            )
            .unwrap()
    };
    assert_eq!(
        subjects(RefSets::new().all_remotes()),
        ["local two", "local one"]
    );
    assert_eq!(
        subjects(RefSets::new().remotes_matching("origin")),
        ["local two", "local one"]
    );
    assert_eq!(
        subjects(RefSets::new().remotes_matching("upstream")),
        ["local two", "local one", "pushed"]
    );
    // With not_refs too, one `--not` covers both.
    assert_eq!(
        fx.git()
            .log_lines(
                &LogOptions::new()
                    .rev("HEAD")
                    .not_refs(["HEAD~1"])
                    .not_ref_sets(RefSets::new().all_remotes())
                    .format("%s"),
            )
            .unwrap(),
        ["local two"]
    );
}

#[test]
fn diff_name_only_and_diff_name_status_over_a_real_staged_rename() {
    let fx = repo();
    fx.commit("first", &[("docs/a.md", "one\n"), ("docs/b.md", "one\n")])
        .unwrap();
    let git = fx.git();
    let cached = DiffNameOnlyOptions::new().cached(true);
    assert!(git.diff_name_only(&cached).unwrap().is_empty());
    git.raw_checked(["mv", "docs/b.md", "docs/b-renamed.md"])
        .unwrap();
    write(&fx, "fresh.md", "n\n");
    git.raw_checked(["add", "fresh.md"]).unwrap();
    let status = DiffNameStatusOptions::new().cached(true);
    assert_eq!(
        rows(&git.diff_name_status(&status.clone()).unwrap()),
        [
            row("R100", "docs/b-renamed.md", Some("docs/b.md")),
            row("A", "fresh.md", None),
        ]
    );
    // git emits the records sorted by path, so the add precedes the delete.
    assert_eq!(
        rows(&git.diff_name_status(&status.no_renames(true)).unwrap()),
        [
            row("A", "docs/b-renamed.md", None),
            row("D", "docs/b.md", None),
            row("A", "fresh.md", None),
        ]
    );
    assert_eq!(
        git.diff_name_only(&cached).unwrap(),
        [
            PathBuf::from("docs/b-renamed.md"),
            PathBuf::from("fresh.md")
        ]
    );
    assert_eq!(
        git.diff_name_only(&cached.diff_filter("R").paths(["docs"]))
            .unwrap(),
        [PathBuf::from("docs/b-renamed.md")]
    );
    // Outside a repository `git diff` exits 129, a usage error.
    let (_dir, out) = outside();
    let failure = out.diff_name_only(&DiffNameOnlyOptions::new()).unwrap_err();
    assert_eq!(failure.exit_code(), Some(129));
}

#[test]
fn log_is_verbatim_an_empty_range_is_empty_and_a_bad_rev_fails() {
    let fx = repo();
    for subject in ["c1", "c2", "c3"] {
        fx.commit(subject, &[]).unwrap();
    }
    let git = fx.git();
    let raw = git
        .log(&LogOptions::new().format("%s").reverse(true))
        .unwrap();
    assert_eq!(raw, "c1\nc2\nc3\n");
    assert_eq!(
        git.log(&LogOptions::new().range("HEAD..HEAD").format("%H"))
            .unwrap(),
        ""
    );
    assert_eq!(
        git.log_oneline(&LogOptions::new().max_count(2))
            .unwrap()
            .len(),
        2
    );
    assert!(git.log(&LogOptions::new().rev("no-such-rev")).is_err());
    let (_dir, out) = outside();
    assert!(out.log(&LogOptions::new()).is_err());
}

#[test]
fn log_fails_on_an_empty_repository_where_diff_name_status_answers_empty() {
    let fx = repo();
    let git = fx.git();
    assert!(!git.has_history().unwrap());
    let failure = git.log(&LogOptions::new().format("%H")).unwrap_err();
    assert_eq!(failure.exit_code(), Some(128));
    assert!(git.log_lines(&LogOptions::new()).soft().unwrap().is_empty());
    assert!(
        git.diff_name_status(&DiffNameStatusOptions::new().cached(true))
            .unwrap()
            .is_empty()
    );
    assert_eq!(git.log_subject("HEAD").unwrap(), None);
}

#[test]
fn diff_tree_reports_one_commit_and_needs_root_for_the_first() {
    let fx = repo();
    let root = fx
        .commit("first", &[("docs/a.md", "one\n"), (".gitignore", "x\n")])
        .unwrap();
    fx.commit("touch a", &[("docs/a.md", "three\n")]).unwrap();
    let git = fx.git();
    assert_eq!(
        rows(&git.diff_tree("HEAD", &DiffTreeOptions::new()).unwrap()),
        [row("M", "docs/a.md", None)]
    );
    assert!(
        git.diff_tree(&root, &DiffTreeOptions::new())
            .unwrap()
            .is_empty()
    );
    let mut paths: Vec<_> = git
        .diff_tree(&root, &DiffTreeOptions::new().root(true))
        .unwrap()
        .into_iter()
        .map(|e| e.path)
        .collect();
    paths.sort();
    assert_eq!(
        paths,
        [PathBuf::from(".gitignore"), PathBuf::from("docs/a.md")]
    );
    let counts = git
        .diff_tree_numstat("HEAD", &DiffTreeOptions::new())
        .unwrap();
    assert_eq!(counts.len(), 1);
    assert_eq!(
        (counts[0].lines_added, counts[0].lines_deleted),
        (Some(1), Some(1))
    );
    assert!(
        git.diff_tree("no-such-rev", &DiffTreeOptions::new())
            .is_err()
    );
}

#[test]
fn diff_tree_find_renames_is_off_by_default() {
    let fx = repo();
    fx.commit("seed", &[("old/a.ts", &"export const a = 1\n".repeat(5))])
        .unwrap();
    fs::create_dir_all(fx.dir().join("new")).unwrap();
    fs::rename(fx.dir().join("old/a.ts"), fx.dir().join("new/a.ts")).unwrap();
    let moved = fx.commit("move", &[]).unwrap();
    let git = fx.git();
    assert_eq!(
        rows(&git.diff_tree(&moved, &DiffTreeOptions::new()).unwrap()),
        [row("A", "new/a.ts", None), row("D", "old/a.ts", None)]
    );
    assert_eq!(
        rows(
            &git.diff_tree(&moved, &DiffTreeOptions::new().find_renames(true))
                .unwrap()
        ),
        [row("R100", "new/a.ts", Some("old/a.ts"))]
    );
    // commit_paths lists both sides of a move.
    assert_eq!(
        git.commit_paths(&moved).unwrap(),
        [PathBuf::from("new/a.ts"), PathBuf::from("old/a.ts")]
    );
}

#[test]
fn commit_paths_keeps_a_leading_space_and_lists_a_root_commit() {
    let fx = repo();
    let root = fx
        .commit("first", &[(" lead.md", "x\n"), ("b.md", "y\n")])
        .unwrap();
    assert_eq!(
        fx.git().commit_paths(&root).unwrap(),
        [PathBuf::from(" lead.md"), PathBuf::from("b.md")]
    );
    assert!(fx.git().commit_paths("no-such-rev").is_err());
}

#[test]
fn grep_answers_empty_for_no_matches_and_fails_on_a_real_failure() {
    let fx = repo();
    fx.commit(
        "first",
        &[
            ("docs/a.md", "three\n"),
            ("b.md", "keep -foo here\nother\n"),
        ],
    )
    .unwrap();
    let git = fx.git();
    assert_eq!(
        git.grep("three", &GrepOptions::new().line_number(true))
            .unwrap(),
        ["docs/a.md:1:three"]
    );
    assert!(
        git.grep("ZZZ-NOT-PRESENT", &GrepOptions::new())
            .unwrap()
            .is_empty()
    );
    // A pattern that starts with `-` is searched for.
    assert_eq!(
        git.grep("-foo", &GrepOptions::new()).unwrap(),
        ["b.md:keep -foo here"]
    );
    assert!(git.grep("-fnone", &GrepOptions::new()).unwrap().is_empty());
    assert_eq!(
        git.grep("t.ree", &GrepOptions::new().paths(["docs"]))
            .unwrap(),
        ["docs/a.md:three"]
    );
    // An unbalanced bracket is fatal (128), not "no matches".
    assert!(
        git.grep("[", &GrepOptions::new().extended_regexp(true))
            .is_err()
    );
    let (_dir, out) = outside();
    assert!(out.grep("x", &GrepOptions::new()).is_err());
}

#[test]
fn is_ancestor_ahead_behind_merge_base_and_cherry() {
    let fx = repo();
    let root = fx.commit("one", &[("a.txt", "one\n")]).unwrap();
    let two = fx.commit("two", &[("a.txt", "one\ntwo\n")]).unwrap();
    let git = fx.git();

    assert!(git.is_ancestor(&root, "HEAD").unwrap());
    assert!(!git.is_ancestor("HEAD", &root).unwrap());
    let failure = git.is_ancestor("no-such-rev", "HEAD").unwrap_err();
    assert_eq!(failure.exit_code(), Some(128));

    assert_eq!(git.ahead_behind("HEAD", "HEAD").unwrap().counts(), (0, 0));
    assert_eq!(git.ahead_behind(&root, &two).unwrap().counts(), (1, 0));
    assert_eq!(git.ahead_behind(&two, &root).unwrap().counts(), (0, 1));
    assert!(git.ahead_behind("main", "no-such-rev").is_err());

    assert_eq!(git.merge_base("HEAD", "HEAD").unwrap(), Some(two.clone()));
    assert!(git.merge_base("HEAD", "no-such-rev").is_err());
    git.raw_checked(["checkout", "--quiet", "--orphan", "other"])
        .unwrap();
    let unrelated = fx.commit("unrelated", &[("z.txt", "z\n")]).unwrap();
    assert_eq!(git.merge_base("main", &unrelated).unwrap(), None);
    assert!(!git.is_ancestor("main", &unrelated).unwrap());
    git.raw_checked(["checkout", "--quiet", "main"]).unwrap();

    // `side` has the patch of `two` as a commit of its own.
    git.raw_checked(["checkout", "--quiet", "-b", "side", &root])
        .unwrap();
    fx.commit("two again", &[("a.txt", "one\ntwo\n")]).unwrap();
    let three = fx.commit("three", &[("b.txt", "b\n")]).unwrap();
    let rows = git.cherry("main", None).unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows[0].equivalent);
    assert!(!rows[1].equivalent);
    assert_eq!(rows[1].sha, three);
    assert!(git.cherry("main", Some("main")).unwrap().is_empty());
    assert!(git.cherry("no-such-rev", None).is_err());
}

#[test]
fn show_at_rev_log_subject_and_short_sha() {
    let fx = repo();
    let sha = fx
        .commit("  subject kept", &[("docs/a.md", "one\n")])
        .unwrap();
    let git = fx.git();
    assert_eq!(
        git.show_at_rev("HEAD", "docs/a.md").unwrap().as_deref(),
        Some("one\n")
    );
    assert_eq!(git.show_at_rev("HEAD", "docs/missing.md").unwrap(), None);
    assert_eq!(
        git.show_at_rev_checked("HEAD", Path::new("docs/a.md"))
            .unwrap(),
        "one\n"
    );
    let missing = git
        .show_at_rev_checked("HEAD", "docs/missing.md")
        .unwrap_err();
    assert_eq!(missing.exit_code(), Some(128));
    assert_eq!(
        git.log_subject("HEAD").unwrap().as_deref(),
        Some("  subject kept")
    );
    assert_eq!(git.log_subject("no-such-rev").unwrap(), None);
    let short = git.short_sha(&sha, None).unwrap().unwrap();
    assert!(short.len() >= 4 && sha.starts_with(&short), "{short}");
    let long = git.short_sha(&sha, Some(12)).unwrap().unwrap();
    assert_eq!(long, sha[..12]);
    assert_eq!(git.short_sha("no-such-rev", None).unwrap(), None);
}

#[test]
fn diff_stat_and_diff_check_on_real_changes() {
    let fx = repo();
    let first = fx
        .commit("first", &[("a.ts", "a\n"), ("b.ts", "b\n")])
        .unwrap();
    let second = fx.commit("second", &[("a.ts", "a2\n")]).unwrap();
    let git = fx.git();
    let stat = git
        .diff_stat(&DiffStatOptions::new().range_args([first.as_str(), second.as_str()]))
        .unwrap();
    assert!(stat.contains("a.ts | 2 +-"), "{stat}");
    assert!(stat.ends_with('\n'));
    assert_eq!(git.diff_stat(&DiffStatOptions::new()).unwrap(), "");

    assert!(git.diff_check(&DiffCheckOptions::new()).unwrap().ok);
    write(&fx, "a.ts", "a2   \n");
    write(&fx, "b.ts", "b\n");
    let found = git.diff_check(&DiffCheckOptions::new()).unwrap();
    assert!(!found.ok);
    assert!(
        found.output.contains("a.ts:1: trailing whitespace."),
        "{}",
        found.output
    );
    assert!(
        git.diff_check(&DiffCheckOptions::new().paths(["b.ts"]))
            .unwrap()
            .ok
    );
}

#[test]
fn option_like_revs_are_refused_and_write_no_file() {
    let fx = repo();
    fx.commit("first", &[("a.md", "one\n")]).unwrap();
    let scratch = tempfile::tempdir().unwrap();
    let sentinel = scratch.path().join("FILE");
    let out = format!("--output={}", sentinel.display());
    let git = fx.git();
    let failures = [
        git.log(&LogOptions::new().rev(&out)).unwrap_err(),
        git.log(&LogOptions::new().range(&out)).unwrap_err(),
        git.log(&LogOptions::new().rev("HEAD").not_refs([out.as_str()]))
            .unwrap_err(),
        git.diff_name_only(&DiffNameOnlyOptions::new().range_args([out.as_str()]))
            .unwrap_err(),
        git.diff_stat(&DiffStatOptions::new().range_args(["HEAD", out.as_str()]))
            .unwrap_err(),
        git.diff_name_status(&DiffNameStatusOptions::new().range(&out))
            .unwrap_err(),
    ];
    for failure in failures {
        assert_eq!(failure.kind(), GitFailureKind::Refused);
    }
    assert!(!sentinel.exists());
    assert_eq!(git.log(&LogOptions::new().format("%s")).unwrap(), "first\n");
}

// ── from the earlier free-function suite ────────────────────────────────────

const BODY: &str = "line one\nline two\nline three\nline four\nline five\nline six\n";

fn find<'a>(entries: &'a [typed_git::DiffEntry], path: &str) -> &'a typed_git::DiffEntry {
    entries
        .iter()
        .find(|e| e.path == Path::new(path))
        .unwrap_or_else(|| panic!("no entry for {path}: {entries:?}"))
}

#[test]
fn diff_name_status_over_a_commit_range_reads_each_kind() {
    let fx = repo();
    let base = fx
        .commit(
            "base",
            &[
                ("mod.txt", "one\n"),
                ("del.txt", "gone\n"),
                ("old.txt", BODY),
            ],
        )
        .unwrap();
    fs::remove_file(fx.dir().join("del.txt")).unwrap();
    fs::remove_file(fx.dir().join("old.txt")).unwrap();
    let head = fx
        .commit(
            "change",
            &[
                ("mod.txt", "two\n"),
                ("add.txt", "new\n"),
                ("new.txt", BODY),
            ],
        )
        .unwrap();
    let git = fx.git();

    let opts = DiffNameStatusOptions::new().range(format!("{base}..{head}"));
    let changes = git.diff_name_status(&opts).unwrap();
    assert_eq!(changes.len(), 4, "{changes:?}");
    assert_eq!(find(&changes, "add.txt").kind(), DiffEntryKind::Added);
    assert_eq!(find(&changes, "add.txt").from, None);
    assert_eq!(find(&changes, "mod.txt").kind(), DiffEntryKind::Modified);
    assert_eq!(find(&changes, "del.txt").kind(), DiffEntryKind::Deleted);
    let renamed = find(&changes, "new.txt");
    assert_eq!(renamed.status, "R100");
    assert_eq!(renamed.from.as_deref(), Some(Path::new("old.txt")));

    let split = git.diff_name_status(&opts.no_renames(true)).unwrap();
    assert_eq!(find(&split, "new.txt").kind(), DiffEntryKind::Added);
    assert_eq!(find(&split, "old.txt").kind(), DiffEntryKind::Deleted);
}

#[test]
fn a_partial_rename_is_scored_and_the_record_after_it_is_its_own_row() {
    let fx = repo();
    let base = fx
        .commit("base", &[("old.txt", BODY), ("keep.txt", "k\n")])
        .unwrap();
    fs::remove_file(fx.dir().join("old.txt")).unwrap();
    let edited = BODY.replace("line six", "line 6");
    let head = fx
        .commit(
            "rename and edit",
            &[("new.txt", edited.as_str()), ("keep.txt", "changed\n")],
        )
        .unwrap();

    let changes = fx
        .git()
        .diff_name_status(&DiffNameStatusOptions::new().range(format!("{base}..{head}")))
        .unwrap();
    assert_eq!(changes.len(), 2, "{changes:?}");
    let renamed = find(&changes, "new.txt");
    assert_eq!(renamed.kind(), DiffEntryKind::Renamed);
    assert_eq!(renamed.from.as_deref(), Some(Path::new("old.txt")));
    assert!(renamed.score().is_some_and(|s| s < 100), "{renamed:?}");
    assert_eq!(find(&changes, "keep.txt").kind(), DiffEntryKind::Modified);
}

/// A name with spaces and, where the file system allows one, a double quote,
/// which git quotes in output that is not NUL-separated. Windows refuses a
/// double quote in a file name.
#[cfg(not(windows))]
const SPACED_NAME: &str = "a b \"q\".txt";
#[cfg(windows)]
const SPACED_NAME: &str = "a b q.txt";

#[test]
fn diff_name_status_keeps_spaced_quoted_and_non_ascii_names_exactly() {
    let fx = repo();
    let base = fx.commit("base", &[]).unwrap();
    let odd = "caf\u{e9} \u{65e5}\u{672c}.txt";
    let head = fx
        .commit("odd names", &[(SPACED_NAME, "x\n"), (odd, "y\n")])
        .unwrap();
    let changes = fx
        .git()
        .diff_name_status(&DiffNameStatusOptions::new().range(format!("{base}..{head}")))
        .unwrap();
    assert_eq!(changes.len(), 2, "{changes:?}");
    assert_eq!(find(&changes, SPACED_NAME).kind(), DiffEntryKind::Added);
    assert_eq!(find(&changes, odd).kind(), DiffEntryKind::Added);
}

#[test]
fn diff_name_status_compares_the_worktree_with_the_index_unless_cached() {
    let fx = repo();
    fx.commit("base", &[("a.txt", "a\n")]).unwrap();
    write(&fx, "staged.txt", "s\n");
    write(&fx, "a.txt", "edited\n");
    let git = fx.git();
    git.raw_checked(["add", "staged.txt"]).unwrap();

    let cached = DiffNameStatusOptions::new().cached(true);
    assert_eq!(
        rows(&git.diff_name_status(&cached).unwrap()),
        [row("A", "staged.txt", None)]
    );
    assert_eq!(
        rows(&git.diff_name_status(&DiffNameStatusOptions::new()).unwrap()),
        [row("M", "a.txt", None)]
    );
    assert!(
        git.diff_name_status(&cached.paths(["a.txt"]))
            .unwrap()
            .is_empty()
    );
}

#[test]
fn merge_base_is_none_for_unrelated_histories_even_when_git_warns_of_an_ambiguous_name() {
    let fx = repo();
    let fork = fx.commit("fork point", &[("a.txt", "a\n")]).unwrap();
    let git = fx.git();
    git.raw_checked(["checkout", "--quiet", "-b", "side"])
        .unwrap();
    fx.commit("on side", &[("side.txt", "s\n")]).unwrap();
    git.raw_checked(["checkout", "--quiet", "main"]).unwrap();
    fx.commit("on main", &[("main.txt", "m\n")]).unwrap();
    assert_eq!(git.merge_base("HEAD", "side").unwrap(), Some(fork));
    for (a, b) in [("--independent", "HEAD"), ("HEAD", "--independent")] {
        let refused = git.merge_base(a, b).unwrap_err();
        assert_eq!(refused.kind(), GitFailureKind::Refused, "{a} {b}");
    }

    git.raw_checked(["checkout", "--quiet", "--orphan", "unrelated"])
        .unwrap();
    fx.commit("unrelated root", &[("u.txt", "u\n")]).unwrap();
    assert_eq!(git.merge_base("HEAD", "side").unwrap(), None);
    // A tag named like the branch makes git warn on stderr that `side` is
    // ambiguous. The answer is still that there is no common ancestor.
    git.raw_checked(["tag", "side", "side"]).unwrap();
    assert_eq!(git.merge_base("HEAD", "side").unwrap(), None);
}

#[test]
fn merge_base_fails_when_a_commit_cannot_be_read() {
    let fx = repo();
    fx.commit("first", &[("a.txt", "a\n")]).unwrap();
    let git = fx.git();
    let tree = git.write_tree().unwrap();
    // Two commits whose parent is not in the object store. Git 2.34 exits 1
    // on them with an `error:` line, the exit code it also gives for no
    // common ancestor; later gits exit with another code.
    let on_missing_parent = |message: &str| {
        let body = format!(
            "tree {tree}\nparent {}\nauthor Test <test@test.com> 1700000000 +0000\n\
             committer Test <test@test.com> 1700000000 +0000\n\n{message}\n",
            "1234567890".repeat(4)
        );
        git.hash_object(
            body.as_bytes(),
            &typed_git::HashObjectOptions::new()
                .object_type(typed_git::ObjectType::Commit)
                .write(true),
        )
        .unwrap()
    };
    let (a, b) = (on_missing_parent("one"), on_missing_parent("two"));
    assert!(git.merge_base(&a, &b).is_err());
}

#[test]
fn diff_text_limits_to_a_path_and_is_not_trimmed() {
    let fx = repo();
    fx.commit("base", &[("a.txt", "a\n"), ("b.txt", "b\n")])
        .unwrap();
    write(&fx, "a.txt", "a2\n");
    write(&fx, "b.txt", "b2\n");
    let git = fx.git();

    let all = git.diff_text(None, &DiffTextOptions::new()).unwrap();
    assert!(all.contains("+a2") && all.contains("+b2"), "{all}");
    assert!(all.ends_with('\n'), "the text is not trimmed");
    let only_a = git
        .diff_text(Some("HEAD"), &DiffTextOptions::new().paths(["a.txt"]))
        .unwrap();
    assert!(only_a.contains("+a2"));
    assert!(!only_a.contains("b.txt"), "{only_a}");
}

#[test]
fn diff_text_staged_names_a_binary_file_unless_asked_for_its_patch() {
    let fx = repo();
    let git = fx.git();
    fs::write(fx.dir().join("img.bin"), [0u8, 159, 146, 150, 0, 1]).unwrap();
    write(&fx, "t.txt", "t\n");
    git.raw_checked(["add", "-A"]).unwrap();

    let staged = git
        .diff_text(None, &DiffTextOptions::new().staged(true))
        .unwrap();
    assert!(staged.contains("+t"), "{staged}");
    assert!(staged.contains("Binary files"), "{staged}");
    let binary = git
        .diff_text(None, &DiffTextOptions::new().staged(true).binary(true))
        .unwrap();
    assert!(binary.contains("GIT binary patch"), "{binary}");
}

#[test]
fn diff_text_replaces_bytes_that_are_not_utf8() {
    let fx = repo();
    fx.commit("base", &[("a.txt", "a\n")]).unwrap();
    fs::write(fx.dir().join("a.txt"), b"caf\xe9\n").unwrap();
    let text = fx.git().diff_text(None, &DiffTextOptions::new()).unwrap();
    assert!(text.contains("+caf\u{fffd}\n"), "{text:?}");
}
