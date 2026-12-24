//! The `agent-install` command, run in process against fakes. The help,
//! version, usage errors and dry runs are in the conformance suite; these
//! cover what the suite cannot: an install, the GitHub Actions files, and the
//! argument parser's own errors.
#![cfg(unix)]

mod common;

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use agent_install::cli::{CliOptions, run};
use cli_tool::{CapturedIo, Context};
use serde_json::Value;
use tempfile::TempDir;

use common::Fake;

struct Ran {
    exit: i32,
    stdout: String,
    stderr: String,
}

fn agent_install(dir: &Path, argv: &[&str], env: &[(&str, &Path)], fake: &Fake) -> Ran {
    let mut vars: BTreeMap<String, String> = BTreeMap::new();
    vars.insert("RUNNER_TEMP".into(), dir.display().to_string());
    for (k, v) in env {
        vars.insert((*k).into(), v.display().to_string());
    }
    let factory = fake.factory();
    let mut io = CapturedIo::default();
    let exit = {
        let mut ctx = Context::new(&mut io.out, &mut io.err).with_env(vars);
        let options = CliOptions {
            home: Some(dir.join("home")),
            runner: Some(&factory),
            ..CliOptions::default()
        };
        let argv = std::iter::once("agent-install").chain(argv.iter().copied());
        run(argv, &mut ctx, options, "0.1.0")
    };
    Ran {
        exit,
        stdout: io.out_text(),
        stderr: io.err_text(),
    }
}

fn bin(dir: &Path) -> PathBuf {
    dir.join("home/.local/bin")
}

#[test]
fn prints_the_cli_path_and_fills_github_path_and_github_output() {
    let dir = TempDir::new().unwrap();
    let (path, output) = (dir.path().join("path"), dir.path().join("output"));
    fs::write(&path, "").unwrap();
    let fake = Fake::default();
    let ran = agent_install(
        dir.path(),
        &["codex@0.150.0"],
        &[("GITHUB_PATH", &path), ("GITHUB_OUTPUT", &output)],
        &fake,
    );
    assert_eq!(ran.exit, 0, "{}", ran.stderr);
    let cli = bin(dir.path()).join("codex");
    assert_eq!(ran.stdout, format!("{}\n", cli.display()));
    assert!(ran.stderr.contains("+ npm install --global"));
    assert!(
        fake.calls()[0]
            .argv
            .contains(&"@openai/codex@0.150.0".to_owned())
    );
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        format!("{}\n", bin(dir.path()).display())
    );
    // GITHUB_OUTPUT did not exist yet: it is created.
    assert_eq!(
        fs::read_to_string(&output).unwrap(),
        format!("cli-path={}\nversion=0.150.0\n", cli.display())
    );
}

#[test]
fn downloads_go_under_runner_temp_from_the_context() {
    let dir = TempDir::new().unwrap();
    let fake = Fake::default();
    let ran = agent_install(dir.path(), &["claude"], &[], &fake);
    assert_eq!(ran.exit, 0, "{}", ran.stderr);
    let work = dir.path().join("agent-install");
    assert!(
        fake.calls()
            .iter()
            .all(|c| c.cwd.as_deref() == Some(work.as_path()))
    );
}

#[test]
fn json_prints_one_document_with_what_was_installed() {
    let dir = TempDir::new().unwrap();
    let ran = agent_install(dir.path(), &["claude", "--json"], &[], &Fake::default());
    assert_eq!(ran.exit, 0, "{}", ran.stderr);
    assert_eq!(ran.stdout.lines().count(), 1);
    let doc: Value = serde_json::from_str(&ran.stdout).unwrap();
    let cli = bin(dir.path()).join("claude");
    assert_eq!(
        doc,
        serde_json::json!({
            "schemaVersion": 1,
            "kind": "agent-install",
            "harness": "claude",
            "version": "2.1.319",
            "binDir": bin(dir.path()),
            "cliPath": cli,
            "versionOutput": format!("{} 1.2.3", cli.display()),
        })
    );
}

#[test]
fn dry_run_runs_nothing() {
    let dir = TempDir::new().unwrap();
    let fake = Fake::default();
    let ran = agent_install(dir.path(), &["cursor", "--dry-run"], &[], &fake);
    assert_eq!(ran.exit, 0, "{}", ran.stderr);
    assert!(fake.calls().is_empty());
    assert!(ran.stdout.contains("+ check sha256 of "));
    assert!(ran.stdout.trim_end().ends_with("agent --version"));
    assert!(!bin(dir.path()).exists());
}

#[test]
fn a_failed_install_exits_1_with_the_reason_on_stderr() {
    let dir = TempDir::new().unwrap();
    let fake = Fake::failing("curl", "could not resolve host");
    let ran = agent_install(dir.path(), &["claude"], &[], &fake);
    assert_eq!(ran.exit, 1);
    assert_eq!(ran.stdout, "");
    assert!(ran.stderr.contains("could not resolve host"));
    assert!(!ran.stderr.contains("--help"));
}

#[test]
fn a_failed_install_under_json_is_an_error_document_with_the_kind() {
    let dir = TempDir::new().unwrap();
    let fake = Fake::failing("curl", "could not resolve host");
    let ran = agent_install(dir.path(), &["claude", "--json"], &[], &fake);
    assert_eq!(ran.exit, 1);
    let doc: Value = serde_json::from_str(&ran.stdout).unwrap();
    assert_eq!(doc["code"], "step-failed");
    assert_eq!(doc["exit"], 1);
    assert!(doc.get("hint").is_none());
}

#[test]
fn a_github_path_that_cannot_be_written_fails_the_run() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("missing/path");
    let ran = agent_install(
        dir.path(),
        &["codex", "--json"],
        &[("GITHUB_PATH", &path)],
        &Fake::default(),
    );
    assert_eq!(ran.exit, 1);
    let doc: Value = serde_json::from_str(&ran.stdout).unwrap();
    assert_eq!(doc["code"], "error");
}

#[test]
fn the_parsers_own_errors_are_usage_errors() {
    let dir = TempDir::new().unwrap();
    for (argv, message) in [
        (
            &["claude", "--frobnicate"][..],
            "Unknown option '--frobnicate'",
        ),
        (&["-x"][..], "Unknown option '-x'"),
        (&["--frob=1"][..], "Unknown option '--frob'"),
        (&["--frob a"][..], "Unknown option '--frob a'"),
        (&["--frob <x"][..], "Unknown option '--frob <x'"),
        (
            &["claude", "--sha256"][..],
            "Option '--sha256 <value>' argument missing",
        ),
        (
            &["claude", "--json=1"][..],
            "Option '--json' does not take an argument",
        ),
    ] {
        let ran = agent_install(dir.path(), argv, &[], &Fake::default());
        assert_eq!(ran.exit, 2, "{argv:?}");
        assert_eq!(ran.stdout, "", "{argv:?}");
        assert!(ran.stderr.contains(message), "{argv:?}: {}", ran.stderr);
        assert!(ran.stderr.ends_with("See \"agent-install --help\".\n"));
    }
    let ran = agent_install(
        dir.path(),
        &["--frobnicate", "--json"],
        &[],
        &Fake::default(),
    );
    let doc: Value = serde_json::from_str(&ran.stdout).unwrap();
    assert_eq!(doc["code"], "usage");
    assert_eq!(doc["exit"], 2);
    assert_eq!(ran.stderr, "");
}
