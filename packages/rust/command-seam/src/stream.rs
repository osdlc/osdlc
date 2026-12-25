//! A runner whose child shares this process's terminal: stdin, stdout and
//! stderr inherited, nothing captured. For a program a person must see and
//! answer while it runs, such as an interactive agent session or a build
//! whose progress scrolls by.

use std::ffi::{OsStr, OsString};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::result::{CommandResult, Outcome, SpawnProblem, Stop, StopReason};
use crate::runner::{RunOptions, apply_env, cwd_error, exit_signal, spawn_failure, spawn_problem};

/// The longest pause between checks that a child with a timeout has exited.
const POLL: Duration = Duration::from_millis(20);

/// The seam for a streamed run: like [`CommandRunner`](crate::CommandRunner),
/// but the child inherits this process's stdin, stdout and stderr, so its
/// output reaches the terminal as it is written and it can read keys.
///
/// The result's `stdout` and `stderr` are always empty. A failed run is a
/// value, as with the capture runners.
pub trait StreamRunner: Send + Sync {
    /// The binary this runner is bound to, if any, for failure messages.
    fn binary(&self) -> Option<&OsStr> {
        None
    }

    /// Runs the command with `args`, waits for it and returns how it ended.
    /// `opts.input` and `opts.max_output_bytes` do not apply: stdin is
    /// inherited and no output is read. `opts.process_group` is ignored too:
    /// a streamed child stays in the terminal's group, so Ctrl-C reaches it.
    fn run(&self, args: &[OsString], opts: &RunOptions) -> CommandResult;
}

/// The real [`StreamRunner`], on `std::process`: no shell, inherited stdio,
/// the working directory and environment of [`RunOptions`], and its timeout
/// enforced by killing the child (SIGKILL on unix). Processes the child
/// started keep running.
#[derive(Debug, Clone)]
pub struct SpawnStreamRunner {
    binary: OsString,
}

impl SpawnStreamRunner {
    /// A runner bound to `binary`, looked up on `PATH` like a shell would.
    pub fn new(binary: impl Into<OsString>) -> Self {
        Self {
            binary: binary.into(),
        }
    }
}

impl StreamRunner for SpawnStreamRunner {
    fn binary(&self) -> Option<&OsStr> {
        Some(&self.binary)
    }

    fn run(&self, args: &[OsString], opts: &RunOptions) -> CommandResult {
        let start = Instant::now();
        let name = self.binary.to_string_lossy();
        if let Some(error) = opts.cwd.as_deref().and_then(|cwd| cwd_error(&name, cwd)) {
            return spawn_failure(SpawnProblem::BadCwd, error, start);
        }
        let mut cmd = Command::new(&self.binary);
        cmd.args(args)
            .stdin(Stdio::inherit())
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit());
        if let Some(cwd) = &opts.cwd {
            cmd.current_dir(cwd);
        }
        apply_env(&mut cmd, &opts.env);
        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(e) => return spawn_failure(spawn_problem(&e), format!("spawn {name}: {e}"), start),
        };
        let deadline = opts.timeout.and_then(|t| start.checked_add(t));
        let status = match deadline {
            None => child.wait(),
            Some(deadline) => loop {
                match child.try_wait() {
                    Ok(Some(status)) => break Ok(status),
                    Ok(None) => {}
                    Err(e) => break Err(e),
                }
                let now = Instant::now();
                if now >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return finished(
                        Outcome::Stopped(Stop {
                            reason: StopReason::Timeout,
                            signal: Some(9),
                            error: Some(format!(
                                "timed out after {}ms",
                                opts.timeout.unwrap_or_default().as_millis()
                            )),
                        }),
                        start,
                    );
                }
                std::thread::sleep(POLL.min(deadline - now));
            },
        };
        let outcome = match status {
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                Outcome::Stopped(Stop {
                    reason: StopReason::Spawn(SpawnProblem::Other),
                    signal: Some(9),
                    error: Some(format!("wait {name}: {e}")),
                })
            }
            Ok(status) => match status.code() {
                Some(code) => Outcome::Exited(code),
                None => Outcome::Stopped(Stop {
                    reason: StopReason::Signal,
                    signal: exit_signal(status),
                    error: None,
                }),
            },
        };
        finished(outcome, start)
    }
}

fn finished(outcome: Outcome, start: Instant) -> CommandResult {
    // As for a captured run: the runner stopped it, not a signal from elsewhere.
    let stopped = matches!(&outcome, Outcome::Stopped(s) if s.reason != StopReason::Signal);
    CommandResult {
        outcome,
        stdout: Vec::new(),
        stderr: Vec::new(),
        duration: start.elapsed(),
        output_incomplete: stopped,
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::runner::args;

    #[test]
    fn reports_the_exit_code() {
        let r = SpawnStreamRunner::new("sh").run(&args(["-c", "exit 3"]), &RunOptions::default());
        assert_eq!(r.exit_code(), Some(3));
        assert!(r.stdout.is_empty());
    }

    #[test]
    fn a_missing_binary_is_a_spawn_failure() {
        let r = SpawnStreamRunner::new("no-such-binary-for-a-stream-run")
            .run(&[], &RunOptions::default());
        assert_eq!(
            r.stop().map(|s| s.reason),
            Some(StopReason::Spawn(SpawnProblem::NotFound))
        );
    }

    #[test]
    fn a_timeout_kills_the_child() {
        let opts = RunOptions::default().timeout(Duration::from_millis(50));
        let r = SpawnStreamRunner::new("sleep").run(&args(["5"]), &opts);
        assert!(r.timed_out());
        assert!(r.duration < Duration::from_secs(4));
    }

    #[test]
    fn output_is_incomplete_only_when_the_runner_stopped_the_child() {
        let r =
            SpawnStreamRunner::new("sh").run(&args(["-c", "kill -9 $$"]), &RunOptions::default());
        assert_eq!(r.stop().map(|s| s.reason), Some(StopReason::Signal));
        assert!(!r.output_incomplete);
        let opts = RunOptions::default().timeout(Duration::from_millis(50));
        let r = SpawnStreamRunner::new("sleep").run(&args(["5"]), &opts);
        assert!(r.output_incomplete);
    }

    #[test]
    fn the_environment_and_cwd_apply() {
        let dir = tempfile::tempdir().unwrap();
        let opts = RunOptions::in_dir(dir.path()).env("SEAM_STREAM_TEST", "7");
        let r = SpawnStreamRunner::new("sh").run(
            &args([
                "-c",
                "test \"$SEAM_STREAM_TEST\" = 7 && test \"$(pwd -P)\" = \"$1\"",
                "sh",
            ])
            .into_iter()
            .chain([dir.path().canonicalize().unwrap().into_os_string()])
            .collect::<Vec<_>>(),
            &opts,
        );
        assert_eq!(r.exit_code(), Some(0));
    }
}
