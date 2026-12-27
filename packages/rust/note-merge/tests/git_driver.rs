//! The program as Git runs it.

use std::path::Path;
use std::process::{Command, Output};
use std::{env, fs};

const DRIVER: &str = env!("CARGO_BIN_EXE_note-merge");

fn git(repo: &Path, args: &[&str]) -> Output {
    Command::new("git")
        .current_dir(repo)
        .args(["-c", "user.name=T", "-c", "user.email=t@example.com"])
        .args(["-c", "commit.gpgsign=false"])
        .args(args)
        // The machine's own settings must not reach the test.
        .env("GIT_CONFIG_GLOBAL", repo.join("no-such-file"))
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .output()
        .expect("git runs")
}

#[track_caller]
fn ok(repo: &Path, args: &[&str]) {
    let out = git(repo, args);
    assert!(out.status.success(), "git {args:?}: {out:?}");
}

/// A repository where `ours` is checked out and `theirs` is a branch, each one
/// commit past `base`. The merge has not run yet.
fn repo(base: Option<&str>, ours: &str, theirs: &str) -> tempfile::TempDir {
    let dir = tempfile::tempdir().expect("a temporary directory");
    let at = dir.path();
    ok(at, &["init", "-q", "-b", "main"]);
    let driver = format!("\"{}\" %O %A %B %L %P", DRIVER.replace('\\', "/"));
    ok(at, &["config", "merge.note.driver", &driver]);
    ok(at, &["config", "core.autocrlf", "false"]);
    let commit = |text: Option<&str>| {
        if let Some(text) = text {
            fs::write(at.join("a note.md"), text).expect("the note is written");
        }
        ok(at, &["add", "-A"]);
        ok(at, &["commit", "-q", "--allow-empty", "-m", "x"]);
    };
    fs::write(at.join(".gitattributes"), "*.md merge=note\n").expect("attributes are written");
    commit(base);
    ok(at, &["checkout", "-q", "-b", "theirs"]);
    commit(Some(theirs));
    ok(at, &["checkout", "-q", "main"]);
    commit(Some(ours));
    dir
}

fn text(repo: &tempfile::TempDir) -> String {
    fs::read_to_string(repo.path().join("a note.md")).expect("the note is there")
}

#[test]
fn git_merges_what_it_could_not_alone() {
    let repo = repo(
        Some("---\na: 1\nb: 1\n---\n- [ ] Call Sam\n"),
        "---\na: 2\nb: 1\n---\n- [x] Call Sam\n",
        "---\na: 1\nb: 2\n---\n- [ ] Call Sam today\n",
    );
    ok(repo.path(), &["merge", "-q", "theirs"]);
    assert_eq!(text(&repo), "---\na: 2\nb: 2\n---\n- [x] Call Sam today\n");
}

#[test]
fn a_clash_leaves_markers_and_an_unmerged_file() {
    let repo = repo(
        Some("top\n\nPay 100\n"),
        "top\n\nPay 150\n",
        "top\n\nPay 200\n",
    );
    let out = git(repo.path(), &["merge", "theirs"]);
    assert_eq!(out.status.code(), Some(1), "{out:?}");
    let said = String::from_utf8_lossy(&out.stderr);
    assert!(said.contains("a note.md:3: both changed this"), "{said}");
    assert_eq!(
        text(&repo),
        "top\n\n<<<<<<< ours\nPay 150\n||||||| original\nPay 100\n=======\nPay 200\n>>>>>>> theirs\n"
    );
    let status = git(repo.path(), &["status", "--porcelain"]);
    assert!(String::from_utf8_lossy(&status.stdout).starts_with("UU"));
}

#[test]
fn a_clash_that_lines_cannot_show_has_both_notes_whole() {
    let ours = "a\n\nNew thought.\n\nb\n\nc\n";
    let theirs = "a\n\nb\n\nc\n\nNew thought.";
    let repo = repo(Some("a\n\nb\n\nc\n"), ours, theirs);
    assert_eq!(
        git(repo.path(), &["merge", "theirs"]).status.code(),
        Some(1)
    );
    assert_eq!(
        text(&repo),
        format!(
            "<<<<<<< ours\n{ours}||||||| original\na\n\nb\n\nc\n=======\n{theirs}\n>>>>>>> theirs\n"
        )
    );
}

#[test]
fn a_note_added_on_both_sides_clashes() {
    let repo = repo(None, "# Saturday\n- ran\n", "# Saturday\n- read\n");
    assert_eq!(
        git(repo.path(), &["merge", "theirs"]).status.code(),
        Some(1)
    );
    let text = text(&repo);
    assert!(
        text.contains("- ran\n") && text.contains("- read\n"),
        "{text}"
    );
    assert!(text.contains("<<<<<<<"), "{text}");
}

#[test]
fn a_file_that_is_no_text_clashes_and_keeps_its_bytes() {
    let dir = tempfile::tempdir().expect("a temporary directory");
    let paths = ["base", "ours", "theirs"].map(|name| dir.path().join(name));
    for (path, bytes) in paths.iter().zip([&b"a\n"[..], b"\xff\n", b"b\n"]) {
        fs::write(path, bytes).expect("the file is written");
    }
    let status = Command::new(DRIVER)
        .args(&paths)
        .status()
        .expect("the driver runs");
    assert_eq!(status.code(), Some(1));
    let left = fs::read(&paths[1]).expect("the file is there");
    assert!(left.windows(2).any(|w| w == b"\xff\n") && left.windows(2).any(|w| w == b"b\n"));
}

#[test]
fn wrong_arguments_and_a_missing_file_are_failures_not_conflicts() {
    let code = |args: &[&str]| {
        Command::new(DRIVER)
            .args(args)
            .output()
            .expect("the driver runs")
            .status
            .code()
    };
    assert_eq!(code(&["a", "b"]), Some(129));
    assert_eq!(code(&["no-such-a", "no-such-b", "no-such-c"]), Some(129));
    assert_eq!(code(&["a", "b", "c", "0"]), Some(129));
    assert_eq!(code(&["--help"]), Some(0));
}
