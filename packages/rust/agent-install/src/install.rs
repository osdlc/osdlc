//! Running a plan: each step in order, stopping at the first that fails.

use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use command_seam::{
    CommandResult, CommandRunner, ProcessGroups, SpawnRunner, StopReason, failure_text, signal_name,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::{Error, ErrorKind, Result};
use crate::harnesses::Harness;
use crate::plan::{
    InstallOptions, InstallPlan, InstallStep, curl_args, describe_step, js_trim, plan_install, text,
};

/// Makes the runner for one program (`curl`, `env`, `npm`, `tar`, the
/// installed CLI), given its name or path.
pub type RunnerFactory = dyn Fn(&str) -> Box<dyn CommandRunner>;

/// How a plan is run: the programs it starts and where it reports progress.
/// Every field has a default:
///
/// ```
/// use agent_install::RunOptions;
///
/// let mut lines = Vec::new();
/// let mut log = |line: &str| lines.push(line.to_owned());
/// let options = RunOptions { log: Some(&mut log), ..RunOptions::default() };
/// # drop(options);
/// ```
#[derive(Default)]
pub struct RunOptions<'a> {
    /// Makes the runner for each program. Default: command-seam's
    /// [`SpawnRunner`]. Tests pass a factory of
    /// [`FakeRunner`](command_seam::testing::FakeRunner)s.
    pub runner: Option<&'a RunnerFactory>,
    /// Called with each step's line (see [`describe_step`]) before it runs,
    /// and with the output of each program after it ends. Default: nothing.
    pub log: Option<&'a mut dyn FnMut(&str)>,
    /// Longest one program may run. Default: ten minutes.
    pub timeout: Option<Duration>,
    /// The handle the programs' process groups are registered with. A host
    /// that calls [`ProcessGroups::stop_all`] on it, or
    /// [`ProcessGroups::stop_on_signals`] once at its start, stops the program
    /// that is running, and the install fails before its next step. Default: a
    /// handle nothing else holds.
    pub process_groups: Option<&'a ProcessGroups>,
}

/// What an install did. As JSON, the fields are camelCase, as the TypeScript
/// package writes them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InstallResult {
    /// The harness installed.
    pub harness: Harness,
    /// The version installed.
    pub version: String,
    /// The folder the CLI is in. Put it on `PATH`.
    pub bin_dir: PathBuf,
    /// The installed CLI's absolute path.
    pub cli_path: PathBuf,
    /// What the CLI printed on stdout for `--version`, trimmed.
    pub version_output: String,
}

const TEN_MINUTES: Duration = Duration::from_secs(10 * 60);

/// Run each step of a plan in order. Each program runs in the plan's work
/// folder, in a process group of its own that a timeout stops as a whole. A
/// plan that makes its own work folder in the system temp folder deletes it as
/// its last step, so an install that fails leaves the folder behind.
///
/// # Errors
///
/// [`ErrorKind::StepFailed`] when a program fails (the message names the step
/// and quotes the program's error) or [`RunOptions::process_groups`] is
/// stopped, [`ErrorKind::ChecksumMismatch`] when a download is not the expected
/// file, and [`ErrorKind::Io`] when a folder, file or link cannot be made,
/// removed or read.
pub fn run_plan(plan: &InstallPlan, options: RunOptions<'_>) -> Result<InstallResult> {
    let RunOptions {
        runner,
        mut log,
        timeout,
        process_groups,
    } = options;
    let mut say = |line: &str| {
        if let Some(log) = log.as_mut() {
            log(line);
        }
    };
    let groups = process_groups.cloned().unwrap_or_default();
    let seam_options = command_seam::RunOptions::in_dir(&plan.work_dir)
        .timeout(timeout.unwrap_or(TEN_MINUTES))
        .process_group(&groups);
    let exec = |say: &mut dyn FnMut(&str),
                step: &InstallStep,
                command: &str,
                args: &[String]|
     -> Result<String> {
        let runner: Box<dyn CommandRunner> = match runner {
            Some(make) => make(command),
            None => Box::new(SpawnRunner::new(command)),
        };
        let args: Vec<OsString> = args.iter().map(OsString::from).collect();
        let result = runner.run(&args, &seam_options);
        let output = format!("{}{}", result.stdout_lossy(), result.stderr_lossy());
        let output = js_trim(&output);
        if !output.is_empty() {
            say(output);
        }
        if result.exit_code() != Some(0) {
            return Err(step_failed(step, &why(&result)));
        }
        Ok(result.stdout_lossy().into_owned())
    };

    let mut version_output = String::new();
    for step in &plan.steps {
        // The steps that run no program are not stopped by the handle.
        if groups.is_stopped() {
            return Err(step_failed(step, "stopped before it started"));
        }
        say(&describe_step(step));
        match step {
            InstallStep::Mkdir { path, private } => {
                let made = if *private {
                    create_private_dir(path)
                } else {
                    fs::create_dir_all(path)
                };
                made.map_err(|e| Error::io(format!("cannot create {}", path.display()), e))?;
            }
            InstallStep::Remove { path } => remove(path)?,
            InstallStep::Download { url, to } => {
                exec(&mut say, step, "curl", &curl_args(url, to))?;
            }
            InstallStep::VerifySha256 { file, sha256 } => {
                let got = sha256_of(file)?;
                if &got != sha256 {
                    return Err(Error::new(
                        ErrorKind::ChecksumMismatch,
                        format!(
                            "checksum mismatch for {}: expected {sha256}, got {got}",
                            file.display()
                        ),
                    ));
                }
            }
            InstallStep::Run { command, args } => {
                exec(&mut say, step, command, args)?;
            }
            InstallStep::Symlink { target, path } => link(target, path)?,
            InstallStep::Check { cli } => {
                let stdout = exec(&mut say, step, &text(cli), &["--version".to_owned()])?;
                version_output = js_trim(&stdout).to_owned();
            }
        }
    }
    Ok(InstallResult {
        harness: plan.harness,
        version: plan.version.clone(),
        bin_dir: plan.bin_dir.clone(),
        cli_path: plan.cli_path.clone(),
        version_output,
    })
}

/// Plan an install and run it: [`plan_install`], then [`run_plan`].
///
/// # Errors
///
/// As [`plan_install`] for options that cannot work, and as [`run_plan`] for
/// a step that fails.
pub fn install_agent(options: &InstallOptions, run: RunOptions<'_>) -> Result<InstallResult> {
    run_plan(&plan_install(options)?, run)
}

/// The [`ErrorKind::StepFailed`] error of `step`.
fn step_failed(step: &InstallStep, why: &str) -> Error {
    let line = describe_step(step);
    let line = line.strip_prefix("+ ").unwrap_or(&line);
    Error::new(ErrorKind::StepFailed, format!("{line} failed: {why}"))
}

/// Why a program failed: what ended it, when it did not exit by itself, then
/// the program's own error text.
fn why(result: &CommandResult) -> String {
    let Some(stop) = result.stop() else {
        return failure_text(result);
    };
    let ended = match (stop.reason, &stop.error, stop.signal) {
        (StopReason::Abort, ..) => "stopped".to_owned(),
        (_, Some(error), _) => js_trim(error).to_owned(),
        (_, None, Some(signal)) => match signal_name(signal) {
            Some(name) => format!("ended by {name}"),
            None => format!("ended by signal {signal}"),
        },
        (_, None, None) => "did not exit".to_owned(),
    };
    let (stderr, stdout) = (result.stderr_lossy(), result.stdout_lossy());
    match [js_trim(&stderr), js_trim(&stdout)]
        .into_iter()
        .find(|text| !text.is_empty())
    {
        Some(said) => format!("{ended}\n{said}"),
        None => ended,
    }
}

/// One new folder that only this user can open. Fails if anything is there.
fn create_private_dir(path: &Path) -> io::Result<()> {
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(path)
}

/// `rm -rf`: a folder and what it holds, or a file or link; nothing if absent.
fn remove(path: &Path) -> Result<()> {
    let removed = match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
        Ok(meta) if meta.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
    };
    removed.map_err(|e| Error::io(format!("cannot remove {}", path.display()), e))
}

/// `ln -sf`: a link at `path` to `target`, replacing a file or link there.
fn link(target: &Path, path: &Path) -> Result<()> {
    let what = || format!("cannot link {} to {}", path.display(), target.display());
    match fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(Error::io(what(), e)),
        _ => {}
    }
    symlink(target, path).map_err(|e| Error::io(what(), e))
}

#[cfg(unix)]
fn symlink(target: &Path, path: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(target, path)
}

#[cfg(windows)]
fn symlink(target: &Path, path: &Path) -> io::Result<()> {
    std::os::windows::fs::symlink_file(target, path)
}

#[cfg(not(any(unix, windows)))]
fn symlink(_: &Path, _: &Path) -> io::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "symbolic links are not supported on this platform",
    ))
}

/// The file's SHA-256, lowercase hex.
fn sha256_of(file: &Path) -> Result<String> {
    let read = |e| Error::io(format!("cannot read {}", file.display()), e);
    let mut reader = fs::File::open(file).map_err(read)?;
    let mut hasher = Sha256::new();
    io::copy(&mut reader, &mut hasher).map_err(read)?;
    Ok(hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}
