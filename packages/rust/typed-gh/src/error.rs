//! Why a `gh` call failed.

use command_seam::{
    ClassifyContext, CommandFailureKind, CommandResult, Outcome, StopReason, build_failure,
    failure_text, signal_name,
};
use std::time::Duration;

/// The kind of a [`GhError`], in `@osdlc/typed-gh`'s spellings
/// ([`as_str`](GhFailureKind::as_str)).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum GhFailureKind {
    /// No `gh` binary was found.
    NotInstalled,
    /// `gh` exists but cannot be run.
    NotExecutable,
    /// The working directory is missing or is not a directory.
    BadCwd,
    /// The call passed its timeout, or the client's deadline came while it
    /// ran or before it started. Its detail says which.
    Timeout,
    /// gh wrote more output than the run options allow.
    OutputCap,
    /// gh exited 0, but not all of its output was read.
    OutputIncomplete,
    /// A signal ended gh.
    Signal,
    /// The run was stopped, as by `ProcessGroups::stop_all`.
    Aborted,
    /// gh could not be started for another reason.
    Spawn,
    /// gh exited non-zero for a reason no other kind names.
    Exit,
    /// gh has no usable credentials, or GitHub refused them (exit 4, `HTTP
    /// 401`, `HTTP 403`).
    NotAuthenticated,
    /// GitHub could not be reached.
    Network,
    /// GitHub has no such thing, or hides it.
    NotFound,
    /// GitHub's rate limit, primary or secondary.
    RateLimited,
    /// gh exited 0, but its output could not be read.
    Unreadable,
    /// The call was not made: it cannot be given to gh as asked. The TypeScript
    /// twin throws `RangeError` for such arguments.
    Refused,
}

impl GhFailureKind {
    /// The stable kebab-case name, such as `not-authenticated`.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NotInstalled => "not-installed",
            Self::NotExecutable => "not-executable",
            Self::BadCwd => "bad-cwd",
            Self::Timeout => "timeout",
            Self::OutputCap => "output-cap",
            Self::OutputIncomplete => "output-incomplete",
            Self::Signal => "signal",
            Self::Aborted => "aborted",
            Self::Spawn => "spawn",
            Self::Exit => "exit",
            Self::NotAuthenticated => "not-authenticated",
            Self::Network => "network",
            Self::NotFound => "not-found",
            Self::RateLimited => "rate-limited",
            Self::Unreadable => "unreadable",
            Self::Refused => "refused",
        }
    }
}

/// A failed `gh` call.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{}", self.sentence())]
pub struct GhError {
    kind: GhFailureKind,
    command: String,
    detail: String,
    exit_code: Option<i32>,
    http_status: Option<u16>,
    too_old: bool,
}

impl GhError {
    /// What went wrong.
    pub fn kind(&self) -> GhFailureKind {
        self.kind
    }

    /// The command line, `gh` first, with a GraphQL query shown as
    /// `query=...`.
    pub fn command(&self) -> &str {
        &self.command
    }

    /// What the failure says, whole: for a run that was stopped or never
    /// started the reason and then gh's stderr; for a failed one gh's stderr,
    /// else its stdout or its exit; for
    /// [`OutputIncomplete`](GhFailureKind::OutputIncomplete) that the output
    /// was cut short; for [`Unreadable`](GhFailureKind::Unreadable) what could
    /// not be read; for [`Refused`](GhFailureKind::Refused), and a call the
    /// client's deadline left no time for, `not run: …`.
    pub fn detail(&self) -> &str {
        &self.detail
    }

    /// gh's exit code, or `None` when it never reported one.
    pub fn exit_code(&self) -> Option<i32> {
        self.exit_code
    }

    /// The first `HTTP <status>` on a failed gh's stderr.
    pub fn http_status(&self) -> Option<u16> {
        self.http_status
    }

    /// Whether gh refused a flag, command or `--json` field it does not have,
    /// which usually means it is older than the call needs. The kind is then
    /// [`Exit`](GhFailureKind::Exit).
    pub fn is_too_old(&self) -> bool {
        self.too_old
    }

    /// What a person can do about it, when there is one thing to say.
    pub fn hint(&self) -> Option<&'static str> {
        if self.too_old {
            return Some(
                "Compare `gh --version` with the latest at https://cli.github.com, and upgrade gh.",
            );
        }
        match self.kind {
            GhFailureKind::NotInstalled => {
                Some("Install it from https://cli.github.com, then run `gh auth login`.")
            }
            GhFailureKind::NotAuthenticated if self.http_status == Some(403) => Some(
                "GitHub refused the call: check that the account or token has the permission it \
                 needs.",
            ),
            GhFailureKind::NotAuthenticated => Some("Run `gh auth login`, or set GH_TOKEN."),
            GhFailureKind::Network => Some("Check your network connection."),
            GhFailureKind::NotFound => {
                Some("Check the number or name, and that your account can see the repository.")
            }
            GhFailureKind::RateLimited => Some("Wait a few minutes and try again."),
            _ => None,
        }
    }

    fn sentence(&self) -> String {
        let (command, detail) = (&self.command, &self.detail);
        match self.kind {
            GhFailureKind::NotInstalled => "gh is not installed".to_owned(),
            GhFailureKind::Unreadable => {
                format!("{command} printed what could not be read: {detail}")
            }
            _ if self.too_old => format!(
                "{command} failed: gh does not have a flag, command or field this call needs, \
                 so it may be too old: {detail}"
            ),
            _ => format!("{command} failed: {detail}"),
        }
    }

    fn new(kind: GhFailureKind, command: String, detail: String) -> GhError {
        GhError {
            kind,
            command,
            detail,
            exit_code: None,
            http_status: None,
            too_old: false,
        }
    }

    pub(crate) fn unreadable(command: String, problem: String) -> GhError {
        let mut error = GhError::new(GhFailureKind::Unreadable, command, problem);
        error.exit_code = Some(0);
        error
    }

    pub(crate) fn out_of_time(command: String) -> GhError {
        GhError::new(
            GhFailureKind::Timeout,
            command,
            "not run: the time for its calls has run out".to_owned(),
        )
    }

    pub(crate) fn refused(command: String, problem: &str) -> GhError {
        GhError::new(
            GhFailureKind::Refused,
            command,
            format!("not run: {problem}"),
        )
    }
}

/// Which limit a call ran with, so a call that runs out of it says which.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TimeLimit {
    /// None was set.
    None,
    /// The call's own timeout, from the run options.
    Call(Duration),
    /// What was left before the client's deadline, when the call had no
    /// timeout of its own or a longer one. A call stopped there ran out of
    /// the caller's time, not its own, so its length is not shown.
    Deadline,
}

/// gh's stdout when it exited 0 with all its output, else the error.
pub(crate) fn ended(
    result: CommandResult,
    command: impl FnOnce() -> String,
    limit: TimeLimit,
) -> Result<Vec<u8>, GhError> {
    if result.outcome == Outcome::Exited(0) && !result.output_incomplete {
        return Ok(result.stdout);
    }
    let base = build_failure(
        &result,
        &ClassifyContext {
            binary: None,
            args: &[],
            ok_exit_codes: &[],
        },
    );
    let mut kind = match base.kind {
        CommandFailureKind::NotInstalled => GhFailureKind::NotInstalled,
        CommandFailureKind::NotExecutable => GhFailureKind::NotExecutable,
        CommandFailureKind::BadCwd => GhFailureKind::BadCwd,
        CommandFailureKind::Timeout => GhFailureKind::Timeout,
        CommandFailureKind::OutputCap => GhFailureKind::OutputCap,
        CommandFailureKind::Signal => GhFailureKind::Signal,
        CommandFailureKind::Aborted => GhFailureKind::Aborted,
        CommandFailureKind::OutputIncomplete => GhFailureKind::OutputIncomplete,
        CommandFailureKind::Exit => GhFailureKind::Exit,
        _ => GhFailureKind::Spawn,
    };
    let exit_code = result.exit_code();
    let mut http_status = None;
    let mut too_old = false;
    if let Some(code) = exit_code.filter(|code| *code != 0) {
        // Only stderr: after some pages, stdout holds what people wrote.
        let stderr = result.stderr_lossy();
        http_status = status_in(&stderr);
        too_old = refuses_what_it_lacks(&stderr);
        if !too_old {
            kind = classify(code, &stderr);
        }
    }
    let detail = match exit_code {
        Some(0) => "its output was cut short".to_owned(),
        Some(_) => failure_text(&result),
        None => stop_words(&result, limit),
    };
    Err(GhError {
        kind,
        command: command(),
        detail,
        exit_code,
        http_status,
        too_old,
    })
}

/// gh's own refusal of a flag, command or `--json` field, at the start of a line.
fn refuses_what_it_lacks(stderr: &str) -> bool {
    [
        "unknown flag:",
        "unknown shorthand flag:",
        "unknown command ",
        "Unknown JSON field:",
    ]
    .iter()
    .any(|start| stderr.lines().any(|line| line.starts_with(start)))
}

fn classify(code: i32, stderr: &str) -> GhFailureKind {
    let lower = stderr.to_ascii_lowercase();
    let says = |words: &[&str]| words.iter().any(|word| lower.contains(word));
    if says(&[
        "rate limit exceeded",
        // GitHub's words once the limit is spent; GraphQL's have no status.
        "rate limit already exceeded",
        "secondary rate limit",
        "http 429",
    ]) {
        GhFailureKind::RateLimited
    } else if code == 4
        || says(&[
            "gh auth login",
            "http 401",
            "http 403",
            "bad credentials",
            "authentication required",
            "not logged in",
        ])
    {
        GhFailureKind::NotAuthenticated
    } else if says(&[
        "error connecting to",
        "could not resolve host",
        "no such host",
        "dial tcp",
        "i/o timeout",
        "network is unreachable",
        "connection refused",
    ]) {
        GhFailureKind::Network
    // `Not Found` is GitHub's own word, matched as written: a lowercase "not
    // found" is as often a missing program or file.
    } else if stderr.contains("Not Found")
        || says(&[
            "could not resolve to a ",
            "could not resolve to an ",
            "http 404",
            "no pull requests found for branch",
        ])
    {
        GhFailureKind::NotFound
    } else {
        GhFailureKind::Exit
    }
}

/// The status of the first `HTTP <three digits>`.
fn status_in(stderr: &str) -> Option<u16> {
    stderr.split("HTTP ").skip(1).find_map(|rest| {
        let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
        (digits.len() == 3).then(|| digits.parse().ok())?
    })
}

/// What a run that never exited says: why it was stopped or never started,
/// then gh's stderr.
fn stop_words(result: &CommandResult, limit: TimeLimit) -> String {
    let Some(stop) = result.stop() else {
        return failure_text(result);
    };
    let reason = match (stop.reason, stop.signal) {
        (StopReason::Timeout, _) => match limit {
            TimeLimit::Call(timeout) if timeout.subsec_nanos() == 0 => {
                format!("timed out after {} s", timeout.as_secs())
            }
            TimeLimit::Call(timeout) => format!("timed out after {timeout:?}"),
            TimeLimit::Deadline => {
                "timed out: the time for its calls ran out (the client's deadline)".to_owned()
            }
            TimeLimit::None => "timed out".to_owned(),
        },
        (StopReason::Abort, _) => "stopped: the run was interrupted".to_owned(),
        (StopReason::Signal, Some(n)) => match signal_name(n) {
            Some(name) => format!("stopped by {name}"),
            None => format!("stopped by signal {n}"),
        },
        (StopReason::Signal, None) => "stopped by a signal".to_owned(),
        // The runner's own words: the output limit passed, or the OS error.
        (reason, _) => match (reason, stop.error.as_deref().unwrap_or("").trim()) {
            (StopReason::Output, "") => "gh wrote more output than allowed".to_owned(),
            (_, "") => return failure_text(result),
            (_, error) => error.to_owned(),
        },
    };
    match result.stderr_lossy().trim() {
        "" => reason,
        stderr => format!("{reason}\n{stderr}"),
    }
}
