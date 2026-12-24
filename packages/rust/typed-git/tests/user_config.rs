//! Git settings a person can have, and states a checkout can be in, that must
//! not change what a verb answers. Real git, in throwaway repositories. The
//! TypeScript twin's cases are in `user-config.test.ts`.

#[cfg(unix)]
mod common;

use std::fs;
#[cfg(unix)]
use std::path::{Path, PathBuf};

#[cfg(unix)]
use common::real;
use typed_git::testing::{
    GitFixture, MakeBareAndWorkerOptions, MakeGitFixtureOptions, MakeOriginAndCheckoutOptions,
    make_bare_and_worker, make_git_fixture, make_origin_and_checkout,
};
use typed_git::{
    AddOptions, CallOptions, CheckoutOptions, CommitMessage, CommitOptions, Git, GitFailureKind,
    HasStagedChangesOptions, MergeOptions, MergeOutcome, RebaseOptions, RebaseOutcome,
};
#[cfg(unix)]
use typed_git::{LogOptions, ReflogOptions};

fn repo() -> GitFixture {
    make_git_fixture(&MakeGitFixtureOptions::new()).unwrap()
}

fn config(git: &Git, key: &str, value: &str) {
    git.raw_checked(["config", key, value]).unwrap();
}

/// An executable script in the fixture.
#[cfg(unix)]
fn script(path: &Path, text: &str) {
    use std::os::unix::fs::PermissionsExt;
    fs::write(path, text).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

/// A commit with a made-up signature, on `main`, and a stand-in for gpg:
/// under `log.showSignature` git prints what it says on stderr before the
/// commit.
#[cfg(unix)]
fn signed_commit(fx: &GitFixture) -> String {
    fx.commit("first", &[("a.md", "a\n")]).unwrap();
    let git = fx.git();
    let tree = git.resolve_ref("HEAD^{tree}").unwrap().unwrap();
    let commit = format!(
        "tree {tree}\nauthor A <a@example.invalid> 1577836800 +0000\n\
         committer A <a@example.invalid> 1577836800 +0000\n\
         gpgsig -----BEGIN PGP SIGNATURE-----\n \n made up\n -----END PGP SIGNATURE-----\n\
         \nsigned\n"
    );
    let made = git
        .with_call(&CallOptions::new().input(commit))
        .raw_checked(["hash-object", "-t", "commit", "-w", "--stdin"])
        .unwrap();
    let sha = made.stdout_lossy().trim().to_string();
    git.reset_hard(&sha).unwrap();
    config(git, "log.showSignature", "true");
    let gpg = fx.dir().join("gpg.sh");
    script(&gpg, "#!/bin/sh\necho checked >&2\nexit 1\n");
    config(git, "gpg.program", &gpg.to_string_lossy());
    sha
}

#[cfg(unix)]
#[test]
fn log_show_signature_adds_no_signature_check_to_the_log_verbs() {
    let fx = repo();
    let sha = signed_commit(&fx);
    let git = fx.git();
    // The setting does change a plain `git log`.
    let plain = git.raw_checked(["log", "-1", "--format=%s"]).unwrap();
    assert_ne!(plain.stdout_lossy(), "signed\n");

    assert_eq!(git.log_subject("HEAD").unwrap().as_deref(), Some("signed"));
    let opts = LogOptions::new().format("%H");
    assert_eq!(git.log(&opts).unwrap(), format!("{sha}\n"));
    assert_eq!(git.log_lines(&opts).unwrap(), [sha.as_str()]);
    let short = git.short_sha("HEAD", None).unwrap().unwrap();
    assert_eq!(
        git.log_oneline(&LogOptions::new()).unwrap(),
        [format!("{short} signed")]
    );
    let entries = git.reflog("HEAD", &ReflogOptions::new()).unwrap();
    assert_eq!(entries[0].sha, sha);
}

#[test]
fn a_change_staged_outside_the_cwd_counts_under_diff_relative() {
    let fx = repo();
    fx.commit("first", &[("sub/in.md", "in\n"), ("top.md", "top\n")])
        .unwrap();
    config(fx.git(), "diff.relative", "true");
    fs::write(fx.dir().join("top.md"), "top2\n").unwrap();
    fx.git().add(&["top.md"], &AddOptions::new()).unwrap();
    let below = fx.git().at(fx.dir().join("sub"));
    assert!(
        below
            .has_staged_changes(&HasStagedChangesOptions::new())
            .unwrap()
    );
    // `revert_only` commits the whole index, so it must see that change.
    let refused = below.revert_only("HEAD", "undo", None).unwrap_err();
    assert!(refused.message().contains("staged"), "{refused}");
}

#[test]
fn branches_are_one_per_name_under_column_ui() {
    let fx = repo();
    fx.commit("first", &[("a.md", "a\n")]).unwrap();
    let git = fx.git();
    for name in ["topic", "zed"] {
        git.raw_checked(["branch", name]).unwrap();
    }
    config(git, "column.ui", "always");
    assert_eq!(git.branches(None).unwrap(), ["main", "topic", "zed"]);
    assert!(git.branch_exists("topic").unwrap());
}

#[test]
fn a_detached_head_is_not_a_branch() {
    let fx = repo();
    let sha = fx.commit("first", &[("a.md", "a\n")]).unwrap();
    let git = fx.git();
    git.checkout(&sha, &CheckoutOptions::new()).unwrap();
    assert_eq!(git.current_branch().unwrap(), None);
    assert_eq!(git.branches(None).unwrap(), ["main"]);
}

/// A hook that refuses, for the commit of a merge.
#[cfg(unix)]
fn refusing_hook(fx: &GitFixture, name: &str) {
    let hooks = fx.dir().join("own-hooks");
    fs::create_dir_all(&hooks).unwrap();
    script(&hooks.join(name), "#!/bin/sh\necho refused >&2\nexit 1\n");
    config(fx.git(), "core.hooksPath", &hooks.to_string_lossy());
}

#[cfg(unix)]
#[test]
fn a_clean_merge_a_hook_refuses_is_a_failure_not_a_conflict() {
    for hook in ["pre-merge-commit", "commit-msg"] {
        let fx = repo();
        let lines = |first: &str, last: &str| format!("{first}\nb\nc\nd\ne\nf\n{last}\n");
        fx.commit("base", &[("f.md", &lines("a", "g"))]).unwrap();
        let git = fx.git();
        git.checkout("main", &CheckoutOptions::new().branch("topic"))
            .unwrap();
        fx.commit("theirs", &[("f.md", &lines("a", "G"))]).unwrap();
        git.checkout("main", &CheckoutOptions::new()).unwrap();
        fx.commit("ours", &[("f.md", &lines("A", "g"))]).unwrap();
        refusing_hook(&fx, hook);

        // Both sides changed `f.md`, so git prints "Auto-merging f.md".
        let failure = git.merge("topic", &MergeOptions::new()).unwrap_err();
        assert_eq!(failure.kind(), GitFailureKind::Exit, "{hook}");
        assert_eq!(failure.message(), "refused", "{hook}");
        assert!(git.repo_state().unwrap().merging, "{hook}");
        git.merge_abort().unwrap();
    }
}

#[test]
fn a_rebase_stopped_by_an_untracked_file_is_a_failure_not_a_conflict() {
    for backend in ["merge", "apply"] {
        stopped_by_an_untracked_file(backend);
    }
}

fn stopped_by_an_untracked_file(backend: &str) {
    let fx = repo();
    fx.commit("base", &[("f.md", "base\n"), ("k.md", "k\n")])
        .unwrap();
    let git = fx.git();
    git.checkout("main", &CheckoutOptions::new().branch("topic"))
        .unwrap();
    // A rebase prints subjects, so one that reads like git's own words.
    fx.commit("one: needs merge", &[("f.md", "topic\n")])
        .unwrap();
    fx.commit("two", &[("new.md", "new\n")]).unwrap();
    git.checkout("main", &CheckoutOptions::new()).unwrap();
    fx.commit("moved", &[("f.md", "main\n")]).unwrap();
    git.checkout("topic", &CheckoutOptions::new()).unwrap();
    config(git, "rebase.backend", backend);
    // Without its pin, this hides the apply backend's conflict report.
    config(git, "merge.verbosity", "0");

    let RebaseOutcome::Conflict(stopped) = git.rebase("main", &RebaseOptions::new()).unwrap()
    else {
        panic!("expected a conflict");
    };
    assert_eq!(stopped.conflicts, ["f.md"]);
    // Continued with the path still unmerged, it is a conflict still.
    assert!(matches!(
        git.rebase_continue().unwrap(),
        RebaseOutcome::Conflict(_)
    ));
    // Resolved, but the next commit adds a file that is there untracked.
    fs::write(fx.dir().join("f.md"), "both\n").unwrap();
    git.add(&["f.md"], &AddOptions::new()).unwrap();
    // First, an unstaged change to another file: git's words speak of
    // conflicts, and there is none.
    fs::write(fx.dir().join("k.md"), "edited\n").unwrap();
    let failure = git.rebase_continue().unwrap_err();
    assert_eq!(failure.kind(), GitFailureKind::Exit, "{backend}");
    fs::write(fx.dir().join("k.md"), "k\n").unwrap();
    fs::write(fx.dir().join("new.md"), "mine\n").unwrap();
    let failure = git.rebase_continue().unwrap_err();
    assert_eq!(failure.kind(), GitFailureKind::Exit, "{backend}");
    assert!(git.ls_files_unmerged().unwrap().is_empty());
    fs::remove_file(fx.dir().join("new.md")).unwrap();
    git.rebase_abort().unwrap();
}

#[test]
fn a_conflict_is_one_with_the_apply_backend_and_without_a_readable_path() {
    let fx = repo();
    fx.commit("base", &[("f.md", "base\n"), ("r.md", "one\ntwo\nthree\n")])
        .unwrap();
    let git = fx.git();
    git.checkout("main", &CheckoutOptions::new().branch("topic"))
        .unwrap();
    fx.commit("theirs", &[("f.md", "topic\n")]).unwrap();
    git.checkout("main", &CheckoutOptions::new()).unwrap();
    fx.commit("ours", &[("f.md", "main\n")]).unwrap();
    git.checkout("topic", &CheckoutOptions::new()).unwrap();
    let apply = git.with_call(&CallOptions::new().config("rebase.backend", "apply"));
    assert!(matches!(
        apply.rebase("main", &RebaseOptions::new()).unwrap(),
        RebaseOutcome::Conflict(_)
    ));
    git.rebase_abort().unwrap();

    // Renamed to two names: git's report names no path this reads.
    for (branch, to) in [("left", "l.md"), ("right", "r2.md")] {
        git.checkout("main", &CheckoutOptions::new().branch(branch))
            .unwrap();
        git.raw_checked(["mv", "r.md", to]).unwrap();
        git.commit(&CommitMessage::subject(branch), &CommitOptions::new())
            .unwrap();
    }
    let MergeOutcome::Conflict(conflict) = git.merge("left", &MergeOptions::new()).unwrap() else {
        panic!("expected a conflict");
    };
    assert!(conflict.conflicts.is_empty(), "{conflict:?}");
    assert!(!git.ls_files_unmerged().unwrap().is_empty());
}

/// Windows drops a trailing space from a folder's name.
#[cfg(unix)]
#[test]
fn a_folder_name_that_ends_in_a_space_is_read_whole() {
    let parent = tempfile::tempdir().unwrap();
    let dir = parent.path().join("spaced ");
    let fx = make_git_fixture(&MakeGitFixtureOptions::new().dir(&dir)).unwrap();
    let git = fx.git();
    let top = real(&dir);
    assert_eq!(git.top_level().unwrap(), Some(top.clone()));
    assert_eq!(git.git_dir().unwrap(), Some(top.join(".git")));
    assert_eq!(git.main_checkout().unwrap(), Some(top.clone()));

    let bare_dir = parent.path().join("bare ");
    let bare = make_git_fixture(&MakeGitFixtureOptions::new().dir(&bare_dir).bare(true)).unwrap();
    assert_eq!(bare.git().git_dir().unwrap(), Some(real(&bare_dir)));
    assert_eq!(bare.git().git_common_dir().unwrap(), Some(real(&bare_dir)));
}

/// `to`, an absolute path, as a path relative to this process's directory.
/// Unix only: on Windows the two can be on different drives.
#[cfg(unix)]
fn relative_to_here(to: &Path) -> PathBuf {
    let up = real(&std::env::current_dir().unwrap())
        .components()
        .skip(1)
        .map(|_| "..")
        .collect::<PathBuf>();
    up.join(real(to).strip_prefix("/").unwrap())
}

/// A client can be given a directory relative to the process's own, and git
/// runs in that directory, so a path the client joins to it must not reach
/// git still relative.
#[cfg(unix)]
#[test]
fn a_relative_client_directory_is_joined_once() {
    let pair = make_origin_and_checkout(&MakeOriginAndCheckoutOptions::new()).unwrap();
    let dir = pair.checkout.dir();
    let git = Git::new(relative_to_here(dir));

    let made = git.worktree_create(".wt", "job", "job", None).unwrap();
    assert!(made.is_absolute(), "{}", made.display());
    assert_eq!(real(&made), real(&dir.join(".wt/job")));
    assert!(git.worktree_is_healthy(&made).unwrap());
    git.worktree_discard(".wt/job").unwrap();
    assert!(!dir.join(".wt/job").exists());

    let scratch = tempfile::tempdir().unwrap();
    let url = pair.origin.dir().to_str().unwrap();
    let git = Git::new(relative_to_here(scratch.path()));
    let first = git.cached_checkout(url, "cache", None).unwrap();
    assert!(first.cloned);
    assert!(scratch.path().join("cache/README.md").exists());
    let again = git.cached_checkout(url, "cache", None).unwrap();
    assert_eq!((again.sha, again.cloned), (first.sha, false));
}

/// `init` and `clone` read git's config too, so an identity that names a
/// config file must reach them.
#[test]
fn fixtures_init_and_clone_under_their_identity() {
    let parent = tempfile::tempdir().unwrap();
    let template = parent.path().join("template");
    fs::create_dir_all(&template).unwrap();
    fs::write(template.join("from-template"), "").unwrap();
    let global = parent.path().join("gitconfig");
    fs::write(&global, "").unwrap();
    let setup = Git::new(parent.path());
    for (key, value) in [
        ("init.templateDir", template.to_str().unwrap()),
        ("clone.defaultRemoteName", "upstream"),
    ] {
        setup
            .raw_checked(["config", "--file", global.to_str().unwrap(), key, value])
            .unwrap();
    }
    let identity = || {
        typed_git::testing::IDENTITY
            .into_iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .chain([(
                "GIT_CONFIG_GLOBAL".to_string(),
                global.to_str().unwrap().to_string(),
            )])
    };
    // A `GIT_TEMPLATE_DIR` in the environment outranks the setting.
    if std::env::var_os("GIT_TEMPLATE_DIR").is_some() {
        return;
    }
    let pair = make_origin_and_checkout(&MakeOriginAndCheckoutOptions::new().identity(identity()))
        .unwrap();
    assert!(pair.origin.dir().join(".git/from-template").exists());
    assert!(pair.checkout.dir().join(".git/from-template").exists());
    assert_eq!(pair.checkout.git().remotes().unwrap(), ["upstream"]);
    let pair = make_bare_and_worker(&MakeBareAndWorkerOptions::new().identity(identity())).unwrap();
    assert!(pair.bare.dir().join("from-template").exists());
}
