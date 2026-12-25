//! The built-in hosts and what they share.

use std::cell::RefCell;
use std::ffi::{OsStr, OsString};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use command_seam::{
    ClassifyContext, CommandFailureKind, CommandResult, CommandRunner, RunOptions, SpawnRunner,
    StopReason, classify_failure, ran,
};

use crate::contract::{FocusFailure, FocusFailureKind, FocusResult, SendReceipt};
use crate::util::{field, non_empty, parse_json};

pub mod cmux;
pub mod herdr;
pub mod herdr_app;
pub mod jetbrains;
pub mod orca;
pub mod otty;
pub mod registry;
pub mod session_panes;
pub mod terminal;
pub mod tmux;
pub mod vscode;
pub mod vscode_client;
pub mod wezterm;
pub mod window;
// Public for the shared conformance suite only.
#[doc(hidden)]
pub mod window_wait;

/// A command runner shared by a host and its caller.
pub type Runner = Arc<dyn CommandRunner>;

/// A probe that replaces a host's own availability check.
pub type Probe = Arc<dyn Fn() -> bool + Send + Sync>;

/// The injected runner, else a real one for `bin`.
pub(crate) fn resolve_runner(bin: &str, injected: Option<&Runner>) -> Runner {
    injected
        .cloned()
        .unwrap_or_else(|| Arc::new(SpawnRunner::new(bin)))
}

/// Run options: a working directory and a timeout.
pub(crate) fn opts(cwd: impl AsRef<Path>, timeout_ms: u64) -> RunOptions {
    RunOptions::in_dir(cwd.as_ref()).timeout(Duration::from_millis(timeout_ms))
}

/// Runs `argv` through `runner`.
pub(crate) fn run(runner: &dyn CommandRunner, argv: &[String], opts: &RunOptions) -> CommandResult {
    let args: Vec<OsString> = argv.iter().map(OsString::from).collect();
    runner.run(&args, opts)
}

/// `argv`'s stdout, or `None` when it did not exit 0: the shared body of the
/// parts that never fail, where a failed host call is an ordinary "no
/// session".
pub(crate) fn quiet_run(
    runner: &dyn CommandRunner,
    argv: &[String],
    opts: &RunOptions,
) -> Option<String> {
    let res = run(runner, argv, opts);
    ran(&res).then(|| stdout(&res))
}

/// A run's stdout as text.
pub(crate) fn stdout(res: &CommandResult) -> String {
    res.stdout_lossy().into_owned()
}

/// A run's stderr as text.
pub(crate) fn stderr(res: &CommandResult) -> String {
    res.stderr_lossy().into_owned()
}

/// Whether the run never reported an exit status.
pub(crate) fn never_exited(res: &CommandResult) -> bool {
    res.exit_code().is_none()
}

/// The receipt of a command that delivers text and confirms nothing: sent
/// when it succeeded, uncertain when it was [`cut_short`] (the text may have
/// gone by then), else refused.
pub(crate) fn delivery(res: &CommandResult) -> SendReceipt {
    if cut_short(res) {
        SendReceipt::UNCERTAIN
    } else {
        SendReceipt::sent_if(ran(res))
    }
}

/// Whether the command was stopped before it exited: at its time limit, by an
/// abort or another signal, or at the output cap. A command that could not
/// start was not; one that started and could not be waited for was.
pub(crate) fn cut_short(res: &CommandResult) -> bool {
    res.stop()
        .is_some_and(|s| !matches!(s.reason, StopReason::Spawn(_)) || s.wait_failed())
}

/// Strings, owned.
pub(crate) fn strs<const N: usize>(words: [&str; N]) -> Vec<String> {
    words.iter().map(|w| (*w).to_string()).collect()
}

/// Why a host command that did not succeed leaves a session where it is, or
/// `None` when it succeeded. The reason comes from how the command failed,
/// the same way for every host: a missing binary or a timeout is
/// `host-unavailable`, a folder that no longer exists is `not-found`, and
/// anything else (it exited nonzero, a signal ended it, it could not start)
/// is `on_exit`: `host-unavailable` for a lookup, which then says nothing
/// about the session, and `failed` for the call that moves. `binary` names
/// the command in the message, which is the command's own when it printed
/// one; `detail` is everything it printed.
pub(crate) fn focus_failure(
    binary: &str,
    argv: &[String],
    res: &CommandResult,
    on_exit: FocusFailureKind,
) -> Option<FocusFailure> {
    let args: Vec<OsString> = argv.iter().map(OsString::from).collect();
    let failure = classify_failure(
        res,
        &ClassifyContext {
            binary: Some(OsStr::new(binary)),
            args: &args,
            ok_exit_codes: &[],
        },
    )?;
    let kind = match failure.kind {
        CommandFailureKind::NotInstalled
        | CommandFailureKind::NotExecutable
        | CommandFailureKind::Timeout => FocusFailureKind::HostUnavailable,
        CommandFailureKind::BadCwd => FocusFailureKind::NotFound,
        _ => on_exit,
    };
    let said = (failure.kind == CommandFailureKind::Exit)
        .then(|| error_envelope_message(res))
        .flatten();
    Some(FocusFailure::new(kind, said.unwrap_or(failure.message)).with_detail(failure.detail))
}

/// The message of a JSON error envelope, `{"error":{"code":…,"message":…}}`,
/// which Orca and herdr print for a failed command: the message, else the
/// code. `None` for any other output.
fn error_envelope_message(res: &CommandResult) -> Option<String> {
    [stderr(res), stdout(res)].into_iter().find_map(|text| {
        let parsed = parse_json(&text);
        let error = field(parsed.as_ref(), "error");
        non_empty(field(error, "message"))
            .or_else(|| non_empty(field(error, "code")))
            .map(String::from)
    })
}

/// Runs one host command for a focus part: its stdout, or its
/// [`focus_failure`].
pub(crate) fn focus_step(
    binary: &str,
    runner: &dyn CommandRunner,
    argv: &[String],
    opts: &RunOptions,
    on_exit: FocusFailureKind,
) -> Result<String, FocusFailure> {
    let res = run(runner, argv, opts);
    match focus_failure(binary, argv, &res, on_exit) {
        Some(failure) => Err(failure),
        None => Ok(stdout(&res)),
    }
}

/// [`focus_step`] for the command that brings the session forward.
pub(crate) fn focus_move(
    binary: &str,
    runner: &dyn CommandRunner,
    argv: &[String],
    opts: &RunOptions,
) -> FocusResult {
    focus_step(binary, runner, argv, opts, FocusFailureKind::Failed).map(|_| ())
}

/// The reads of a focus part's lookups. It reads like [`quiet_run`], so a
/// host's lookup code serves `find` and focus alike, and it keeps the
/// [`focus_failure`] of the first command that did not succeed, which says
/// whether the host answered at all. One command is run once: a repeat with
/// the same arguments gets the first answer.
pub(crate) struct FocusReader {
    binary: &'static str,
    runner: Runner,
    seen: RefCell<Vec<(Vec<String>, Option<String>)>>,
    failure: RefCell<Option<FocusFailure>>,
}

impl FocusReader {
    /// A reader that runs `binary`'s commands through `runner`.
    pub(crate) fn new(binary: &'static str, runner: Runner) -> Self {
        Self {
            binary,
            runner,
            seen: RefCell::new(Vec::new()),
            failure: RefCell::new(None),
        }
    }

    /// `argv`'s stdout, or `None` when it did not succeed.
    pub(crate) fn read(&self, argv: &[String], opts: &RunOptions) -> Option<String> {
        if let Some((_, before)) = self.seen.borrow().iter().find(|(a, _)| a == argv) {
            return before.clone();
        }
        let step = focus_step(
            self.binary,
            &*self.runner,
            argv,
            opts,
            FocusFailureKind::HostUnavailable,
        );
        let out = match step {
            Ok(out) => Some(out),
            Err(failure) => {
                self.failure.borrow_mut().get_or_insert(failure);
                None
            }
        };
        self.seen.borrow_mut().push((argv.to_vec(), out.clone()));
        out
    }

    /// The failure of the first command that did not succeed.
    pub(crate) fn failure(&self) -> Option<FocusFailure> {
        self.failure.borrow().clone()
    }

    /// [`FocusReader::failure`], or `fallback` when every command succeeded
    /// and what they printed could still not be read.
    pub(crate) fn failure_or(&self, fallback: &str) -> FocusFailure {
        self.failure()
            .unwrap_or_else(|| FocusFailure::new(FocusFailureKind::HostUnavailable, fallback))
    }
}

/// A lookup command run the way a part that only needs the answer runs it,
/// or through a [`FocusReader`].
pub(crate) enum HostRead<'a> {
    /// [`quiet_run`] over this runner.
    Quiet(&'a dyn CommandRunner),
    /// A focus part's reader.
    Focus(&'a FocusReader),
}

impl HostRead<'_> {
    /// `argv`'s stdout, or `None` when it did not succeed.
    pub(crate) fn read(&self, argv: &[String], opts: &RunOptions) -> Option<String> {
        match self {
            HostRead::Quiet(runner) => quiet_run(*runner, argv, opts),
            HostRead::Focus(reader) => reader.read(argv, opts),
        }
    }
}

#[cfg(test)]
mod tests {
    use command_seam::SpawnProblem;

    use super::*;

    #[test]
    fn only_a_command_that_did_not_start_delivered_nothing() {
        let stopped =
            |reason, signal| delivery(&CommandResult::stopped(reason).stop_details(signal, None));
        let other = StopReason::Spawn(SpawnProblem::Other);
        assert_eq!(stopped(other, None), SendReceipt::REFUSED);
        // A signal here is the runner's own kill, after a wait that failed.
        assert_eq!(stopped(other, Some(9)), SendReceipt::UNCERTAIN);
        for reason in [
            StopReason::Timeout,
            StopReason::Abort,
            StopReason::Signal,
            StopReason::Output,
        ] {
            assert_eq!(stopped(reason, None), SendReceipt::UNCERTAIN);
        }
    }
}
