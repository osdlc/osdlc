//! Status, the index, ignore and attributes, on real git.

use std::fs;
use std::path::Path;

use typed_git::testing::{
    GitFixture, MakeGitFixtureOptions, MakeOriginAndCheckoutOptions, make_git_fixture,
    make_origin_and_checkout,
};
use typed_git::{
    AddOptions, CallOptions, CheckoutOptions, CleanOptions, ConflictSide, Git, GitFailureKind,
    LsFilesOptions, StatusChange, StatusConflict, StatusReportOptions, UntrackedFiles,
};

fn fixture() -> GitFixture {
    make_git_fixture(&MakeGitFixtureOptions::new()).unwrap()
}

fn write(dir: &Path, path: &str, text: &str) {
    let path = dir.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn outside() -> (tempfile::TempDir, Git) {
    let dir = tempfile::tempdir().unwrap();
    let git = Git::new(dir.path());
    (dir, git)
}

/// A conflicted merge of `shared.txt`: `left` holds HEAD, `right` is merged.
fn conflicted() -> GitFixture {
    let repo = fixture();
    repo.commit("base", &[("shared.txt", "base\n")]).unwrap();
    let git = repo.git();
    git.checkout("main", &CheckoutOptions::new().branch("right"))
        .unwrap();
    repo.commit("right", &[("shared.txt", "right\n")]).unwrap();
    git.checkout("main", &CheckoutOptions::new().branch("left"))
        .unwrap();
    repo.commit("left", &[("shared.txt", "left\n")]).unwrap();
    let merged = git.raw(["merge", "--no-edit", "right"]);
    assert_eq!(merged.exit_code(), Some(1), "{}", merged.stdout_lossy());
    repo
}

#[test]
fn status_porcelain_and_is_dirty_round_trip() {
    let repo = fixture();
    repo.commit("c1", &[("docs/a.md", "one\n")]).unwrap();
    let git = repo.git();
    assert!(!git.is_dirty(&[]).unwrap());
    assert!(!git.is_dirty(&[]).unwrap());
    assert!(git.status_porcelain(&[]).unwrap().is_empty());

    write(repo.dir(), "docs/a.md", "two\n");
    assert_eq!(git.status_porcelain(&[]).unwrap(), [" M docs/a.md"]);
    git.add(&["docs/a.md"], &AddOptions::new()).unwrap();
    assert_eq!(git.status_porcelain(&[]).unwrap(), ["M  docs/a.md"]);
    assert!(
        git.has_staged_changes(&typed_git::HasStagedChangesOptions::new())
            .unwrap()
    );
    repo.commit("c2", &[]).unwrap();
    assert!(!git.is_dirty(&[]).unwrap());
    assert!(
        !git.has_staged_changes(&typed_git::HasStagedChangesOptions::new())
            .unwrap()
    );

    // `paths` narrows the report without losing the columns.
    write(repo.dir(), "docs/dirty.md", "x\n");
    write(repo.dir(), "root-dirty.md", "x\n");
    assert_eq!(
        git.status_porcelain(&["docs"]).unwrap(),
        ["?? docs/dirty.md"]
    );
    assert_eq!(git.status_porcelain(&[]).unwrap().len(), 2);
    assert!(!git.is_dirty(&["no-such-dir"]).unwrap());
}

#[test]
fn status_show_untracked_files_no_hides_no_untracked_file() {
    let repo = fixture();
    repo.commit("first", &[("a.md", "one\n")]).unwrap();
    let git = repo.git();
    git.raw_checked(["config", "status.showUntrackedFiles", "no"])
        .unwrap();
    write(repo.dir(), "secret.txt", "x\n");
    write(repo.dir(), "dir/b.txt", "y\n");
    // A directory is one line, as git's default shows it.
    assert_eq!(
        git.status_porcelain(&[]).unwrap(),
        ["?? dir/", "?? secret.txt"]
    );
    assert!(git.is_dirty(&[]).unwrap());
    let report = git
        .status_report(&StatusReportOptions::new().untracked_files(UntrackedFiles::Normal))
        .unwrap();
    let paths: Vec<_> = report.entries.iter().map(|e| e.path.as_str()).collect();
    assert_eq!(paths, ["dir/", "secret.txt"]);
}

#[test]
fn status_entries_lists_each_ignored_file_inside_an_ignored_directory_too() {
    let repo = fixture();
    repo.commit("ignore rules", &[(".gitignore", "build/\n*.log\n")])
        .unwrap();
    write(repo.dir(), "build/a.o", "a");
    write(repo.dir(), "build/sub/b.o", "b");
    write(repo.dir(), "debug.log", "log");
    write(repo.dir(), "new.ts", "new");
    let git = repo.git();

    let plain = git.status_entries(false).unwrap();
    assert_eq!(plain.len(), 1);
    assert_eq!(
        (plain[0].x, plain[0].y, plain[0].path.as_str()),
        ('?', '?', "new.ts")
    );

    let ignored = git.status_entries(true).unwrap();
    let mut bang: Vec<_> = ignored
        .iter()
        .filter(|e| e.x == '!')
        .map(|e| (e.y, e.path.as_str()))
        .collect();
    bang.sort_unstable();
    assert_eq!(
        bang,
        [
            ('!', "build/a.o"),
            ('!', "build/sub/b.o"),
            ('!', "debug.log")
        ]
    );
}

#[test]
fn status_report_keeps_staged_unstaged_and_untracked_together() {
    let repo = fixture();
    repo.commit("c1", &[("a", "a\n"), ("b", "b\n"), ("c", "c\n")])
        .unwrap();
    let git = repo.git();
    write(repo.dir(), "a", "a2\n");
    git.add(&["a"], &AddOptions::new()).unwrap();
    write(repo.dir(), "a", "a3\n");
    git.raw_checked(["mv", "b", "b2"]).unwrap();
    fs::remove_file(repo.dir().join("c")).unwrap();
    write(repo.dir(), "new", "n\n");
    git.add(&["new"], &AddOptions::new().intent_to_add(true))
        .unwrap();
    write(repo.dir(), "untracked dir/x", "u\n");
    write(repo.dir(), "with space", "u\n");

    let report = git
        .status_report(&StatusReportOptions::new().untracked_files(UntrackedFiles::Normal))
        .unwrap();
    assert_eq!(report.branch.as_deref(), Some("main"));
    assert_eq!(report.head, git.resolve_ref("HEAD").unwrap());
    assert_eq!(report.upstream, None);
    assert_eq!((report.ahead, report.behind), (None, None));
    let row = |p: &str| report.entries.iter().find(|e| e.path == p).unwrap();
    use StatusChange::*;
    assert_eq!(
        (row("a").staged, row("a").unstaged),
        (Some(Modified), Some(Modified))
    );
    assert_eq!(row("b2").staged, Some(Renamed));
    assert_eq!(row("b2").from.as_deref(), Some("b"));
    assert_eq!((row("c").staged, row("c").unstaged), (None, Some(Deleted)));
    assert_eq!(
        (row("new").staged, row("new").unstaged),
        (None, Some(Added))
    );
    assert!(row("untracked dir/").untracked);
    assert!(row("with space").untracked);
    assert_eq!(report.entries.len(), 6);

    // Limited to paths, untracked files are listed one by one.
    let some = git
        .status_report(&StatusReportOptions::new().paths(["untracked dir", "a"]))
        .unwrap();
    let paths: Vec<_> = some.entries.iter().map(|e| e.path.as_str()).collect();
    assert_eq!(paths, ["a", "untracked dir/x"]);
}

#[test]
fn status_report_reads_unborn_detached_and_upstream_heads() {
    let repo = make_git_fixture(&MakeGitFixtureOptions::new().initial_branch("trunk")).unwrap();
    let report = repo
        .git()
        .status_report(&StatusReportOptions::new())
        .unwrap();
    assert_eq!(report.head, None);
    assert_eq!(report.branch.as_deref(), Some("trunk"));
    assert!(report.entries.is_empty());

    let pair = make_origin_and_checkout(&MakeOriginAndCheckoutOptions::new()).unwrap();
    let work = &pair.checkout;
    work.commit("ahead one", &[("x.md", "x\n")]).unwrap();
    pair.origin.commit("upstream", &[("y.md", "y\n")]).unwrap();
    work.git()
        .raw_checked(["fetch", "--quiet", "origin"])
        .unwrap();
    let report = work
        .git()
        .status_report(&StatusReportOptions::new())
        .unwrap();
    assert_eq!(report.upstream.as_deref(), Some("origin/main"));
    assert_eq!((report.ahead, report.behind), (Some(1), Some(1)));

    work.git()
        .checkout("HEAD~1", &CheckoutOptions::new())
        .unwrap();
    let report = work
        .git()
        .status_report(&StatusReportOptions::new())
        .unwrap();
    assert_eq!(report.branch, None);
    assert!(report.head.is_some());
}

#[test]
fn status_report_reports_a_conflict_and_ls_files_unmerged_its_stages() {
    let repo = conflicted();
    let git = repo.git();
    let report = git.status_report(&StatusReportOptions::new()).unwrap();
    let shared = report
        .entries
        .iter()
        .find(|e| e.path == "shared.txt")
        .unwrap();
    assert_eq!(shared.unmerged, Some(StatusConflict::BothModified));
    assert_eq!((shared.staged, shared.unstaged), (None, None));

    let mut stages: Vec<u8> = git
        .ls_files_unmerged()
        .unwrap()
        .iter()
        .filter(|e| e.path == "shared.txt")
        .map(|e| e.stage)
        .collect();
    stages.sort_unstable();
    assert_eq!(stages, [1, 2, 3]);
    assert!(git.repo_state().unwrap().merging);

    git.checkout_side(ConflictSide::Theirs, &["shared.txt"])
        .unwrap();
    git.add(&["shared.txt"], &AddOptions::new()).unwrap();
    assert!(git.ls_files_unmerged().unwrap().is_empty());
    repo.commit("resolved", &[]).unwrap();
    assert_eq!(
        fs::read_to_string(repo.dir().join("shared.txt")).unwrap(),
        "right\n"
    );
    assert!(!git.repo_state().unwrap().merging);
}

#[test]
fn a_callers_literal_pathspecs_reach_status_and_magic_does_not_survive_them() {
    // The determined-git case: under an inherited GIT_LITERAL_PATHSPECS=1
    // (here, the client's environment) `:(literal):a.md` is a file name
    // that does not exist, so the report is empty; the plain path, with the
    // variable set on the call, is read as written. `[ab].md` is a glob
    // when read as one, and a name Windows allows; `:a.md` is not one, so
    // there the file is not made, and a literal `:a.md` must still not
    // report `a.md`.
    let repo = fixture();
    let mut files = vec![("a.md", "1\n"), ("b.md", "1\n"), ("[ab].md", "1\n")];
    if !cfg!(windows) {
        files.push((":a.md", "1\n"));
    }
    repo.commit("c1", &files).unwrap();
    for (path, _) in &files {
        write(repo.dir(), path, "2\n");
    }
    let colon: &[&str] = if cfg!(windows) { &[] } else { &[":a.md"] };
    let paths = |r: typed_git::StatusReport| -> Vec<String> {
        r.entries.into_iter().map(|e| e.path).collect()
    };

    let inherited = repo.git().clone().with_env("GIT_LITERAL_PATHSPECS", "1");
    assert!(
        paths(
            inherited
                .status_report(&StatusReportOptions::new().paths([":(literal):a.md"]))
                .unwrap()
        )
        .is_empty()
    );
    assert_eq!(
        paths(
            inherited
                .status_report(&StatusReportOptions::new().paths([":a.md"]))
                .unwrap()
        ),
        colon
    );

    // Set per call through `with_call`, on a client that does not set it.
    let literal = repo
        .git()
        .with_call(&CallOptions::new().env("GIT_LITERAL_PATHSPECS", "1"));
    assert_eq!(
        paths(
            literal
                .status_report(&StatusReportOptions::new().paths(["[ab].md"]))
                .unwrap()
        ),
        ["[ab].md"]
    );
    assert_eq!(
        paths(
            literal
                .status_report(&StatusReportOptions::new().paths([":a.md"]))
                .unwrap()
        ),
        colon
    );

    // Without it, both are pathspec magic.
    let magic = repo.git().clone().with_env_removed("GIT_LITERAL_PATHSPECS");
    assert_eq!(
        paths(
            magic
                .status_report(&StatusReportOptions::new().paths([":a.md"]))
                .unwrap()
        ),
        ["a.md"]
    );
    assert_eq!(
        paths(
            magic
                .status_report(&StatusReportOptions::new().paths(["[ab].md"]))
                .unwrap()
        ),
        ["[ab].md", "a.md", "b.md"],
        "a glob matches a.md and b.md, and itself as written"
    );
    // And a client that removes an inherited variable gets the magic back.
    assert_eq!(
        paths(
            inherited
                .with_call(&CallOptions::new().env_remove("GIT_LITERAL_PATHSPECS"))
                .status_report(&StatusReportOptions::new().paths([":(literal):a.md"]))
                .unwrap()
        ),
        colon
    );
}

#[test]
fn add_intent_to_add_reads_each_path_literally_under_literal_pathspecs() {
    // `add_intent` as docs/guide/from-typescript.md composes it:
    // `add --intent-to-add` with `GIT_LITERAL_PATHSPECS=1` set per call.
    // `[ab].md` read as a glob would take `a.md` too.
    let repo = fixture();
    repo.commit("c1", &[("keep", "k\n")]).unwrap();
    write(repo.dir(), "[ab].md", "glob\n");
    write(repo.dir(), "a.md", "a\n");
    let git = repo.git();
    git.with_call(&CallOptions::new().env("GIT_LITERAL_PATHSPECS", "1"))
        .add(&["[ab].md"], &AddOptions::new().intent_to_add(true))
        .unwrap();
    assert_eq!(
        git.ls_files(&LsFilesOptions::new().cached(true)).unwrap(),
        ["[ab].md", "keep"]
    );
    // Intent only: nothing is staged that a plain commit would take.
    assert_eq!(git.status_porcelain(&["[ab].md"]).unwrap().len(), 2);
}

#[test]
fn add_stages_a_dash_leading_path() {
    let repo = fixture();
    write(repo.dir(), "-dash.txt", "x\n");
    let git = repo.git();
    git.add(&["-dash.txt"], &AddOptions::new()).unwrap();
    assert_eq!(
        git.ls_files(&LsFilesOptions::new().cached(true)).unwrap(),
        ["-dash.txt"]
    );
    assert!(
        git.has_staged_changes(&typed_git::HasStagedChangesOptions::new())
            .unwrap()
    );
    let failure = git.add(&["no-such-file"], &AddOptions::new()).unwrap_err();
    assert_eq!(failure.exit_code(), Some(128));
}

#[test]
fn has_staged_changes_on_an_unborn_head_and_outside_a_repository() {
    let repo = fixture();
    assert!(
        !repo
            .git()
            .has_staged_changes(&typed_git::HasStagedChangesOptions::new())
            .unwrap()
    );
    write(repo.dir(), "a", "a\n");
    repo.git().add(&["a"], &AddOptions::new()).unwrap();
    assert!(
        repo.git()
            .has_staged_changes(&typed_git::HasStagedChangesOptions::new())
            .unwrap()
    );
    let (_dir, git) = outside();
    assert!(
        git.has_staged_changes(&typed_git::HasStagedChangesOptions::new())
            .is_err()
    );
}

#[test]
fn check_ignore_and_check_attr_read_the_rules() {
    let repo = fixture();
    repo.commit(
        "rules",
        &[
            (".gitignore", "ignored-dir/\n*.log\n!keep.log\n"),
            (
                ".gitattributes",
                "*.txt conflict-marker-size=9\n*.bin -text\n",
            ),
        ],
    )
    .unwrap();
    let git = repo.git();
    let ignored = git
        .check_ignore(&["ignored-dir/f.md", "docs/a.md", "x.log", "keep.log"])
        .unwrap();
    assert_eq!(
        ignored.into_iter().collect::<Vec<_>>(),
        ["ignored-dir/f.md", "x.log"]
    );
    // Exit 1, "none of these are ignored", is an answer.
    assert!(git.check_ignore(&["docs/a.md"]).unwrap().is_empty());

    let rules = git
        .check_ignore_verbose(&["ignored-dir/f.md", "docs/a.md", "keep.log"])
        .unwrap();
    // keep.log is matched by the negation, so it is reported but not ignored.
    let got: Vec<_> = rules
        .iter()
        .map(|m| {
            (
                m.path.as_str(),
                m.source.as_str(),
                m.line,
                m.pattern.as_str(),
            )
        })
        .collect();
    assert_eq!(
        got,
        [
            ("ignored-dir/f.md", ".gitignore", 1, "ignored-dir/"),
            ("keep.log", ".gitignore", 3, "!keep.log"),
        ]
    );
    assert!(git.check_ignore_verbose(&["docs/a.md"]).unwrap().is_empty());

    let attrs = git
        .check_attr(
            &["conflict-marker-size", "text"],
            &["odd\nname.txt", "-dash.bin"],
        )
        .unwrap();
    let rows: Vec<_> = attrs
        .iter()
        .map(|a| (a.path.as_str(), a.attr.as_str(), a.value.as_str()))
        .collect();
    assert_eq!(
        rows,
        [
            ("odd\nname.txt", "conflict-marker-size", "9"),
            ("odd\nname.txt", "text", "unspecified"),
            ("-dash.bin", "conflict-marker-size", "unspecified"),
            ("-dash.bin", "text", "unset"),
        ]
    );
}

#[test]
fn the_index_listings_on_real_git() {
    let repo = fixture();
    let head = repo
        .commit("c1", &[("docs/a.md", "a\n"), (".gitignore", "*.tmp\n")])
        .unwrap();
    let git = repo.git();
    write(repo.dir(), "untracked.tmp", "x\n");
    write(repo.dir(), "loose/u.md", "u\n");
    let cached = LsFilesOptions::new().cached(true);
    assert_eq!(git.ls_files(&cached).unwrap(), [".gitignore", "docs/a.md"]);
    let others = LsFilesOptions::new().others(true).exclude_standard(true);
    assert_eq!(git.ls_files(&others).unwrap(), ["loose/u.md"]);
    assert_eq!(
        git.ls_files(&others.clone().directory(true)).unwrap(),
        ["loose/"]
    );
    // No match is exit 0 with empty stdout: absence, not failure.
    assert!(
        git.ls_files(&cached.clone().paths(["no-such-dir"]))
            .unwrap()
            .is_empty()
    );

    git.raw_checked(["update-index", "--skip-worktree", "docs/a.md"])
        .unwrap();
    let tagged = git.ls_files_tagged().unwrap();
    let tags: Vec<_> = tagged.iter().map(|t| (t.tag, t.path.as_str())).collect();
    assert_eq!(tags, [('H', ".gitignore"), ('S', "docs/a.md")]);

    assert!(git.submodules().unwrap().is_empty());
    git.raw_checked([
        "update-index",
        "--add",
        "--cacheinfo",
        &format!("160000,{head},deps/sub"),
    ])
    .unwrap();
    let subs = git.submodules().unwrap();
    assert_eq!(subs.len(), 1);
    assert_eq!(
        (subs[0].path.as_str(), subs[0].commit.as_str()),
        ("deps/sub", head.as_str())
    );
    assert!(git.ls_files_unmerged().unwrap().is_empty());
}

#[test]
fn clean_keeps_ignored_files_and_takes_directories_on_request() {
    let repo = fixture();
    repo.commit("c1", &[(".gitignore", "*.log\n")]).unwrap();
    write(repo.dir(), "loose.txt", "x\n");
    write(repo.dir(), "dir/inner.txt", "x\n");
    write(repo.dir(), "keep.log", "x\n");
    let git = repo.git();
    git.clean(&CleanOptions::new()).unwrap();
    assert!(!repo.dir().join("loose.txt").exists());
    assert!(repo.dir().join("dir/inner.txt").exists());
    git.clean(&CleanOptions::new().directories(true)).unwrap();
    assert!(!repo.dir().join("dir").exists());
    assert!(repo.dir().join("keep.log").exists());

    // A nested repository needs the second -f.
    let nested = repo.dir().join("nested");
    fs::create_dir(&nested).unwrap();
    Git::new(&nested).raw_checked(["init", "--quiet"]).unwrap();
    git.clean(&CleanOptions::new().directories(true)).unwrap();
    assert!(nested.exists());
    git.clean(&CleanOptions::new().directories(true).nested(true))
        .unwrap();
    assert!(!nested.exists());
}

#[test]
fn a_branch_named_like_a_directory_is_read_as_the_branch() {
    // Without the `--` after the revision, `reset --hard next` fails:
    // "ambiguous argument 'next': both revision and filename".
    let repo = fixture();
    let first = repo.commit("one", &[("a.md", "a\n")]).unwrap();
    let git = repo.git();
    git.raw_checked(["branch", "next", &first]).unwrap();
    let second = repo.commit("two", &[("next/f.md", "f\n")]).unwrap();
    assert_eq!(git.raw(["reset", "--hard", "next"]).exit_code(), Some(128));

    git.reset_hard("next").unwrap();
    assert_eq!(git.resolve_ref("HEAD").unwrap(), Some(first.clone()));
    git.reset_hard(&second).unwrap();

    git.checkout("next", &CheckoutOptions::new()).unwrap();
    assert_eq!(git.current_branch().unwrap().as_deref(), Some("next"));
    git.checkout("main", &CheckoutOptions::new()).unwrap();
    git.checkout("next", &CheckoutOptions::new().branch("from-next"))
        .unwrap();
    assert_eq!(git.resolve_ref("HEAD").unwrap(), Some(first));
}

#[test]
fn checkout_refuses_a_file_name_instead_of_restoring_the_file() {
    let repo = fixture();
    repo.commit("one", &[("a.md", "a\n")]).unwrap();
    write(repo.dir(), "a.md", "local change\n");
    let git = repo.git();
    assert!(git.checkout("a.md", &CheckoutOptions::new()).is_err());
    assert_eq!(
        fs::read_to_string(repo.dir().join("a.md")).unwrap(),
        "local change\n"
    );
    // An option-like ref is refused before git runs, and HEAD does not move.
    let failure = git
        .checkout("--orphan=probe", &CheckoutOptions::new())
        .unwrap_err();
    assert_eq!(failure.kind(), GitFailureKind::Refused);
    assert_eq!(git.current_branch().unwrap().as_deref(), Some("main"));
    assert_eq!(
        git.reset_hard("-x").unwrap_err().kind(),
        GitFailureKind::Refused
    );
}

#[test]
fn checkout_branches_from_a_remote_ref_with_and_without_tracking() {
    let pair = make_origin_and_checkout(&MakeOriginAndCheckoutOptions::new()).unwrap();
    let git = pair.checkout.git();
    git.checkout("origin/main", &CheckoutOptions::new().branch("tracked"))
        .unwrap();
    assert_eq!(
        git.config_get("branch.tracked.remote", None)
            .unwrap()
            .as_deref(),
        Some("origin")
    );
    git.checkout(
        "origin/main",
        &CheckoutOptions::new().branch("loose").no_track(true),
    )
    .unwrap();
    assert_eq!(git.config_get("branch.loose.remote", None).unwrap(), None);
    // -B repoints an existing branch; -b refuses it.
    assert!(
        git.checkout("main", &CheckoutOptions::new().branch("loose"))
            .is_err()
    );
    git.checkout(
        "main",
        &CheckoutOptions::new()
            .branch("loose")
            .reset_branch(true)
            .force(true),
    )
    .unwrap();
    assert_eq!(git.current_branch().unwrap().as_deref(), Some("loose"));
}

#[test]
fn repo_state_reads_each_stopped_operation_in_its_own_worktree() {
    let repo = fixture();
    let base = repo.commit("base", &[("f.txt", "base\n")]).unwrap();
    let git = repo.git();
    assert_eq!(git.repo_state().unwrap(), typed_git::RepoState::default());

    // A cherry-pick and a revert that stop on a conflict.
    git.checkout("main", &CheckoutOptions::new().branch("other"))
        .unwrap();
    let theirs = repo.commit("theirs", &[("f.txt", "theirs\n")]).unwrap();
    git.checkout("main", &CheckoutOptions::new()).unwrap();
    repo.commit("ours", &[("f.txt", "ours\n")]).unwrap();
    assert_ne!(git.raw(["cherry-pick", &theirs]).exit_code(), Some(0));
    assert!(git.repo_state().unwrap().cherry_picking);
    git.raw_checked(["cherry-pick", "--abort"]).unwrap();

    repo.commit("more", &[("f.txt", "more\n")]).unwrap();
    assert_ne!(
        git.raw(["revert", "--no-edit", "HEAD~1"]).exit_code(),
        Some(0)
    );
    assert!(git.repo_state().unwrap().reverting);
    git.raw_checked(["revert", "--abort"]).unwrap();

    // A rebase that stops.
    git.checkout("other", &CheckoutOptions::new()).unwrap();
    assert_ne!(git.raw(["rebase", "main"]).exit_code(), Some(0));
    let state = git.repo_state().unwrap();
    assert!(state.rebasing && state.detached && !state.merging);
    git.raw_checked(["rebase", "--abort"]).unwrap();

    // A linked worktree reads its own git directory, not the main one's.
    let wt = tempfile::tempdir().unwrap();
    let wt_path = wt.path().join("wt");
    git.raw_checked([
        "worktree".as_ref(),
        "add".as_ref(),
        "--detach".as_ref(),
        wt_path.as_os_str(),
        base.as_ref(),
    ] as [&std::ffi::OsStr; 5])
        .unwrap();
    assert_ne!(git.raw(["merge", "--no-edit", "main"]).exit_code(), Some(0));
    assert!(git.repo_state().unwrap().merging);
    let linked = git.at(&wt_path).repo_state().unwrap();
    assert!(!linked.merging && linked.detached);
    git.raw_checked(["merge", "--abort"]).unwrap();
}

#[test]
fn outside_a_repository_every_query_fails_rather_than_reading_as_empty() {
    let (_dir, git) = outside();
    for failure in [
        git.status_porcelain(&[]).unwrap_err(),
        git.status_entries(false).unwrap_err(),
        git.status_report(&StatusReportOptions::new()).unwrap_err(),
        git.is_dirty(&[]).unwrap_err(),
        git.repo_state().unwrap_err(),
        git.check_ignore(&["a.md"]).unwrap_err(),
        git.ls_files(&LsFilesOptions::new()).unwrap_err(),
        git.ls_files_unmerged().unwrap_err(),
        git.submodules().unwrap_err(),
    ] {
        assert_eq!(failure.kind(), GitFailureKind::NotARepo, "{failure}");
    }
}
