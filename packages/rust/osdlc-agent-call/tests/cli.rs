//! The `agent-call` binary, run as a process. The conformance suite covers
//! what `cli::main` prints; this checks the binary around it: arguments in,
//! exit code out, and a signal ending a run with 130.

#![cfg(all(unix, feature = "cli"))]

use std::fs;
use std::io::Read as _;
use std::process::{Child, Command, Stdio};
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

/// `agent-call run` on a fake `claude` that sleeps, once that has started.
struct Running {
    child: Child,
    agent_pid: String,
    started: Instant,
    _dir: tempfile::TempDir,
}

fn start_sleeping_agent() -> Running {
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
    Running {
        child,
        agent_pid,
        started,
        _dir: dir,
    }
}

impl Running {
    fn signal(&self, name: &str) {
        let status = Command::new("kill")
            .args([&format!("-{name}"), &self.child.id().to_string()])
            .status()
            .unwrap();
        assert!(status.success());
    }

    /// Checks that the run ended soon and that its agent is gone.
    fn assert_agent_gone(&self) {
        assert!(self.started.elapsed() < Duration::from_secs(10));
        let alive = Command::new("kill")
            .args(["-0", &self.agent_pid])
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(!alive.success());
    }
}

/// Whether this process, and so a child it starts, ignores the signal, as under
/// `nohup` or in a script's background job. The command leaves it ignored then.
/// `false` where `/proc` is not there to tell.
fn is_ignored(signal: u32) -> bool {
    fs::read_to_string("/proc/self/status").is_ok_and(|status| {
        let mask = status.lines().find_map(|l| l.strip_prefix("SigIgn:"));
        mask.and_then(|hex| u64::from_str_radix(hex.trim(), 16).ok())
            .is_some_and(|mask| mask & (1 << (signal - 1)) != 0)
    })
}

#[test]
fn a_signal_stops_the_agent_and_exits_130() {
    for (signal, number) in [("TERM", 15), ("INT", 2), ("HUP", 1)] {
        if is_ignored(number) {
            continue;
        }
        let mut run = start_sleeping_agent();
        run.signal(signal);
        let mut stdout = String::new();
        let mut pipe = run.child.stdout.take().unwrap();
        pipe.read_to_string(&mut stdout).unwrap();
        assert_eq!(run.child.wait().unwrap().code(), Some(130), "{signal}");
        let json: serde_json::Value = serde_json::from_str(&stdout).unwrap();
        assert_eq!(json["error"]["detail"], "aborted by the caller");
        run.assert_agent_gone();
    }
}

#[test]
fn a_signal_exits_130_when_the_terminal_is_gone() {
    if is_ignored(1) {
        return;
    }
    // A closed terminal: SIGHUP, and nobody reads stdout or stderr any more.
    let mut run = start_sleeping_agent();
    drop((run.child.stdout.take(), run.child.stderr.take()));
    run.signal("HUP");
    assert_eq!(run.child.wait().unwrap().code(), Some(130));
    run.assert_agent_gone();
}

#[test]
fn a_failed_write_exits_1() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(
        dir.path().join("spec.yml"),
        "run:\n  agent: codex\n  prompt: [{text: hi}]\n",
    )
    .unwrap();
    // A pipe whose reader is gone, for the stream `--dry-run` writes to and the
    // error message goes to.
    let (reader, writer) = std::io::pipe().unwrap();
    drop(reader);
    let status = Command::new(BIN)
        .args(["run", "spec.yml", "--dry-run"])
        .current_dir(dir.path())
        .stderr(writer)
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(1));
}

#[test]
fn an_empty_tmpdir_means_tmp() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    fs::create_dir(&bin).unwrap();
    // The answer is the path codex is given for its last message.
    fs::write(
        bin.join("codex"),
        "#!/bin/sh\nwhile [ $# -gt 0 ]; do\n  if [ \"$1\" = --output-last-message ]; then printf %s \"$2\" > \"$2\"; fi\n  shift\ndone\n",
    )
    .unwrap();
    make_executable(&bin.join("codex"));
    fs::write(
        dir.path().join("spec.yml"),
        "run:\n  agent: codex\n  prompt: [{text: hi}]\n",
    )
    .unwrap();
    let out = Command::new(BIN)
        .args(["run", "spec.yml"])
        .current_dir(dir.path())
        .env("PATH", format!("{}:/usr/bin:/bin", bin.display()))
        .env("TMPDIR", "")
        .output()
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    let answer = json["text"].as_str().unwrap();
    assert!(answer.starts_with("/tmp/agent-call-"), "{answer}");
}

fn make_executable(path: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}
