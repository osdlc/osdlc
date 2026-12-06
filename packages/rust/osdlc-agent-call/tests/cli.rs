//! The `agent-call` binary, run as a process. The conformance suite covers
//! what `cli::main` prints; this checks the binary around it: arguments in,
//! exit code out, and SIGTERM ending a run with 130.

#![cfg(all(unix, feature = "cli"))]

use std::fs;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const BIN: &str = env!("CARGO_BIN_EXE_agent-call");

#[test]
fn help_prints_the_usage_and_exits_0() {
    let out = Command::new(BIN).arg("--help").output().unwrap();
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(
        String::from_utf8_lossy(&out.stdout),
        osdlc_agent_call::cli::USAGE
    );
}

#[test]
fn a_dry_run_explains_the_call() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(
        dir.path().join("spec.yml"),
        "run:\n  agent: codex\n  prompt: [{text: hi}]\n",
    )
    .unwrap();
    let out = Command::new(BIN)
        .args(["run", "spec.yml", "--dry-run"])
        .current_dir(dir.path())
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(0));
    assert!(out.stdout.is_empty());
    assert!(
        String::from_utf8_lossy(&out.stderr).starts_with("agent: codex\nargv: [\"codex\",\"exec\"")
    );
}

#[test]
fn a_run_prints_the_result_as_json() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    fs::create_dir(&bin).unwrap();
    fs::write(
        bin.join("pi"),
        "#!/bin/sh\ncat >/dev/null\necho 'the answer'\n",
    )
    .unwrap();
    make_executable(&bin.join("pi"));
    fs::write(
        dir.path().join("spec.yml"),
        "run:\n  agent: pi\n  prompt: [{text: hi}]\n",
    )
    .unwrap();
    let out = Command::new(BIN)
        .args(["run", "spec.yml"])
        .current_dir(dir.path())
        .env("PATH", format!("{}:/usr/bin:/bin", bin.display()))
        .output()
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(json["agent"], "pi");
    assert!(json.get("raw").is_none() && json.get("planned").is_none());
    assert!(json["notes"].is_array());
    assert_eq!(
        out.status.code(),
        Some(if json["ok"] == true { 0 } else { 1 })
    );
}

#[test]
fn sigterm_stops_the_agent_and_exits_130() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    fs::create_dir(&bin).unwrap();
    let pid_file = dir.path().join("agent.pid");
    fs::write(
        bin.join("claude"),
        format!(
            "#!/bin/sh\necho $$ > '{}'\nexec sleep 30\n",
            pid_file.display()
        ),
    )
    .unwrap();
    make_executable(&bin.join("claude"));
    fs::write(
        dir.path().join("spec.yml"),
        "run:\n  agent: claude\n  prompt: [{text: hi}]\n",
    )
    .unwrap();
    let started = Instant::now();
    let child = Command::new(BIN)
        .args(["run", "spec.yml"])
        .current_dir(dir.path())
        .env("PATH", format!("{}:/usr/bin:/bin", bin.display()))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    while fs::read_to_string(&pid_file).map_or(true, |s| s.trim().is_empty()) {
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "the agent never started"
        );
        thread::sleep(Duration::from_millis(20));
    }
    let agent_pid = fs::read_to_string(&pid_file).unwrap().trim().to_string();
    let status = Command::new("kill")
        .args(["-TERM", &child.id().to_string()])
        .status()
        .unwrap();
    assert!(status.success());
    let out = child.wait_with_output().unwrap();
    assert_eq!(out.status.code(), Some(130));
    assert!(started.elapsed() < Duration::from_secs(10));
    let json: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(json["error"]["detail"], "aborted by the caller");
    // The agent is gone.
    let alive = Command::new("kill")
        .args(["-0", &agent_pid])
        .stderr(Stdio::null())
        .status()
        .unwrap();
    assert!(!alive.success());
}

fn make_executable(path: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}
