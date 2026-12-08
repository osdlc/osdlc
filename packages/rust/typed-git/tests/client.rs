//! The `Git` client on real git, in throwaway repositories.

use std::fs;
use std::path::{Path, PathBuf};

use typed_git::testing::{
    FixtureCommit, MakeBareAndWorkerOptions, MakeGitFixtureOptions, MakeOriginAndCheckoutOptions,
    make_bare_and_worker, make_git_fixture, make_origin_and_checkout,
};
use typed_git::{
    CallOptions, ConfigScope, DiscoverCheckoutsOptions, GIT_FLOOR, Git, GitFailureKind, SoftResult,
    checkout_root, discover_checkouts,
};

/// `path` as git prints it: symlinks resolved (a macOS temp dir is under
/// `/private`).
fn real(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap()
}

fn outside() -> (tempfile::TempDir, Git) {
    let dir = tempfile::tempdir().unwrap();
    let git = Git::new(dir.path());
    (dir, git)
}

#[test]
fn the_probe_reads_a_supported_git() {
    let (_dir, git) = outside();
    let version = git.version().unwrap();
    assert!(version.release >= GIT_FLOOR, "{version:?}");
}

#[test]
fn outside_a_repository_queries_answer_absence_and_others_fail() {
    let (_dir, git) = outside();
    assert_eq!(git.top_level().unwrap(), None);
    assert_eq!(git.git_dir().unwrap(), None);
    assert_eq!(git.git_common_dir().unwrap(), None);
    assert_eq!(git.main_checkout().unwrap(), None);
    // As in the twin, only "no commits yet" is an answer: outside a
    // repository `has_history` fails, and `soft` folds that to `false`.
    assert_eq!(
        git.has_history().unwrap_err().kind(),
        GitFailureKind::NotARepo
    );
    assert!(!git.has_history().soft().unwrap());

    let failure = git.current_branch().unwrap_err();
    assert_eq!(failure.kind(), GitFailureKind::NotARepo);
    assert_eq!(failure.kind().as_str(), "not-a-repo");
    assert!(failure.to_string().starts_with("git branch: "), "{failure}");
    assert_eq!(git.current_branch().soft().unwrap(), None);
}

#[test]
fn an_empty_repository_has_no_history_but_a_branch() {
    let repo = make_git_fixture(&MakeGitFixtureOptions::new().initial_branch("trunk")).unwrap();
    let git = repo.git();
    assert_eq!(git.top_level().unwrap(), Some(real(repo.dir())));
    assert_eq!(git.git_dir().unwrap(), Some(real(repo.dir()).join(".git")));
    assert_eq!(
        git.git_common_dir().unwrap(),
        Some(real(repo.dir()).join(".git"))
    );
    assert_eq!(git.main_checkout().unwrap(), Some(real(repo.dir())));
    assert!(!git.has_history().unwrap());
    assert_eq!(git.resolve_ref("HEAD").unwrap(), None);
    assert_eq!(git.current_branch().unwrap().as_deref(), Some("trunk"));
    assert_eq!(
        git.symbolic_ref("HEAD").unwrap().as_deref(),
        Some("refs/heads/trunk")
    );
    assert!(git.branches(None).unwrap().is_empty());
}

#[test]
fn refs_and_objects_after_commits() {
    let repo = make_git_fixture(&MakeGitFixtureOptions::new()).unwrap();
    let first = repo.commit("first", &[("a.txt", "a\n")]).unwrap();
    let second = repo
        .commit_with(
            "second",
            &[("b/c.txt", "c\n")],
            &FixtureCommit::new().date("2021-06-01T00:00:00+0000"),
        )
        .unwrap();
    assert_ne!(first, second);
    let git = repo.git();
    git.raw_checked(["branch", "feature/x", &first]).unwrap();

    assert!(git.has_history().unwrap());
    assert_eq!(git.resolve_ref("HEAD").unwrap(), Some(second.clone()));
    assert_eq!(git.resolve_ref("feature/x").unwrap(), Some(first.clone()));
    assert_eq!(git.resolve_ref("nope").unwrap(), None);
    assert_eq!(git.rev_parse(["HEAD~1"]).unwrap(), Some(first.clone()));
    assert_eq!(git.head_ref().unwrap().as_deref(), Some("main"));
    assert_eq!(git.branches(None).unwrap(), ["feature/x", "main"]);
    assert_eq!(git.branches(Some("feature/*")).unwrap(), ["feature/x"]);
    assert!(git.branch_exists("feature/x").unwrap());
    assert!(!git.branch_exists("feature").unwrap());
    assert!(git.object_exists(&first).unwrap());
    assert!(!git.object_exists(&"0".repeat(40)).unwrap());
    assert!(!git.object_exists("no-such-rev").unwrap());

    git.raw_checked(["checkout", "--quiet", "--detach", "HEAD"])
        .unwrap();
    assert_eq!(git.current_branch().unwrap(), None);
    assert_eq!(git.symbolic_ref("HEAD").unwrap(), None);
}

#[test]
fn option_like_arguments_are_refused_before_git_runs() {
    let repo = make_git_fixture(&MakeGitFixtureOptions::new()).unwrap();
    let failure = repo.git().resolve_ref("--all").unwrap_err();
    assert_eq!(failure.kind(), GitFailureKind::Refused);
    assert_eq!(failure.exit_code(), None);
    assert!(
        failure.to_string().contains("must not start with"),
        "{failure}"
    );
    // `soft` keeps a refusal: it is a caller bug, not an absence.
    assert!(repo.git().resolve_ref("--all").soft().is_err());
}

#[test]
fn config_reads_by_scope_and_type() {
    let repo = make_git_fixture(&MakeGitFixtureOptions::new()).unwrap();
    let git = repo.git();
    git.raw_checked(["config", "fixture.flag", "yes"]).unwrap();
    git.raw_checked(["config", "--add", "fixture.many", "one"])
        .unwrap();
    git.raw_checked(["config", "--add", "fixture.many", "two words"])
        .unwrap();

    assert_eq!(
        git.config_get("fixture.flag", None).unwrap().as_deref(),
        Some("yes")
    );
    assert_eq!(
        git.config_get("fixture.flag", Some(ConfigScope::Local))
            .unwrap()
            .as_deref(),
        Some("yes")
    );
    assert_eq!(git.config_get("fixture.missing", None).unwrap(), None);
    assert_eq!(
        git.config_get_all("fixture.many", None).unwrap(),
        ["one", "two words"]
    );
    assert!(
        git.config_get_all("fixture.missing", None)
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        git.config_get_bool("fixture.flag", None).unwrap(),
        Some(true)
    );
    assert_eq!(
        git.config_get_bool("commit.gpgsign", None).unwrap(),
        Some(false)
    );
    assert_eq!(git.config_get_bool("fixture.missing", None).unwrap(), None);
    // A client's `-c` setting reads back on every call.
    let configured = git.clone().with_config("fixture.flag", "no");
    assert_eq!(
        configured.config_get_bool("fixture.flag", None).unwrap(),
        Some(false)
    );
    assert_eq!(
        git.config_get("no-dot", None).unwrap_err().kind(),
        GitFailureKind::Refused
    );
}

#[test]
fn per_call_env_reaches_git() {
    let repo = make_git_fixture(&MakeGitFixtureOptions::new()).unwrap();
    let git = repo.git().with_call(
        &CallOptions::new()
            .env("GIT_CONFIG_COUNT", "1")
            .env("GIT_CONFIG_KEY_0", "fixture.from-env")
            .env("GIT_CONFIG_VALUE_0", "here"),
    );
    assert_eq!(
        git.config_get("fixture.from-env", None).unwrap().as_deref(),
        Some("here")
    );
    assert_eq!(
        repo.git().config_get("fixture.from-env", None).unwrap(),
        None
    );
}

#[test]
fn a_linked_worktree_finds_its_main_checkout() {
    let repo = make_git_fixture(&MakeGitFixtureOptions::new()).unwrap();
    repo.commit("first", &[]).unwrap();
    let linked = tempfile::tempdir().unwrap();
    let path = linked.path().join("wt");
    repo.git()
        .raw_checked([
            "worktree".as_ref(),
            "add".as_ref(),
            "-b".as_ref(),
            "side".as_ref(),
            path.as_os_str(),
        ] as [&std::ffi::OsStr; 5])
        .unwrap();

    let git = repo.git().at(&path);
    assert_eq!(git.top_level().unwrap(), Some(real(&path)));
    assert_eq!(
        git.git_common_dir().unwrap(),
        Some(real(repo.dir()).join(".git"))
    );
    assert_eq!(git.main_checkout().unwrap(), Some(real(repo.dir())));
    assert_eq!(git.current_branch().unwrap().as_deref(), Some("side"));
    assert_eq!(
        checkout_root(path.join("deeper/file.txt")),
        Some(path.clone())
    );

    let worktrees = repo.git().worktrees().unwrap();
    assert_eq!(worktrees.len(), 2);
    assert_eq!(worktrees[0].path, real(repo.dir()));
    assert_eq!(worktrees[0].branch.as_deref(), Some("main"));
    assert_eq!(worktrees[1].path, real(&path));
    assert_eq!(worktrees[1].branch.as_deref(), Some("side"));
    assert!(!worktrees[1].bare && !worktrees[1].detached);

    let found = discover_checkouts(linked.path(), DiscoverCheckoutsOptions::new());
    assert_eq!(found, [path]);
}

#[test]
fn a_separate_git_dir_resolves_through_core_worktree_or_the_binding() {
    let parent = tempfile::tempdir().unwrap();
    let store = parent.path().join("store");
    let work = parent.path().join("work");
    Git::new(parent.path())
        .raw_checked([
            "init".as_ref(),
            "--quiet".as_ref(),
            "--separate-git-dir".as_ref(),
            store.as_os_str(),
            work.as_os_str(),
        ] as [&std::ffi::OsStr; 5])
        .unwrap();
    let git = Git::new(&work);
    assert_eq!(git.git_dir().unwrap(), Some(real(&store)));
    assert_eq!(git.main_checkout().unwrap(), Some(real(&work)));

    // Bound to the store from elsewhere, it still knows the work tree.
    let bound = Git::new(parent.path())
        .with_git_dir(&store)
        .with_work_tree(&work);
    assert_eq!(bound.top_level().unwrap(), Some(real(&work)));
    assert_eq!(bound.git_dir().unwrap(), Some(real(&store)));
}

#[test]
fn a_bare_store_has_no_top_level_and_no_main_checkout() {
    let pair = make_bare_and_worker(&MakeBareAndWorkerOptions::new()).unwrap();
    let bare = pair.bare.git();
    assert_eq!(bare.git_dir().unwrap(), Some(real(pair.bare.dir())));
    assert_eq!(bare.git_common_dir().unwrap(), Some(real(pair.bare.dir())));
    assert_eq!(bare.main_checkout().unwrap(), None);
    let worktrees = bare.worktrees().unwrap();
    assert_eq!(worktrees.len(), 1);
    assert!(worktrees[0].bare);

    assert_eq!(
        pair.worker
            .git()
            .config_get("remote.origin.url", None)
            .unwrap(),
        Some(pair.bare.dir().to_string_lossy().into_owned())
    );
    let parent = pair.parent.clone();
    drop(pair);
    assert!(!parent.exists());
}

#[test]
fn an_origin_and_its_checkout() {
    let pair = make_origin_and_checkout(
        &MakeOriginAndCheckoutOptions::new()
            .initial_branch("trunk")
            .files([("x/y.txt", "y\n")]),
    )
    .unwrap();
    let origin_head = pair.origin.git().resolve_ref("HEAD").unwrap();
    assert!(origin_head.is_some());
    assert_eq!(
        pair.checkout.git().resolve_ref("HEAD").unwrap(),
        origin_head
    );
    assert_eq!(
        pair.checkout.git().current_branch().unwrap().as_deref(),
        Some("trunk")
    );
    assert!(pair.checkout.dir().join("x/y.txt").is_file());
    assert_eq!(
        pair.checkout.git().resolve_ref("origin/trunk").unwrap(),
        origin_head
    );
}

#[test]
fn raw_keeps_bytes_and_raw_checked_fails_on_a_non_zero_exit() {
    let repo = make_git_fixture(&MakeGitFixtureOptions::new()).unwrap();
    repo.commit("first", &[("bin", "\u{0}\u{ff}")]).unwrap();
    let shown = repo.git().raw(["show", "HEAD:bin"]);
    assert_eq!(shown.exit_code(), Some(0));
    assert_eq!(shown.stdout, "\u{0}\u{ff}".as_bytes());

    let failure = repo
        .git()
        .raw_checked(["show", "HEAD:missing"])
        .unwrap_err();
    assert_eq!(failure.exit_code(), Some(128));
    assert_eq!(failure.kind(), GitFailureKind::Exit);
}

#[test]
fn a_client_crosses_threads() {
    fn send_sync<T: Send + Sync>() {}
    send_sync::<Git>();
    let repo = make_git_fixture(&MakeGitFixtureOptions::new()).unwrap();
    let git = repo.git().clone();
    let branch = std::thread::spawn(move || git.current_branch())
        .join()
        .unwrap();
    assert_eq!(branch.unwrap().as_deref(), Some("main"));
}
