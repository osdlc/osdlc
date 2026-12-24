//! The `agent-install` binary itself: what it reads from the process, and what
//! a signal does. A script stands in for npm; nothing is downloaded.
#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

use tempfile::TempDir;

/// The binary, in `dir`, with `dir`'s `bin` first on `PATH`.
fn command(dir: &Path, argv: &[&str]) -> Command {
    let path = std::env::var("PATH").unwrap();
    let mut command = Command::new(env!("CARGO_BIN_EXE_agent-install"));
    command
        .args(argv)
        .current_dir(dir)
        .env("PATH", format!("{}:{path}", dir.join("bin").display()))
        .env("HOME", dir.join("home"))
        .env("RUNNER_TEMP", dir.join("temp"))
        .env_remove("GITHUB_PATH")
        .env_remove("GITHUB_OUTPUT");
    command
}

/// The lines `codex --dry-run` prints with `env` set and no `RUNNER_TEMP`.
fn dry_run(dir: &Path, env: &[(&str, &str)]) -> Vec<String> {
    let out = command(dir, &["codex", "--dry-run"])
        .env_remove("RUNNER_TEMP")
        .envs(env.iter().copied())
        .output()
        .unwrap();
    assert!(out.status.success(), "{out:?}");
    let text = String::from_utf8(out.stdout).unwrap();
    text.lines().map(str::to_owned).collect()
}

#[test]
fn an_empty_tmpdir_means_tmp() {
    let dir = TempDir::new().unwrap();
    let lines = dry_run(dir.path(), &[("TMPDIR", "")]);
    assert_eq!(lines[1], "+ mkdir -p /tmp");
    assert!(
        lines[2].starts_with("+ mkdir -m 700 /tmp/agent-install-"),
        "{lines:?}"
    );
}

#[test]
fn an_empty_home_is_never_the_current_folder() {
    let dir = TempDir::new().unwrap();
    let out = command(dir.path(), &["codex", "--dry-run"])
        .env("HOME", "")
        .output()
        .unwrap();
    // A newer Rust release reads the user's record here; an older one finds no home.
    let text = String::from_utf8(out.stdout).unwrap();
    assert!(
        text.starts_with("+ mkdir -p /") || out.status.code() == Some(1),
        "{text}"
    );
    assert!(!text.contains(dir.path().join(".local").to_str().unwrap()));
}

#[test]
fn a_relative_home_runner_temp_or_tmpdir_starts_at_the_current_folder() {
    let dir = TempDir::new().unwrap();
    let here = dir.path().canonicalize().unwrap();
    let lines = dry_run(&here, &[("HOME", "h"), ("RUNNER_TEMP", "r")]);
    assert_eq!(
        lines[0],
        format!("+ mkdir -p {}/h/.local/bin", here.display())
    );
    assert_eq!(
        lines[1],
        format!("+ mkdir -p {}/r/agent-install", here.display())
    );
    let lines = dry_run(&here, &[("TMPDIR", "t")]);
    assert_eq!(lines[1], format!("+ mkdir -p {}/t", here.display()));
}

/// Waits up to ten seconds for `done`.
fn wait_for(what: &str, mut done: impl FnMut() -> bool) {
    let start = Instant::now();
    while !done() {
        assert!(start.elapsed() < Duration::from_secs(10), "no {what}");
        sleep(Duration::from_millis(20));
    }
}

/// Whether `pid` still runs. One that ended and waits for its parent to
/// collect it (`Z`) does not.
fn runs(pid: &str) -> bool {
    let out = Command::new("ps")
        .args(["-o", "stat=", "-p", pid])
        .output()
        .unwrap();
    let state = String::from_utf8(out.stdout).unwrap();
    !state.trim().is_empty() && !state.trim().starts_with('Z')
}

#[test]
fn a_signal_stops_the_running_program_and_sets_the_exit_code() {
    let dir = TempDir::new().unwrap();
    let npm = dir.path().join("bin/npm");
    fs::create_dir(dir.path().join("bin")).unwrap();
    // npm and a child of its own, both of which must go.
    fs::write(
        &npm,
        "#!/bin/sh\nsleep 60 &\necho $$ $! > ../../pids.part\nmv ../../pids.part ../../pids\nwait\n",
    )
    .unwrap();
    fs::set_permissions(&npm, fs::Permissions::from_mode(0o755)).unwrap();

    for (signal, code) in [("-TERM", 143), ("-INT", 130), ("-HUP", 129)] {
        let pids = dir.path().join("pids");
        let _ = fs::remove_file(&pids);
        let child = command(dir.path(), &["codex"])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        wait_for("npm", || pids.exists());
        let pid = child.id().to_string();
        let sent = Command::new("kill").args([signal, &pid]).status().unwrap();
        assert!(sent.success());
        let out = child.wait_with_output().unwrap();
        assert_eq!(out.status.code(), Some(code), "{out:?}");
        let stderr = String::from_utf8(out.stderr).unwrap();
        assert!(stderr.ends_with(" failed: stopped\n"), "{stderr}");
        for pid in fs::read_to_string(&pids).unwrap().split_whitespace() {
            wait_for("end of npm", || !runs(pid));
        }
    }
}
