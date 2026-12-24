//! Running a plan against fakes: nothing is downloaded or installed.
#![cfg(unix)]

mod common;

use std::cell::RefCell;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use agent_install::{
    ErrorKind, InstallOptions, InstallPlan, InstallStep, RunOptions, install_agent, plan_install,
    run_plan,
};
use command_seam::testing::FakeRunner;
use command_seam::{CommandResult, CommandRunner, ProcessGroups, SpawnRunner, StopReason};
use sha2::{Digest, Sha256};
use tempfile::TempDir;

use common::Fake;

const CUSTOM_CURSOR: &str = "2026.12.01-abc123";

struct Dirs {
    _dir: TempDir,
    home: PathBuf,
    work: PathBuf,
}

fn dirs() -> Dirs {
    let dir = TempDir::new().unwrap();
    Dirs {
        home: dir.path().join("home"),
        work: dir.path().join("work"),
        _dir: dir,
    }
}

fn options(d: &Dirs, harness: &str) -> InstallOptions {
    InstallOptions::new(harness)
        .home(&d.home)
        .work_dir(&d.work)
        .platform("linux")
        .arch("x64")
}

fn sha(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn bin(d: &Dirs) -> PathBuf {
    d.home.join(".local/bin")
}

#[test]
fn claude_downloads_the_installer_runs_it_then_asks_the_cli_its_version() {
    let d = dirs();
    let fake = Fake::default();
    let factory = fake.factory();
    let mut lines = Vec::new();
    let mut log = |line: &str| lines.push(line.to_owned());
    let result = install_agent(
        &options(&d, "claude").version("2.0.0"),
        RunOptions {
            runner: Some(&factory),
            log: Some(&mut log),
            ..RunOptions::default()
        },
    )
    .unwrap();

    let cli = bin(&d).join("claude");
    assert_eq!(result.version, "2.0.0");
    assert_eq!(result.bin_dir, bin(&d));
    assert_eq!(result.cli_path, cli);
    assert_eq!(result.version_output, format!("{} 1.2.3", cli.display()));
    let calls = fake.calls();
    let binaries: Vec<&str> = calls.iter().map(|c| c.binary.as_str()).collect();
    assert_eq!(binaries, ["curl", "env", cli.to_str().unwrap()]);
    assert_eq!(
        calls[1].argv,
        [
            format!("HOME={}", d.home.display()),
            "bash".into(),
            d.work.join("claude-install.sh").display().to_string(),
            "2.0.0".into()
        ]
    );
    assert!(
        calls
            .iter()
            .all(|c| c.cwd.as_deref() == Some(d.work.as_path()))
    );
    assert!(bin(&d).is_dir());
    assert_eq!(lines[0], format!("+ mkdir -p {}", bin(&d).display()));
    assert!(lines.iter().any(|l| l == "installed"));
}

#[test]
fn claudes_installer_installs_under_the_home_it_is_given() {
    let d = dirs();
    // Stands in for the official script, which installs under `$HOME`.
    let script = r#"mkdir -p "$HOME/.local/bin"
printf '#!/bin/sh\necho 2.0.0\n' > "$HOME/.local/bin/claude"
chmod +x "$HOME/.local/bin/claude"
"#;
    let fake = Fake::downloading(script).factory();
    let factory = move |binary: &str| -> Box<dyn CommandRunner> {
        match binary {
            "curl" => fake(binary),
            _ => Box::new(SpawnRunner::new(binary)),
        }
    };
    assert_ne!(std::env::home_dir().as_deref(), Some(d.home.as_path()));
    let result = install_agent(
        &options(&d, "claude").version("2.0.0"),
        RunOptions {
            runner: Some(&factory),
            ..RunOptions::default()
        },
    )
    .unwrap();
    assert_eq!(result.version_output, "2.0.0");
}

#[test]
fn cursor_checks_the_download_unpacks_it_and_links_both_names() {
    let d = dirs();
    let fake = Fake::downloading("cursor build");
    let factory = fake.factory();
    let result = install_agent(
        &options(&d, "cursor")
            .version(CUSTOM_CURSOR)
            .sha256(sha("cursor build")),
        RunOptions {
            runner: Some(&factory),
            ..RunOptions::default()
        },
    )
    .unwrap();
    let binary = d
        .home
        .join(".local/share/cursor-agent/versions")
        .join(CUSTOM_CURSOR)
        .join("cursor-agent");
    assert_eq!(fs::read_link(bin(&d).join("agent")).unwrap(), binary);
    assert_eq!(fs::read_link(bin(&d).join("cursor-agent")).unwrap(), binary);
    assert_eq!(result.cli_path, bin(&d).join("agent"));
}

#[test]
fn cursor_a_second_install_replaces_the_links_and_the_unpacked_build() {
    let d = dirs();
    let options = options(&d, "cursor")
        .version(CUSTOM_CURSOR)
        .sha256(sha("tarball"));
    for _ in 0..2 {
        let factory = Fake::default().factory();
        let run = RunOptions {
            runner: Some(&factory),
            ..RunOptions::default()
        };
        install_agent(&options, run).unwrap();
    }
    // A file left in the old build is gone: the folder was replaced.
    let dest = d
        .home
        .join(".local/share/cursor-agent/versions")
        .join(CUSTOM_CURSOR);
    fs::write(dest.join("stale"), "").unwrap();
    let factory = Fake::default().factory();
    install_agent(
        &options,
        RunOptions {
            runner: Some(&factory),
            ..RunOptions::default()
        },
    )
    .unwrap();
    assert!(!dest.join("stale").exists());
}

#[test]
fn cursor_a_download_with_the_wrong_checksum_stops_before_anything_is_unpacked() {
    let d = dirs();
    let fake = Fake::downloading("tampered");
    let factory = fake.factory();
    let plan = plan_install(
        &options(&d, "cursor")
            .version(CUSTOM_CURSOR)
            .sha256(sha("cursor build")),
    )
    .unwrap();
    let err = run_plan(
        &plan,
        RunOptions {
            runner: Some(&factory),
            ..RunOptions::default()
        },
    )
    .unwrap_err();
    assert_eq!(err.kind(), ErrorKind::ChecksumMismatch);
    assert!(
        err.to_string()
            .contains(&format!("got {}", sha("tampered"))),
        "{err}"
    );
    let binaries: Vec<String> = fake.calls().into_iter().map(|c| c.binary).collect();
    assert_eq!(binaries, ["curl"]);
}

#[test]
fn a_failing_program_stops_the_install_and_names_the_step() {
    let d = dirs();
    let fake = Fake::failing("npm", "E404 not found");
    let factory = fake.factory();
    let err = install_agent(
        &options(&d, "codex"),
        RunOptions {
            runner: Some(&factory),
            ..RunOptions::default()
        },
    )
    .unwrap_err();
    assert_eq!(err.kind(), ErrorKind::StepFailed);
    let message = err.to_string();
    assert!(message.starts_with("npm install --global "), "{message}");
    assert!(message.ends_with(" failed: E404 not found"), "{message}");
    assert_eq!(fake.calls().len(), 1);
}

#[test]
fn an_installed_cli_that_does_not_answer_version_fails_the_install() {
    let d = dirs();
    let cli = bin(&d).join("codex");
    let fake = Fake::failing(cli.to_str().unwrap(), "cannot execute");
    let factory = fake.factory();
    let err = install_agent(
        &options(&d, "codex"),
        RunOptions {
            runner: Some(&factory),
            ..RunOptions::default()
        },
    )
    .unwrap_err();
    assert_eq!(err.kind(), ErrorKind::StepFailed);
}

#[test]
fn a_program_that_never_starts_fails_its_step_with_the_spawn_error() {
    let d = dirs();
    // A FakeRunner with no answers reports a failed spawn.
    let factory = |_: &str| -> Box<dyn CommandRunner> { Box::new(FakeRunner::new()) };
    let err = install_agent(
        &options(&d, "codex"),
        RunOptions {
            runner: Some(&factory),
            ..RunOptions::default()
        },
    )
    .unwrap_err();
    assert_eq!(err.kind(), ErrorKind::StepFailed);
    assert!(err.to_string().contains("FakeRunner: no answer"), "{err}");
}

/// The error of a codex install whose npm ends as `result`.
fn npm_ending_as(result: CommandResult) -> String {
    let d = dirs();
    let factory = move |_: &str| -> Box<dyn CommandRunner> {
        let result = result.clone();
        Box::new(FakeRunner::from_fn(move |_, _| Some(result.clone())))
    };
    let run = RunOptions {
        runner: Some(&factory),
        ..RunOptions::default()
    };
    let err = install_agent(&options(&d, "codex"), run).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::StepFailed);
    let (_, why) = err.message().split_once(" failed: ").unwrap();
    why.to_owned()
}

#[test]
fn a_program_that_did_not_exit_by_itself_says_what_ended_it_then_its_own_text() {
    let warned = |reason| CommandResult::stopped(reason).stderr("npm warn deprecated\n");
    let timeout = Some("timed out after 600000ms".to_owned());
    assert_eq!(
        npm_ending_as(warned(StopReason::Timeout).stop_details(Some(9), timeout.clone())),
        "timed out after 600000ms\nnpm warn deprecated"
    );
    assert_eq!(
        npm_ending_as(CommandResult::stopped(StopReason::Timeout).stop_details(Some(9), timeout)),
        "timed out after 600000ms"
    );
    assert_eq!(
        npm_ending_as(warned(StopReason::Signal).stop_details(Some(9), None)),
        "ended by SIGKILL\nnpm warn deprecated"
    );
    assert_eq!(
        npm_ending_as(
            CommandResult::stopped(StopReason::Signal)
                .stop_details(Some(31), None)
                .stdout("half\n")
        ),
        "ended by signal 31\nhalf"
    );
    assert_eq!(
        npm_ending_as(CommandResult::stopped(StopReason::Signal)),
        "did not exit"
    );
}

#[test]
fn a_stopped_handle_ends_the_install_before_its_next_step() {
    let d = dirs();
    let options = options(&d, "cursor")
        .version(CUSTOM_CURSOR)
        .sha256(sha("tarball"));
    let old = d
        .home
        .join(".local/share/cursor-agent/versions")
        .join(CUSTOM_CURSOR);
    fs::create_dir_all(&old).unwrap();

    let fake = Fake::default();
    let factory = fake.factory();
    let groups = ProcessGroups::new();
    let mut log = |line: &str| {
        if line.starts_with("+ check sha256") {
            groups.stop_all();
        }
    };
    let err = install_agent(
        &options,
        RunOptions {
            runner: Some(&factory),
            log: Some(&mut log),
            process_groups: Some(&groups),
            ..RunOptions::default()
        },
    )
    .unwrap_err();
    assert_eq!(err.kind(), ErrorKind::StepFailed);
    assert_eq!(
        err.message(),
        format!("rm -rf {} failed: stopped before it started", old.display())
    );
    assert!(old.is_dir());
    assert_eq!(fake.calls().len(), 1);
}

#[test]
fn a_folder_that_cannot_be_made_is_an_io_error() {
    let d = dirs();
    fs::create_dir_all(d.work.parent().unwrap()).unwrap();
    fs::write(&d.home, "a file where the home folder goes").unwrap();
    let factory = Fake::default().factory();
    let err = install_agent(
        &options(&d, "codex"),
        RunOptions {
            runner: Some(&factory),
            ..RunOptions::default()
        },
    )
    .unwrap_err();
    assert_eq!(err.kind(), ErrorKind::Io);
    assert_eq!(err.kind().as_str(), "error");
    assert!(err.to_string().starts_with("cannot create "), "{err}");
    assert!(std::error::Error::source(&err).is_some());
    assert!(Path::new(&d.home).is_file());
}

/// The plan a default work folder gets: a private folder made for the install
/// and removed after it.
fn with_private_work(d: &Dirs) -> InstallPlan {
    let mut plan = plan_install(&options(d, "claude")).unwrap();
    plan.steps[1] = InstallStep::Mkdir {
        path: d.work.clone(),
        private: true,
    };
    plan.steps.push(InstallStep::Remove {
        path: d.work.clone(),
    });
    plan
}

#[test]
fn a_private_work_folder_is_open_to_this_user_only_and_gone_after() {
    let d = dirs();
    let fake = Fake::default();
    let answer = fake.factory();
    let modes = Rc::new(RefCell::new(Vec::new()));
    let factory = {
        let (work, modes) = (d.work.clone(), Rc::clone(&modes));
        move |binary: &str| {
            let mode = fs::metadata(&work).unwrap().permissions().mode();
            modes.borrow_mut().push(mode & 0o777);
            answer(binary)
        }
    };
    run_plan(
        &with_private_work(&d),
        RunOptions {
            runner: Some(&factory),
            ..RunOptions::default()
        },
    )
    .unwrap();
    assert_eq!(*modes.borrow(), [0o700, 0o700, 0o700]);
    assert!(!d.work.exists());
}

#[test]
fn a_private_work_folder_that_is_already_there_is_refused_before_anything_runs() {
    let d = dirs();
    fs::create_dir_all(&d.work).unwrap();
    let fake = Fake::default();
    let factory = fake.factory();
    let err = run_plan(
        &with_private_work(&d),
        RunOptions {
            runner: Some(&factory),
            ..RunOptions::default()
        },
    )
    .unwrap_err();
    assert_eq!(err.kind(), ErrorKind::Io);
    assert!(err.message().contains("cannot create"), "{err}");
    assert!(fake.calls().is_empty());
}
