//! The write, integration, worktree and submodule verbs on real git, in
//! throwaway repositories. The TypeScript twin's cases for them are in
//! `integration.test.ts`, `verb-options.test.ts` and `client.test.ts`.

mod common;

use std::fs;
use std::path::Path;

use common::real;
use typed_git::testing::{GitFixture, MakeGitFixtureOptions, make_git_fixture};
use typed_git::{
    CommitMessage, CommitOptions, ConfigScope, GIT_FLOOR, GcOptions, Git, GitFailureKind,
    IntegrationConflict, MergeOptions, MergeOutcome, RebaseOptions, RebaseOutcome,
    WorktreeAddOptions, WorktreePruneOptions,
};

fn repo() -> GitFixture {
    make_git_fixture(&MakeGitFixtureOptions::new()).unwrap()
}

fn write(dir: &Path, path: &str, text: &str) {
    let path = dir.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn out(git: &Git, args: &[&str]) -> String {
    git.raw_checked(args).unwrap().stdout_lossy().into_owned()
}

/// Paths staged now (`diff --cached --name-only`).
fn staged(git: &Git) -> Vec<String> {
    out(git, &["diff", "--cached", "--name-only"])
        .lines()
        .map(str::to_string)
        .collect()
}

/// Unmerged paths, each once.
fn unmerged(git: &Git) -> Vec<String> {
    let mut paths: Vec<String> = out(git, &["diff", "--name-only", "--diff-filter=U"])
        .lines()
        .map(str::to_string)
        .collect();
    paths.dedup();
    paths
}

/// Commits `files` on branch `name`, made (or reset) at `from`.
fn branch_with(fx: &GitFixture, name: &str, from: &str, files: &[(&str, &str)]) -> String {
    fx.git()
        .raw_checked(["checkout", "--quiet", "-B", name, from])
        .unwrap();
    fx.commit(&format!("{name} change"), files).unwrap()
}

fn checkout(fx: &GitFixture, name: &str) {
    fx.git().raw_checked(["checkout", "--quiet", name]).unwrap();
}

/// A repository with a directory `next/` on `main` and a branch `next`: a
/// name git reads as both a revision and a path unless `--` separates them.
fn with_folder_named_like_a_branch() -> GitFixture {
    let fx = repo();
    fx.commit("base", &[("a.md", "a\n")]).unwrap();
    fx.git().raw_checked(["branch", "next"]).unwrap();
    fx.commit("folder", &[("next/f.md", "f\n")]).unwrap();
    fx
}

// ── commit ──────────────────────────────────────────────────────────────────

#[test]
fn commit_with_a_subject_and_body() {
    let fx = repo();
    let git = fx.git();
    write(fx.dir(), "f.md", "x\n");
    git.raw_checked(["add", "--", "f.md"]).unwrap();
    git.commit(
        &CommitMessage::subject_and_body("subject", "body text"),
        &CommitOptions::new(),
    )
    .unwrap();
    assert_eq!(
        out(git, &["log", "--format=%B", "-1"]),
        "subject\n\nbody text\n\n"
    );
}

#[test]
fn a_stdin_message_is_stored_with_one_trailing_newline() {
    let fx = repo();
    let git = fx.git();
    for (msg, stored) in [
        (
            "stdin subject\n\nstdin body",
            "stdin subject\n\nstdin body\n",
        ),
        ("stdin two\n\nbody two\n", "stdin two\n\nbody two\n"),
    ] {
        write(fx.dir(), "stdin.txt", msg);
        git.raw_checked(["add", "--", "stdin.txt"]).unwrap();
        git.commit(&CommitMessage::stdin(msg), &CommitOptions::new())
            .unwrap();
        let object = out(git, &["cat-file", "commit", "HEAD"]);
        assert!(object.ends_with(&format!("\n\n{stored}")), "{object:?}");
    }
}

#[test]
fn commit_with_paths_commits_only_those_and_leaves_the_rest_staged() {
    let fx = repo();
    let git = fx.git();
    fx.commit("first", &[("a.md", "one\n"), ("b.md", "one\n")])
        .unwrap();
    write(fx.dir(), "a.md", "two\n");
    write(fx.dir(), "b.md", "two\n");
    git.raw_checked(["add", "--", "a.md", "b.md"]).unwrap();
    git.commit(
        &CommitMessage::subject("only a"),
        &CommitOptions::new().paths(["a.md"]),
    )
    .unwrap();
    assert_eq!(
        out(
            git,
            &["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"]
        ),
        "a.md\n"
    );
    assert_eq!(staged(git), ["b.md"]);

    git.commit(
        &CommitMessage::stdin("then b\n"),
        &CommitOptions::new().paths(["b.md"]),
    )
    .unwrap();
    assert_eq!(out(git, &["log", "-1", "--format=%s"]), "then b\n");
    assert!(staged(git).is_empty());
}

#[test]
fn nothing_to_commit_and_a_rejecting_hook_fail_with_the_reason_in_the_detail() {
    let fx = repo();
    let git = fx.git();
    fx.commit("first", &[("a.md", "one\n")]).unwrap();
    let err = git
        .commit(&CommitMessage::subject("empty"), &CommitOptions::new())
        .unwrap_err();
    assert_eq!(err.kind(), GitFailureKind::Exit);
    assert!(err.detail().unwrap_or("").contains("nothing"), "{err:?}");

    let hooks = fx.dir().join(".git/test-hooks");
    write(
        &hooks,
        "pre-commit",
        "#!/bin/sh\necho hook says no\nexit 1\n",
    );
    make_executable(&hooks.join("pre-commit"));
    let hooked = git.with_call(&typed_git::CallOptions::new().config("core.hooksPath", &hooks));
    let err = hooked
        .commit(
            &CommitMessage::subject("blocked"),
            &CommitOptions::new().allow_empty(true),
        )
        .unwrap_err();
    assert!(
        err.detail().unwrap_or("").contains("hook says no"),
        "{err:?}"
    );
    hooked
        .commit(
            &CommitMessage::subject("skipped"),
            &CommitOptions::new().allow_empty(true).no_verify(true),
        )
        .unwrap();
}

#[cfg(unix)]
fn make_executable(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

#[cfg(not(unix))]
fn make_executable(_: &Path) {}

#[test]
fn an_unborn_head_has_an_answer_and_the_first_commit_gives_it_a_sha() {
    let fx = repo();
    let git = fx.git();
    assert_eq!(git.resolve_ref("HEAD").unwrap(), None);
    assert!(!git.has_history().unwrap());
    write(fx.dir(), "a.md", "a\n");
    git.add(&["a.md"], &typed_git::AddOptions::new()).unwrap();
    let sha = git.commit_only(["a.md"], "first", None).unwrap();
    assert_eq!(git.resolve_ref("HEAD").unwrap(), Some(sha));
}

#[test]
fn commit_only_reads_paths_literally_and_takes_an_author() {
    let fx = repo();
    let git = fx.git();
    fx.commit("first", &[("a.md", "a\n")]).unwrap();
    // `[ab].md`, not `*.md`: Windows allows it as a file name.
    write(fx.dir(), "[ab].md", "glob\n");
    write(fx.dir(), "b.md", "b\n");
    write(fx.dir(), "a.md", "a2\n");
    git.raw_checked(["add", "--intent-to-add", "--", "b.md"])
        .unwrap();
    // `[ab].md` as a glob would also take a.md and b.md; read literally it
    // is one untracked file, which git refuses.
    assert!(git.commit_only(["[ab].md"], "glob", None).is_err());

    let sha = git
        .commit_only(["a.md"], "Add a", Some("Ada <ada@example.com>"))
        .unwrap();
    assert_eq!(git.resolve_ref("HEAD").unwrap().as_deref(), Some(&*sha));
    assert_eq!(
        out(git, &["log", "-1", "--format=%an <%ae>|%cn|%s"]),
        "Ada <ada@example.com>|Fixture|Add a\n"
    );
    assert_eq!(
        out(
            git,
            &["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"]
        ),
        "a.md\n"
    );
    // b.md is still only intended, [ab].md still untracked.
    assert_eq!(
        out(git, &["status", "--porcelain"]),
        " A b.md\n?? [ab].md\n"
    );
}

#[test]
fn add_all_then_commit_takes_untracked_files_too() {
    // `commit_all` as docs/guide/from-typescript.md composes it: `add --all`,
    // `commit`, HEAD's sha.
    let fx = repo();
    let git = fx.git();
    fx.commit("first", &[("a.md", "a\n")]).unwrap();
    write(fx.dir(), "a.md", "a2\n");
    write(fx.dir(), "new/b.md", "b\n");
    git.add(&[], &typed_git::AddOptions::new().all(true))
        .unwrap();
    git.commit(&CommitMessage::subject("everything"), &CommitOptions::new())
        .unwrap();
    let sha = git.resolve_ref("HEAD").unwrap().unwrap();
    assert_eq!(sha.len(), 40);
    assert_eq!(out(git, &["status", "--porcelain"]), "");
}

/// The tree after a rollback: HEAD as it was, nothing but `u.md`'s edit left.
fn assert_rolled_back(fx: &GitFixture, head: &str) {
    let git = fx.git();
    assert_eq!(git.resolve_ref("HEAD").unwrap().as_deref(), Some(head));
    assert_eq!(out(git, &["status", "--porcelain"]), " M u.md\n");
    assert_eq!(fs::read_to_string(fx.dir().join("u.md")).unwrap(), "mine\n");
    assert!(!fx.dir().join(".git/REVERT_HEAD").exists());
}

/// A pre-commit hook that prints `no` and fails, for `git` alone.
fn failing_hook(fx: &GitFixture) -> Git {
    let hooks = fx.dir().join(".git/test-hooks");
    write(&hooks, "pre-commit", "#!/bin/sh\necho no\nexit 1\n");
    make_executable(&hooks.join("pre-commit"));
    fx.git()
        .with_call(&typed_git::CallOptions::new().config("core.hooksPath", &hooks))
}

const LINES: &str = "1\n2\n3\n4\n5\n6\n7\n8\n";

#[test]
fn revert_only_reverts_a_branch_named_like_a_folder() {
    let fx = with_folder_named_like_a_branch();
    let git = fx.git();
    // `next` gets a commit of its own; main reverts it by name.
    checkout(&fx, "next");
    fx.commit("on next", &[("a.md", "next\n"), ("n.md", "n\n")])
        .unwrap();
    checkout(&fx, "main");
    git.merge("next", &MergeOptions::new()).unwrap();

    let sha = git.revert_only("next", "Undo next", None).unwrap();
    assert_eq!(git.resolve_ref("HEAD").unwrap(), sha);
    let mut changed: Vec<String> = out(
        git,
        &["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"],
    )
    .lines()
    .map(str::to_string)
    .collect();
    changed.sort();
    assert_eq!(changed, ["a.md", "n.md"]);
    assert_eq!(fs::read_to_string(fx.dir().join("a.md")).unwrap(), "a\n");
    assert_eq!(out(git, &["status", "--porcelain"]), "");
}

#[test]
fn revert_only_answers_none_for_an_empty_commit_or_one_already_undone() {
    let fx = repo();
    let git = fx.git();
    fx.commit("base", &[("a.md", "a\n")]).unwrap();
    let empty = fx.commit("empty", &[]).unwrap();
    assert_eq!(git.revert_only(&empty, "Undo", None).unwrap(), None);
    let bad = fx.commit("bad", &[("a.md", "b\n")]).unwrap();
    let head = fx.commit("undo by hand", &[("a.md", "a\n")]).unwrap();
    // git reverts it cleanly to no change, and leaves REVERT_HEAD behind.
    assert_eq!(git.revert_only(&bad, "Undo", None).unwrap(), None);
    assert_eq!(git.resolve_ref("HEAD").unwrap(), Some(head));
    assert!(!fx.dir().join(".git/REVERT_HEAD").exists());
}

#[test]
fn revert_only_refuses_anything_staged_an_unrelated_file_too_and_keeps_it() {
    for path in ["a.md", "other.md"] {
        let fx = repo();
        let git = fx.git();
        fx.commit("base", &[("a.md", "one\n")]).unwrap();
        let bad = fx.commit("bad", &[("a.md", "two\n")]).unwrap();
        write(fx.dir(), path, "staged\n");
        git.raw_checked(["add", "--", path]).unwrap();
        let before = out(git, &["status", "--porcelain"]);

        let err = git.revert_only(&bad, "Undo", None).unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Exit, "{path}");
        assert_eq!(
            err.message(),
            "typed-git: revert_only: changes are staged; commit or unstage them first"
        );
        assert_eq!(git.resolve_ref("HEAD").unwrap(), Some(bad), "{path}");
        assert_eq!(out(git, &["status", "--porcelain"]), before, "{path}");
        assert!(!fx.dir().join(".git/REVERT_HEAD").exists(), "{path}");
    }
}

#[test]
fn a_revert_only_conflict_rolls_back_and_keeps_an_unstaged_edit_to_another_file() {
    let fx = repo();
    let git = fx.git();
    fx.commit("base", &[("a.md", "one\n"), ("u.md", "u\n")])
        .unwrap();
    let bad = fx.commit("bad", &[("a.md", "two\n")]).unwrap();
    let head = fx.commit("later", &[("a.md", "three\n")]).unwrap();
    write(fx.dir(), "u.md", "mine\n");

    let err = git.revert_only(&bad, "Undo", None).unwrap_err();
    assert_eq!(err.exit_code(), Some(1));
    assert_eq!(
        fs::read_to_string(fx.dir().join("a.md")).unwrap(),
        "three\n"
    );
    assert_rolled_back(&fx, &head);
}

#[test]
fn a_revert_only_modify_delete_conflict_rolls_back() {
    let fx = repo();
    let git = fx.git();
    fx.commit("base", &[("a.md", "a\n"), ("f.md", "f\n"), ("u.md", "u\n")])
        .unwrap();
    let bad = fx
        .commit("bad", &[("a.md", "a2\n"), ("f.md", "f2\n")])
        .unwrap();
    fs::remove_file(fx.dir().join("f.md")).unwrap();
    let head = fx.commit("delete f", &[]).unwrap();
    write(fx.dir(), "u.md", "mine\n");

    // git stops with `DU f.md` beside a staged a.md.
    let err = git.revert_only(&bad, "Undo", None).unwrap_err();
    assert_eq!(err.exit_code(), Some(1));
    assert!(!fx.dir().join("f.md").exists());
    assert_rolled_back(&fx, &head);
}

#[test]
fn revert_only_follows_a_later_rename_and_rolls_back_its_conflict() {
    let fx = repo();
    let git = fx.git();
    fx.commit("base", &[("a.md", LINES), ("u.md", "u\n")])
        .unwrap();
    let edited = LINES.replace("2\n", "two\n");
    let bad = fx.commit("bad", &[("a.md", &edited)]).unwrap();
    git.raw_checked(["mv", "a.md", "b.md"]).unwrap();
    fx.commit("rename", &[]).unwrap();

    let sha = git.revert_only(&bad, "Undo", None).unwrap();
    assert_eq!(git.resolve_ref("HEAD").unwrap(), sha);
    assert_eq!(
        out(
            git,
            &["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"]
        ),
        "b.md\n"
    );
    assert_eq!(fs::read_to_string(fx.dir().join("b.md")).unwrap(), LINES);
    assert_eq!(out(git, &["status", "--porcelain"]), "");

    let again = fx.commit("bad again", &[("b.md", &edited)]).unwrap();
    git.raw_checked(["mv", "b.md", "c.md"]).unwrap();
    let head = fx
        .commit(
            "rename and edit",
            &[("c.md", &LINES.replace("2\n", "TWO\n"))],
        )
        .unwrap();
    write(fx.dir(), "u.md", "mine\n");
    // git follows the rename and stops with `UU c.md`.
    let err = git.revert_only(&again, "Undo", None).unwrap_err();
    assert_eq!(err.exit_code(), Some(1));
    assert_rolled_back(&fx, &head);
}

#[test]
fn a_failed_commit_after_the_revert_recreated_a_file_rolls_back() {
    let fx = repo();
    fx.commit("base", &[("a.md", "a\n"), ("f.md", "f\n"), ("u.md", "u\n")])
        .unwrap();
    fs::remove_file(fx.dir().join("f.md")).unwrap();
    let bad = fx.commit("delete f", &[]).unwrap();
    write(fx.dir(), "u.md", "mine\n");

    let err = failing_hook(&fx)
        .revert_only(&bad, "Undo", None)
        .unwrap_err();
    assert!(err.detail().unwrap_or("").contains("no"), "{err:?}");
    assert!(!fx.dir().join("f.md").exists());
    assert_rolled_back(&fx, &bad);
}

#[test]
fn a_revert_git_refuses_for_an_unstaged_edit_it_would_touch_is_left_alone() {
    let fx = repo();
    let git = fx.git();
    fx.commit("base", &[("a.md", LINES)]).unwrap();
    let bad = fx
        .commit("bad", &[("a.md", &LINES.replace("2\n", "two\n"))])
        .unwrap();
    git.raw_checked(["mv", "a.md", "b.md"]).unwrap();
    let head = fx.commit("rename", &[]).unwrap();
    // The edit is to the renamed path, which the revert would change.
    let mine = format!("{LINES}mine\n");
    write(fx.dir(), "b.md", &mine);

    let err = git.revert_only(&bad, "Undo", None).unwrap_err();
    assert_eq!(err.exit_code(), Some(128));
    assert_eq!(git.resolve_ref("HEAD").unwrap(), Some(head));
    assert_eq!(out(git, &["status", "--porcelain"]), " M b.md\n");
    assert_eq!(fs::read_to_string(fx.dir().join("b.md")).unwrap(), mine);
    assert!(!fx.dir().join(".git/REVERT_HEAD").exists());
}

#[test]
fn revert_only_refuses_an_operation_under_way_and_leaves_it() {
    type Setup = fn(&GitFixture);
    let setups: [(&str, Setup); 3] = [
        // `-s ours --no-commit`: MERGE_HEAD with nothing staged.
        ("MERGE_HEAD", |fx| {
            let git = fx.git();
            git.raw_checked(["checkout", "-q", "-b", "side", "HEAD~1"])
                .unwrap();
            fx.commit("side", &[("side.md", "s\n")]).unwrap();
            git.raw_checked(["checkout", "-q", "main"]).unwrap();
            git.raw_checked(["merge", "-q", "--no-commit", "-s", "ours", "side"])
                .unwrap();
        }),
        // A cherry-pick sequence stopped on a conflict.
        ("CHERRY_PICK_HEAD", |fx| {
            let git = fx.git();
            git.raw_checked(["checkout", "-q", "-b", "side", "HEAD~1"])
                .unwrap();
            let one = fx.commit("one", &[("a.md", "side\n")]).unwrap();
            let two = fx.commit("two", &[("b.md", "side\n")]).unwrap();
            git.raw_checked(["checkout", "-q", "main"]).unwrap();
            let r = git.raw(["cherry-pick", one.as_str(), two.as_str()]);
            assert_eq!(r.exit_code(), Some(1));
        }),
        // A multi-commit revert stopped on a conflict.
        ("REVERT_HEAD", |fx| {
            let later = fx
                .commit("later", &[("a.md", "three\n"), ("b.md", "b2\n")])
                .unwrap();
            let r = fx
                .git()
                .raw(["revert", "--no-edit", later.as_str(), "HEAD~2"]);
            assert_eq!(r.exit_code(), Some(1));
        }),
    ];
    for (marker, setup) in setups {
        let fx = repo();
        let git = fx.git();
        fx.commit("base", &[("a.md", "one\n"), ("b.md", "b\n")])
            .unwrap();
        let bad = fx.commit("bad", &[("a.md", "two\n")]).unwrap();
        setup(&fx);
        let head = git.resolve_ref("HEAD").unwrap();
        let sequencer = fx.dir().join(".git/sequencer").exists();
        let before = out(git, &["status", "--porcelain"]);

        let err = git.revert_only(&bad, "Undo", None).unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::Exit, "{marker}");
        assert_eq!(
            err.message(),
            format!(
                "typed-git: revert_only: {marker} exists: a merge, cherry-pick, revert, rebase or am is under way; finish or abort it first"
            )
        );
        assert_eq!(git.resolve_ref("HEAD").unwrap(), head, "{marker}");
        assert_eq!(out(git, &["status", "--porcelain"]), before, "{marker}");
        assert!(fx.dir().join(".git").join(marker).exists(), "{marker}");
        assert_eq!(
            fx.dir().join(".git/sequencer").exists(),
            sequencer,
            "{marker}"
        );
    }
}

#[test]
fn revert_only_counts_an_intent_to_add_entry_and_a_hidden_submodule_commit_as_staged() {
    let staged = "typed-git: revert_only: changes are staged; commit or unstage them first";
    let sub = repo();
    let first = sub.commit("s1", &[("s.md", "1\n")]).unwrap();
    let second = sub.commit("s2", &[("s.md", "2\n")]).unwrap();
    let fx = repo();
    let git = fx.git();
    fx.commit("base", &[("a.md", "one\n")]).unwrap();
    let bad = fx.commit("bad", &[("a.md", "two\n")]).unwrap();
    write(fx.dir(), "new.md", "n\n");
    git.raw_checked(["add", "-N", "new.md"]).unwrap();
    assert_eq!(
        git.revert_only(&bad, "Undo", None).unwrap_err().message(),
        staged
    );
    git.raw_checked(["rm", "-q", "--cached", "new.md"]).unwrap();

    let url = sub.dir().to_str().unwrap();
    git.raw_checked([
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        "-q",
        url,
        "sub",
    ])
    .unwrap();
    let in_sub = Git::new(fx.dir().join("sub"));
    in_sub
        .raw_checked(["checkout", "-q", first.as_str()])
        .unwrap();
    let added = fx.commit("add sub", &[]).unwrap();
    git.config_set("submodule.sub.ignore", "all", None).unwrap();
    in_sub
        .raw_checked(["checkout", "-q", second.as_str()])
        .unwrap();
    git.raw_checked(["add", "sub"]).unwrap();
    assert_eq!(
        git.revert_only(&bad, "Undo", None).unwrap_err().message(),
        staged
    );
    assert_eq!(git.resolve_ref("HEAD").unwrap(), Some(added));

    // A revert of only a submodule commit is committed, not read as no
    // change. Committed as staged: `add --all` would unstage it under `all`.
    // Under `diff.ignoreSubmodules=all`, git 2.34's `commit` would call the
    // revert "nothing to commit" but for `--allow-empty`.
    git.commit(&CommitMessage::subject("bump sub"), &CommitOptions::new())
        .unwrap();
    git.config_set("diff.ignoreSubmodules", "all", None)
        .unwrap();
    let bump = git.resolve_ref("HEAD").unwrap().unwrap();
    let sha = git.revert_only(&bump, "Undo", None).unwrap();
    assert_eq!(git.resolve_ref("HEAD").unwrap(), sha);
    assert!(out(git, &["ls-tree", "HEAD", "sub"]).contains(&first));
}

#[test]
fn a_rollback_the_reset_refuses_is_reported_and_leaves_the_revert_for_abort() {
    let fx = repo();
    let git = fx.git();
    fx.commit("base", &[("f.md", "one\n")]).unwrap();
    let bad = fx.commit("bad", &[("f.md", "two\n")]).unwrap();
    // The hook rewrites the reverted file and fails, printing nothing:
    // `MM f.md`, which `reset --merge` refuses.
    let hooks = fx.dir().join(".git/test-hooks");
    write(
        &hooks,
        "pre-commit",
        "#!/bin/sh\necho rewritten > f.md\nexit 1\n",
    );
    make_executable(&hooks.join("pre-commit"));
    let hooked = git.with_call(&typed_git::CallOptions::new().config("core.hooksPath", &hooks));

    let err = hooked.revert_only(&bad, "Undo", None).unwrap_err();
    assert_eq!(err.kind(), GitFailureKind::Exit);
    assert_eq!(
        err.message(),
        "typed-git: revert_only: git commit: exit 1; the rollback failed too: git reset: error: Entry 'f.md' not uptodate. Cannot merge. (exit 128), so the revert is left in place: restore the files it names (git restore <path>), then run git revert --abort"
    );
    // The reset's own failure, with its real exit code.
    assert_eq!(err.exit_code(), Some(128));
    assert!(fx.dir().join(".git/REVERT_HEAD").exists());
    assert_eq!(out(git, &["status", "--porcelain"]), "MM f.md\n");
    // As the message says: restore the file it names, then abort.
    git.raw_checked(["restore", "f.md"]).unwrap();
    git.raw_checked(["revert", "--abort"]).unwrap();
    assert_eq!(out(git, &["status", "--porcelain"]), "");
    assert_eq!(git.resolve_ref("HEAD").unwrap(), Some(bad));
}

#[test]
fn revert_only_from_a_subdirectory_commits_and_rolls_back_the_whole_tree() {
    let fx = repo();
    let git = fx.git();
    fx.commit("base", &[("a.md", "a\n"), ("sub/b.md", "b\n")])
        .unwrap();
    let bad = fx
        .commit("bad", &[("a.md", "x\n"), ("sub/b.md", "x\n")])
        .unwrap();
    let sub = git.at(fx.dir().join("sub"));

    let sha = sub.revert_only(&bad, "Undo", None).unwrap();
    assert_eq!(git.resolve_ref("HEAD").unwrap(), sha);
    assert_eq!(out(git, &["status", "--porcelain"]), "");
    assert_eq!(fs::read_to_string(fx.dir().join("a.md")).unwrap(), "a\n");

    let again = fx
        .commit("bad again", &[("a.md", "x\n"), ("sub/b.md", "x\n")])
        .unwrap();
    let hooked = failing_hook(&fx).at(fx.dir().join("sub"));
    assert!(hooked.revert_only(&again, "Undo", None).is_err());
    assert_eq!(git.resolve_ref("HEAD").unwrap(), Some(again));
    assert_eq!(out(git, &["status", "--porcelain"]), "");
    assert!(!fx.dir().join(".git/REVERT_HEAD").exists());
}

// ── config and branches ─────────────────────────────────────────────────────

#[test]
fn config_set_round_trips_and_remove_section_says_whether_it_existed() {
    let fx = repo();
    let git = fx.git();
    git.config_set("branch.gone.remote", "origin", None)
        .unwrap();
    git.config_set("fixture.scoped", "yes", Some(ConfigScope::Local))
        .unwrap();
    assert_eq!(
        git.config_get("branch.gone.remote", Some(ConfigScope::Local))
            .unwrap()
            .as_deref(),
        Some("origin")
    );
    assert_eq!(
        git.config_get_bool("fixture.scoped", None).unwrap(),
        Some(true)
    );
    assert!(git.config_remove_section("branch.gone").unwrap());
    assert_eq!(git.config_get("branch.gone.remote", None).unwrap(), None);
    assert!(!git.config_remove_section("branch.gone").unwrap());
    // A key git cannot write fails rather than reading as done.
    assert!(git.config_set("nodot", "x", None).is_err());
}

#[test]
fn delete_branch_refuses_unmerged_work_unless_forced() {
    let fx = with_folder_named_like_a_branch();
    let git = fx.git();
    checkout(&fx, "next");
    fx.commit("only on next", &[("n.md", "n\n")]).unwrap();
    checkout(&fx, "main");
    assert!(git.delete_branch("next", false).is_err());
    assert!(git.branch_exists("next").unwrap());
    git.delete_branch("next", true).unwrap();
    assert!(!git.branch_exists("next").unwrap());
    assert!(git.delete_branch("next", true).is_err());
}

#[test]
fn gc_runs_on_a_small_repository() {
    let fx = repo();
    let head = fx.commit("first", &[("a.md", "one\n")]).unwrap();
    let git = fx.git();
    git.gc(&GcOptions::new().quiet(true).prune("now")).unwrap();
    git.gc(&GcOptions::new().auto(true).quiet(true)).unwrap();
    git.gc(&GcOptions::new().quiet(true).no_prune()).unwrap();
    assert_eq!(git.resolve_ref("HEAD").unwrap(), Some(head));
}

// ── merge and rebase ────────────────────────────────────────────────────────

fn integration_repo() -> GitFixture {
    let fx = repo();
    fx.commit(
        "base",
        &[("shared.txt", "base\n"), ("doomed.txt", "base\n")],
    )
    .unwrap();
    fx
}

#[test]
fn a_fast_forward_then_a_merge_that_is_a_no_op() {
    let fx = integration_repo();
    let git = fx.git();
    branch_with(&fx, "ff", "main", &[("added.txt", "new\n")]);
    checkout(&fx, "main");
    assert_eq!(
        git.merge("ff", &MergeOptions::new()).unwrap(),
        MergeOutcome::Clean {
            fast_forward: true,
            already_up_to_date: false
        }
    );
    assert_eq!(
        git.merge("ff", &MergeOptions::new()).unwrap(),
        MergeOutcome::Clean {
            fast_forward: false,
            already_up_to_date: true
        }
    );
}

#[test]
fn ff_only_fast_forwards_when_it_can_and_refuses_a_diverged_history() {
    let fx = integration_repo();
    let git = fx.git();
    branch_with(&fx, "ffo-base", "main", &[]);
    branch_with(&fx, "ffo-ahead", "ffo-base", &[("ahead.txt", "a\n")]);
    branch_with(&fx, "ffo-side", "ffo-base", &[("side.txt", "s\n")]);
    checkout(&fx, "ffo-base");
    assert!(matches!(
        git.merge("ffo-ahead", &MergeOptions::new().ff_only(true))
            .unwrap(),
        MergeOutcome::Clean {
            fast_forward: true,
            ..
        }
    ));
    let before = git.resolve_ref("HEAD").unwrap();
    assert!(
        git.merge("ffo-side", &MergeOptions::new().ff_only(true))
            .is_err()
    );
    assert_eq!(git.resolve_ref("HEAD").unwrap(), before);
}

#[test]
fn no_ff_records_a_merge_commit_with_the_message() {
    let fx = integration_repo();
    let git = fx.git();
    branch_with(&fx, "side", "main", &[("side.txt", "s\n")]);
    checkout(&fx, "main");
    git.merge(
        "side",
        &MergeOptions::new().no_ff(true).message("Merge side"),
    )
    .unwrap();
    assert_eq!(
        out(git, &["log", "-1", "--format=%s|%p"]).split('|').next(),
        Some("Merge side")
    );
    assert_eq!(
        out(git, &["rev-list", "--count", "--merges", "HEAD"]),
        "1\n"
    );
}

#[test]
fn both_modified_is_a_conflict_and_merge_abort_clears_it() {
    let fx = integration_repo();
    let git = fx.git();
    branch_with(&fx, "left", "main", &[("shared.txt", "left\n")]);
    branch_with(&fx, "right", "main", &[("shared.txt", "right\n")]);
    checkout(&fx, "left");
    assert_eq!(
        git.merge("right", &MergeOptions::new()).unwrap(),
        MergeOutcome::Conflict(conflict_on(&["shared.txt"]))
    );
    assert_eq!(unmerged(git), ["shared.txt"]);
    git.merge_abort().unwrap();
    assert!(unmerged(git).is_empty());
    // With no merge running, abort fails.
    assert!(git.merge_abort().is_err());
}

/// A conflict naming `conflicts`, with no rerere replay.
fn conflict_on(conflicts: &[&str]) -> IntegrationConflict {
    let mut c = IntegrationConflict::default();
    c.conflicts = conflicts.iter().map(|s| s.to_string()).collect();
    c
}

#[test]
fn modify_delete_is_a_conflict_named_in_the_report() {
    let fx = integration_repo();
    let git = fx.git();
    branch_with(&fx, "deleter", "main", &[]);
    git.raw_checked(["rm", "-q", "doomed.txt"]).unwrap();
    fx.commit("delete doomed", &[]).unwrap();
    branch_with(&fx, "modifier", "main", &[("doomed.txt", "edited\n")]);
    checkout(&fx, "deleter");
    let MergeOutcome::Conflict(conflict) = git.merge("modifier", &MergeOptions::new()).unwrap()
    else {
        panic!("not a conflict");
    };
    assert_eq!(conflict.conflicts, ["doomed.txt"]);
    git.merge_abort().unwrap();
}

#[test]
fn an_unknown_ref_fails_rather_than_reading_as_a_conflict() {
    let fx = integration_repo();
    let git = fx.git();
    let err = git.merge("no-such-ref", &MergeOptions::new()).unwrap_err();
    assert_eq!(err.exit_code(), Some(1));
    assert!(unmerged(git).is_empty());
    assert_eq!(
        git.rebase("no-such-ref", &RebaseOptions::new())
            .unwrap_err()
            .exit_code(),
        Some(128)
    );
}

#[test]
fn merge_and_rebase_take_a_branch_named_like_a_folder() {
    let fx = with_folder_named_like_a_branch();
    let git = fx.git();
    checkout(&fx, "next");
    fx.commit("on next", &[("n.md", "n\n")]).unwrap();
    checkout(&fx, "main");
    branch_with(&fx, "topic", "main", &[("t.md", "t\n")]);
    assert!(matches!(
        git.rebase("next", &RebaseOptions::new()).unwrap(),
        RebaseOutcome::Clean {
            already_up_to_date: false
        }
    ));
    checkout(&fx, "main");
    assert!(matches!(
        git.merge("next", &MergeOptions::new()).unwrap(),
        MergeOutcome::Clean { .. }
    ));
}

#[test]
fn rebase_replays_onto_a_moved_base_conflicts_and_continues() {
    let fx = integration_repo();
    let git = fx.git();
    fx.commit("target base", &[("target.txt", "base\n")])
        .unwrap();
    branch_with(&fx, "topic", "main", &[("target.txt", "topic\n")]);
    checkout(&fx, "main");
    fx.commit("base moved", &[("target.txt", "moved\n")])
        .unwrap();

    checkout(&fx, "topic");
    let RebaseOutcome::Conflict(conflict) = git.rebase("main", &RebaseOptions::new()).unwrap()
    else {
        panic!("not a conflict");
    };
    assert_eq!(conflict.conflicts, ["target.txt"]);
    assert_eq!(unmerged(git), ["target.txt"]);

    git.raw_checked(["checkout", "--theirs", "--", "target.txt"])
        .unwrap();
    git.raw_checked(["add", "--", "target.txt"]).unwrap();
    assert_eq!(
        git.rebase_continue().unwrap(),
        RebaseOutcome::Clean {
            already_up_to_date: false
        }
    );
    assert_eq!(out(git, &["rev-list", "--count", "topic..main"]), "0\n");
    assert!(git.rebase_abort().is_err());
    assert_eq!(
        git.rebase("main", &RebaseOptions::new()).unwrap(),
        RebaseOutcome::Clean {
            already_up_to_date: true
        }
    );
}

#[test]
fn rebase_with_an_upstream_leaves_the_old_base_behind() {
    let fx = integration_repo();
    let git = fx.git();
    let old_base = branch_with(&fx, "base", "main", &[("b1.txt", "1\n")]);
    branch_with(&fx, "stacked", "base", &[("s.txt", "s\n")]);
    // The base is rewritten: its commit is replaced by another.
    git.raw_checked(["checkout", "--quiet", "-B", "base", "main"])
        .unwrap();
    fx.commit("base rewritten", &[("b2.txt", "2\n")]).unwrap();
    checkout(&fx, "stacked");
    git.rebase("base", &RebaseOptions::new().upstream(&old_base))
        .unwrap();
    assert!(!fx.dir().join("b1.txt").exists());
    assert!(fx.dir().join("b2.txt").exists());
    assert_eq!(out(git, &["rev-list", "--count", "base..stacked"]), "1\n");
}

#[test]
fn a_replayed_path_is_named_in_rerere_replayed_and_a_binary_conflict_is_not() {
    let fx = repo();
    let on = fx.git().with_call(
        &typed_git::CallOptions::new()
            .config("rerere.enabled", "true")
            .config("rerere.autoUpdate", "false"),
    );
    fx.commit("base", &[("s.txt", "a\n"), ("bin.dat", "\0base")])
        .unwrap();
    branch_with(&fx, "pr", "main", &[("s.txt", "pr\n"), ("bin.dat", "\0pr")]);
    checkout(&fx, "main");
    fx.commit("main", &[("s.txt", "main\n"), ("bin.dat", "\0main")])
        .unwrap();
    checkout(&fx, "pr");
    let MergeOutcome::Conflict(first) = on.merge("main", &MergeOptions::new()).unwrap() else {
        panic!("not a conflict");
    };
    assert!(first.rerere_replayed.is_empty());
    write(fx.dir(), "s.txt", "resolved\n");
    on.raw_checked(["checkout", "--ours", "bin.dat"]).unwrap();
    on.raw_checked(["add", "--", "."]).unwrap();
    on.commit(&CommitMessage::subject("merged"), &CommitOptions::new())
        .unwrap();
    on.raw_checked(["reset", "-q", "--hard", "HEAD~1"]).unwrap();

    let MergeOutcome::Conflict(again) = on.merge("main", &MergeOptions::new()).unwrap() else {
        panic!("not a conflict");
    };
    assert_eq!(again.rerere_replayed, ["s.txt"]);
    on.merge_abort().unwrap();
}

// ── worktrees ───────────────────────────────────────────────────────────────

#[test]
fn worktree_add_list_remove_prune_and_delete_branch() {
    let fx = repo();
    fx.commit("first", &[("a.md", "a\n")]).unwrap();
    let git = fx.git();
    let wt = fx.dir().join("wt-x");
    git.worktree_add(
        &wt,
        &WorktreeAddOptions::new()
            .branch("task/x")
            .start_point("main"),
    )
    .unwrap();
    assert!(
        git.worktrees()
            .unwrap()
            .iter()
            .any(|w| w.branch.as_deref() == Some("task/x"))
    );
    assert!(git.branch_exists("task/x").unwrap());
    git.worktree_remove(&wt, true).unwrap();
    assert!(
        git.worktree_prune(&WorktreePruneOptions::new())
            .unwrap()
            .is_empty()
    );
    git.delete_branch("task/x", true).unwrap();
    assert!(!git.branch_exists("task/x").unwrap());
    assert_eq!(git.worktrees().unwrap().len(), 1);
}

#[test]
fn reset_branch_repoints_an_existing_branch_where_branch_refuses() {
    let fx = repo();
    let scratch = tempfile::tempdir().unwrap();
    let first = fx.commit("first", &[("a.md", "one\n")]).unwrap();
    let git = fx.git();
    git.raw_checked(["branch", "reuse"]).unwrap();
    let second = fx.commit("second", &[("a.md", "two\n")]).unwrap();
    assert_eq!(
        git.resolve_ref("refs/heads/reuse").unwrap().as_deref(),
        Some(&*first)
    );
    assert!(
        git.worktree_add(
            scratch.path().join("wt-b"),
            &WorktreeAddOptions::new()
                .branch("reuse")
                .start_point("main"),
        )
        .is_err()
    );
    let wt = scratch.path().join("wt-B");
    git.worktree_add(
        &wt,
        &WorktreeAddOptions::new()
            .branch("reuse")
            .reset_branch(true)
            .start_point("main"),
    )
    .unwrap();
    assert_eq!(git.resolve_ref("refs/heads/reuse").unwrap(), Some(second));
    assert_eq!(
        Git::new(&wt).current_branch().unwrap().as_deref(),
        Some("reuse")
    );
    git.worktree_remove(&wt, true).unwrap();
}

#[test]
fn a_detached_add_of_a_branch_named_like_a_folder_runs_hooks_from_the_chosen_path() {
    let fx = with_folder_named_like_a_branch();
    let git = fx.git();
    let scratch = tempfile::tempdir().unwrap();
    // The repository's own hooks leave a marker on checkout.
    let marker = scratch.path().join("post-checkout-ran");
    let hooks = scratch.path().join("hooks");
    write(
        &hooks,
        "post-checkout",
        &format!("#!/bin/sh\ntouch '{}'\n", marker.display()),
    );
    make_executable(&hooks.join("post-checkout"));
    git.config_set("core.hooksPath", &hooks.to_string_lossy(), None)
        .unwrap();
    let none = scratch.path().join("no-hooks");
    fs::create_dir(&none).unwrap();

    let next = git.resolve_ref("next").unwrap();
    let quiet = scratch.path().join("deep/quiet");
    git.worktree_add(
        &quiet,
        &WorktreeAddOptions::new()
            .detach(true)
            .start_point("next")
            .hooks_path(&none),
    )
    .unwrap();
    assert!(cfg!(not(unix)) || !marker.exists());
    let there = Git::new(&quiet);
    assert_eq!(there.current_branch().unwrap(), None);
    assert_eq!(there.resolve_ref("HEAD").unwrap(), next);
    // The hooks path was for the add only: nothing wrote it to config.
    assert_eq!(
        there.config_get("core.hooksPath", None).unwrap(),
        Some(hooks.to_string_lossy().into_owned())
    );

    git.worktree_add(
        scratch.path().join("loud"),
        &WorktreeAddOptions::new().detach(true).start_point("next"),
    )
    .unwrap();
    assert!(cfg!(not(unix)) || marker.exists());
}

#[test]
fn worktree_unlock_clears_a_lock_so_the_worktree_can_be_removed() {
    let fx = repo();
    fx.commit("first", &[("a.md", "a\n")]).unwrap();
    let git = fx.git();
    let wt = fx.dir().join("wt-locked");
    git.worktree_add(
        &wt,
        &WorktreeAddOptions::new()
            .branch("task/locked")
            .start_point("main"),
    )
    .unwrap();
    git.raw_checked([
        "worktree".as_ref(),
        "lock".as_ref(),
        "--reason".as_ref(),
        "pid 1".as_ref(),
        wt.as_os_str(),
    ] as [&std::ffi::OsStr; 5])
        .unwrap();
    let locked = |git: &Git| {
        git.worktrees()
            .unwrap()
            .into_iter()
            .find(|w| w.path.ends_with("wt-locked"))
            .unwrap()
            .locked
    };
    assert!(locked(git));
    assert!(git.worktree_remove(&wt, false).is_err());
    git.worktree_unlock(&wt).unwrap();
    assert!(!locked(git));
    assert!(git.worktree_unlock(&wt).is_err());
    git.worktree_remove(&wt, false).unwrap();
}

#[test]
fn worktree_move_moves_and_fails_for_an_unknown_one() {
    let fx = repo();
    fx.commit("first", &[("a.md", "a\n")]).unwrap();
    let git = fx.git();
    let from = fx.dir().join("wt-from");
    let to = fx.dir().join("wt-to");
    git.worktree_add(
        &from,
        &WorktreeAddOptions::new()
            .branch("moved")
            .start_point("main"),
    )
    .unwrap();
    git.worktree_move(&from, &to, false).unwrap();
    assert!(
        git.worktrees()
            .unwrap()
            .iter()
            .any(|w| w.path.ends_with("wt-to"))
    );
    assert!(
        git.worktree_move(fx.dir().join("no-such-wt"), &to, false)
            .is_err()
    );
}

#[test]
fn worktree_create_is_healthy_and_discard() {
    let fx = repo();
    fx.commit("first", &[("a.md", "a\n")]).unwrap();
    let git = fx.git();

    // A relative base is read from the client's directory.
    let wt = git
        .worktree_create(".worktrees", "job-1", "job-1", None)
        .unwrap();
    assert_eq!(wt, fx.dir().join(".worktrees").join("job-1"));
    assert_eq!(
        Git::new(&wt).current_branch().unwrap().as_deref(),
        Some("job-1")
    );
    assert!(git.worktree_is_healthy(&wt).unwrap());
    // Asked again, the existing path is the answer.
    assert_eq!(
        git.worktree_create(".worktrees", "job-1", "job-1", None)
            .unwrap(),
        wt
    );

    // An existing branch is checked out rather than made.
    git.worktree_discard(&wt).unwrap();
    assert!(!wt.exists());
    assert!(git.branch_exists("job-1").unwrap());
    let again = git
        .worktree_create(".worktrees", "job-1", "job-1", None)
        .unwrap();
    assert!(git.worktree_is_healthy(&again).unwrap());

    // A plain folder inside the checkout, a missing path, a pruned
    // registration: none is healthy.
    fs::create_dir_all(fx.dir().join(".worktrees/plain")).unwrap();
    assert!(
        !git.worktree_is_healthy(fx.dir().join(".worktrees/plain"))
            .unwrap()
    );
    assert!(!git.worktree_is_healthy(fx.dir().join("missing")).unwrap());
    fs::remove_dir_all(real(&git.git_common_dir().unwrap().unwrap()).join("worktrees/job-1"))
        .unwrap();
    assert!(!git.worktree_is_healthy(&again).unwrap());
    git.worktree_discard(fx.dir().join("missing")).unwrap();
}

#[test]
fn worktree_create_takes_an_absolute_base_outside_the_repository() {
    let fx = repo();
    fx.commit("first", &[("a.md", "a\n")]).unwrap();
    let git = fx.git();
    let elsewhere = tempfile::tempdir().unwrap();
    let base = elsewhere.path().join("trees");

    let wt = git
        .worktree_create(&base, "outside", "wt-abs", None)
        .unwrap();
    assert_eq!(wt, base.join("wt-abs"));
    assert_eq!(
        Git::new(&wt).current_branch().unwrap().as_deref(),
        Some("outside")
    );
    git.worktree_discard(&wt).unwrap();
    assert!(!wt.exists());
}

#[test]
fn commit_only_refuses_no_paths_before_git_runs() {
    let fx = repo();
    let head = fx.commit("first", &[("a.md", "a\n")]).unwrap();
    let git = fx.git();
    write(fx.dir(), "a.md", "a2\n");
    let failure = git
        .commit_only(Vec::<&str>::new(), "nothing", None)
        .unwrap_err();
    assert_eq!(failure.kind(), GitFailureKind::Refused);
    assert_eq!(git.resolve_ref("HEAD").unwrap(), Some(head));
}

// ── submodules ──────────────────────────────────────────────────────────────

/// `up` has a submodule `deps/sub`; `down` is a clone of `up` that has not
/// checked it out.
struct SubmodulePair {
    _sub: GitFixture,
    _up: GitFixture,
    root: tempfile::TempDir,
}

impl SubmodulePair {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let sub =
            make_git_fixture(&MakeGitFixtureOptions::new().dir(root.path().join("sub"))).unwrap();
        sub.commit("s1", &[("f.txt", "x\n")]).unwrap();
        let up =
            make_git_fixture(&MakeGitFixtureOptions::new().dir(root.path().join("up"))).unwrap();
        // git refuses a local-path `submodule add` by default.
        let allowed = up.git().clone().with_env("GIT_ALLOW_PROTOCOL", "file");
        allowed
            .raw_checked([
                "submodule".as_ref(),
                "add".as_ref(),
                "--quiet".as_ref(),
                sub.dir().as_os_str(),
                "deps/sub".as_ref(),
            ] as [&std::ffi::OsStr; 5])
            .unwrap();
        allowed
            .commit(&CommitMessage::subject("u1"), &CommitOptions::new())
            .unwrap();
        Git::new(root.path())
            .raw_checked([
                "clone".as_ref(),
                "--quiet".as_ref(),
                up.dir().as_os_str(),
                "down".as_ref(),
            ] as [&std::ffi::OsStr; 4])
            .unwrap();
        Self {
            _sub: sub,
            _up: up,
            root,
        }
    }

    fn down(&self) -> Git {
        Git::new(self.root.path().join("down"))
    }

    fn checked_out(&self) -> bool {
        self.root.path().join("down/deps/sub/f.txt").exists()
    }
}

#[test]
fn submodule_update_checks_out_a_submodule_a_clone_left_empty() {
    let pair = SubmodulePair::new();
    assert!(!pair.checked_out());
    let down = pair.down().with_env("GIT_ALLOW_PROTOCOL", "file");
    down.submodule_update().unwrap();
    assert!(pair.checked_out());
    down.submodule_update().unwrap();
    // A repository with no submodules is no work.
    let plain = repo();
    plain.commit("first", &[("a.md", "a\n")]).unwrap();
    plain.git().submodule_update().unwrap();
}

#[test]
fn submodule_update_refuses_a_local_path_url_that_config_allows() {
    let pair = SubmodulePair::new();
    let down = pair
        .down()
        .with_env_removed("GIT_ALLOW_PROTOCOL")
        .with_config("protocol.file.allow", "always");
    assert!(down.submodule_update().is_err());
    assert!(!pair.checked_out());
}

// ── the installed git ───────────────────────────────────────────────────────

#[test]
fn git_install_names_the_binary_and_its_version() {
    let dir = tempfile::tempdir().unwrap();
    let install = typed_git::git_install(&typed_git::GitInstallOptions::new())
        .unwrap()
        .expect("git is installed");
    assert!(
        install.path.is_absolute() && install.path.is_file(),
        "{:?}",
        install.path
    );
    assert!(
        install.path.file_stem().is_some_and(|stem| stem == "git"),
        "{:?}",
        install.path
    );
    let _ = dir;
    assert!(install.version.release >= GIT_FLOOR);
    assert!(!install.version.text.is_empty());
    // A PATH with no git in it is `None`, not a failure.
    let empty = tempfile::tempdir().unwrap();
    assert_eq!(
        typed_git::git_install(&typed_git::GitInstallOptions::new().env("PATH", empty.path()))
            .unwrap(),
        None
    );
}
