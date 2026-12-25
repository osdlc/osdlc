//! What reads this process's own state: the environment and the working
//! directory. Each test runs itself again as a child process that has the
//! state under test, since a test must not change its own.
#![cfg(unix)]

use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::OsStringExt;
use std::path::Path;
use std::process::Command;

use agent_observe::redact::{Redactor, RedactorOptions};
use agent_observe::{LiveMachineProbe, MachineProbe};

const CHILD: &str = "AGENT_OBSERVE_TEST_CHILD";

fn is_child() -> bool {
    std::env::var_os(CHILD).is_some()
}

/// Runs the test `name` of this file in `cwd` with `env` added, and expects
/// it to pass.
fn passes_in_child(name: &str, cwd: &Path, env: &[(&str, &OsStr)]) {
    let exe = std::env::current_exe().expect("this test's path");
    let out = Command::new(exe)
        .args([name, "--exact", "--nocapture"])
        .current_dir(cwd)
        .env(CHILD, "1")
        .envs(env.iter().copied())
        .output()
        .expect("the child ran");
    let text = String::from_utf8_lossy(&out.stdout);
    assert!(
        out.status.success() && text.contains("1 passed"),
        "{text}{}",
        String::from_utf8_lossy(&out.stderr)
    );
}

#[test]
fn an_environment_value_that_is_not_unicode_is_scrubbed() {
    if is_child() {
        // `std::env::vars` panics on such a value; Node reads it as U+FFFD.
        let redactor = Redactor::new(RedactorOptions::default()).expect("no extra pattern");
        let out = redactor.redact("sent \u{fffd}made-up-value on");
        assert_eq!(out.text.as_str(), "sent [REDACTED:env:MADE_UP_TOKEN] on");
        return;
    }
    let value = OsString::from_vec(b"\xffmade-up-value".to_vec());
    passes_in_child(
        "an_environment_value_that_is_not_unicode_is_scrubbed",
        Path::new("."),
        &[("MADE_UP_TOKEN", &value)],
    );
}

#[test]
fn a_probe_runs_when_the_working_directory_is_gone() {
    if is_child() {
        let cwd = std::env::current_dir().expect("the test's directory");
        std::fs::remove_dir(&cwd).expect("removed");
        assert!(std::env::current_dir().is_err());
        assert_eq!(
            LiveMachineProbe.run(&["echo", "still here"]).as_deref(),
            Some("still here\n")
        );
        return;
    }
    let dir = tempfile::tempdir().expect("a temporary directory");
    passes_in_child(
        "a_probe_runs_when_the_working_directory_is_gone",
        dir.path(),
        &[],
    );
}
