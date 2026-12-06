//! The events of a started session: what a launcher appends between its
//! `launched` event and the end, in what order, and how a failure still
//! leaves the record ended. The launcher supplies the ports
//! ([`LifecyclePorts`]: where events go, how to read the state back) and the
//! closures that spawn or open the session. Anything that names a harness, a
//! host registry or a config stays in the launcher.
//!
//! Headless ([`run_headless_session`]): the agent is spawned directly. Its
//! pid is attached and the session moves to `running` as soon as the process
//! exists. On exit come `outcome`, `state_changed` to `ended`, and `ended`.
//!
//! Interactive ([`run_interactive_session`]): the session opens on a host. A
//! host that waits (its open call returns only when the person leaves the
//! session) ends the record with the real exit code. A host that does not
//! wait only launched the session, so the record is left `running` for a
//! hook or reconcile to end.
//!
//! Hooks change the session's state while the launcher works. So every end
//! reads the state from the log first ([`end_session`]) and never writes a
//! second `state_changed` to `ended`.
//!
//! The whole module is experimental, as in the TypeScript twin.

use serde::{Deserialize, Serialize};

use super::model::{SessionDoneOutcome, SessionOutcome, SessionParent, SessionRunState};
use crate::env::EnvSource;
use crate::envelope::{
    INVOCATION_PID_ENV_VAR, correlation_from_env, lineage_from_env, new_run_id, read_tag,
};
use crate::js;

/// The events the lifecycle appends. The launcher appends `launched` and
/// harness-specific events.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum LifecycleEvent<Ho> {
    /// The session's process or pane is attached.
    HostAttached {
        /// The host; `None` for headless.
        host: Option<Ho>,
        /// The harness's own session id, when known.
        harness_session_id: Option<String>,
        /// The process's pid, when known.
        pid: Option<i64>,
    },
    /// The session moved to another state.
    StateChanged {
        /// The state the lifecycle saw.
        from: Option<SessionRunState>,
        /// The new state.
        to: SessionRunState,
        /// Why.
        cause: String,
    },
    /// How it ended.
    Outcome {
        /// The outcome.
        outcome: SessionOutcome,
        /// The exit code, when there was one.
        exit_code: Option<i64>,
    },
    /// It ended.
    Ended,
}

/// Where a session's events go and how its state is read back. The methods
/// take `&self`: a port that records keeps its state in a `RefCell` or a
/// `Mutex`.
pub trait LifecyclePorts<Ho> {
    /// Appends `event` stamped `ts` (`None`: now) to the session's log. A
    /// port that cannot write keeps the error and reports it itself; the
    /// lifecycle still appends the end.
    fn emit(&self, event: LifecycleEvent<Ho>, ts: Option<&str>);
    /// The session's current state, from its log. `None` while it has no record.
    fn state(&self) -> Option<SessionRunState>;
    /// The current instant, RFC 3339.
    fn now(&self) -> String;
    /// Called once when this start sees the session end (a run's `run.end`, say).
    fn on_end(&self, outcome: SessionDoneOutcome, at: &str) {
        let _ = (outcome, at);
    }
}

/// Ends the session. Appends `state_changed` from the state the log shows
/// now (else `fallback`) to `ended`, unless a hook already ended it. Then
/// appends `ended`. Both are stamped `at`. `cause` goes on the
/// `state_changed` event.
pub fn end_session<Ho>(
    ports: &(impl LifecyclePorts<Ho> + ?Sized),
    fallback: SessionRunState,
    at: &str,
    cause: &str,
) {
    let now = ports.state().unwrap_or(fallback);
    if now != SessionRunState::Ended {
        ports.emit(
            LifecycleEvent::StateChanged {
                from: Some(now),
                to: SessionRunState::Ended,
                cause: cause.to_string(),
            },
            Some(at),
        );
    }
    ports.emit(LifecycleEvent::Ended, Some(at));
}

/// Records a failed start: outcome `failed`, the end, and `on_end`.
fn end_failed<Ho>(ports: &(impl LifecyclePorts<Ho> + ?Sized), from: SessionRunState) {
    let at = ports.now();
    ports.emit(
        LifecycleEvent::Outcome {
            outcome: SessionOutcome::Failed,
            exit_code: None,
        },
        Some(&at),
    );
    end_session(ports, from, &at, "spawn_failed");
    ports.on_end(SessionDoneOutcome::Failed, &at);
}

/// Records a finished run: its outcome from the exit code (`timeout` when
/// the launcher killed it at its time limit), the end, and `on_end` (a
/// timeout is a failure there).
fn end_exited<Ho>(
    ports: &(impl LifecyclePorts<Ho> + ?Sized),
    from: SessionRunState,
    exit_code: i64,
    at: &str,
    timed_out: bool,
) {
    let outcome = if timed_out {
        SessionOutcome::Timeout
    } else if exit_code == 0 {
        SessionOutcome::Ok
    } else {
        SessionOutcome::Failed
    };
    ports.emit(
        LifecycleEvent::Outcome {
            outcome,
            exit_code: Some(exit_code),
        },
        Some(at),
    );
    end_session(ports, from, at, "exit");
    ports.on_end(
        if outcome == SessionOutcome::Ok {
            SessionDoneOutcome::Ok
        } else {
            SessionDoneOutcome::Failed
        },
        at,
    );
}

/// What a headless run returns: its exit code, and whether the launcher
/// killed it at its time limit.
pub trait HeadlessExit {
    /// The exit code.
    fn exit_code(&self) -> i64;
    /// Whether the launcher killed it at its time limit.
    fn timed_out(&self) -> bool {
        false
    }
}

/// A plain [`HeadlessExit`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadlessResult {
    /// The exit code.
    pub exit_code: i64,
    /// Whether the launcher killed it at its time limit.
    #[serde(default)]
    pub timed_out: bool,
}

impl HeadlessExit for HeadlessResult {
    fn exit_code(&self) -> i64 {
        self.exit_code
    }
    fn timed_out(&self) -> bool {
        self.timed_out
    }
}

/// Runs a headless session the launcher has already recorded as `launched`.
/// `spawn` starts the agent and calls the callback it is given with the pid as
/// soon as the process exists. If the launcher dies mid-run, the pid in the
/// record shows whether the agent is orphaned or still running. A spawn that
/// fails still ends the record (`failed`) before the error is returned.
/// `after_exit` runs before the outcome is written, so whatever it appends
/// (output, usage) comes before the end. If it fails, the record is still
/// ended with the real exit code and then its error is returned. A result
/// that timed out ends the record with outcome `timeout`.
///
/// # Errors
///
/// What `spawn` or `after_exit` returned, after the record is ended.
pub fn run_headless_session<Ho, R, E>(
    ports: &(impl LifecyclePorts<Ho> + ?Sized),
    spawn: impl FnOnce(&mut dyn FnMut(u32)) -> Result<R, E>,
    after_exit: impl FnOnce(&R, &str) -> Result<(), E>,
) -> Result<R, E>
where
    R: HeadlessExit,
{
    let mut state = SessionRunState::Starting;
    let spawned = spawn(&mut |pid| {
        ports.emit(
            LifecycleEvent::HostAttached {
                host: None,
                harness_session_id: None,
                pid: Some(i64::from(pid)),
            },
            None,
        );
        ports.emit(
            LifecycleEvent::StateChanged {
                from: Some(SessionRunState::Starting),
                to: SessionRunState::Running,
                cause: "spawn".to_string(),
            },
            None,
        );
        state = SessionRunState::Running;
    });
    let result = match spawned {
        Ok(result) => result,
        Err(e) => {
            end_failed(ports, state);
            return Err(e);
        }
    };
    let ended_at = ports.now();
    let after = after_exit(&result, &ended_at);
    end_exited(
        ports,
        state,
        result.exit_code(),
        &ended_at,
        result.timed_out(),
    );
    after.map(|()| result)
}

/// What a host's open call reports.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostOpened {
    /// The exit code.
    pub exit_code: i64,
    /// The harness's own session id when the host found one.
    pub harness_session_id: Option<String>,
}

/// How [`run_interactive_session`] opens a session on a host.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct InteractiveRun<Ho> {
    /// The host.
    pub host: Ho,
    /// Whether the host's open call returns only once the session is over.
    pub waits: bool,
    /// The harness session id the launch set in advance. It wins over the host's.
    pub preset_harness_session_id: Option<String>,
}

impl<Ho> InteractiveRun<Ho> {
    /// A run on `host`, which waits or not, with no preset harness session id.
    pub fn new(host: Ho, waits: bool) -> Self {
        Self {
            host,
            waits,
            preset_harness_session_id: None,
        }
    }

    /// With the harness session id the launch set in advance.
    #[must_use]
    pub fn preset_harness_session_id(mut self, id: impl Into<String>) -> Self {
        self.preset_harness_session_id = Some(id.into());
        self
    }
}

/// What [`run_interactive_session`] returns: the host's result and when the
/// session ended. A harness session id the launch set in advance wins over
/// the host's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InteractiveResult {
    /// The exit code the host reported.
    pub exit_code: i64,
    /// The harness's own session id.
    pub harness_session_id: Option<String>,
    /// When the session ended, for a host that waits. `None` while it is
    /// still running.
    pub ended_at: Option<String>,
}

/// Opens an interactive session and records the result.
///
/// `open` opens the session on the host. It writes the `launched` event
/// itself once the host and the harness are known to be available (the
/// TypeScript twin passes a `beforeLaunch` callback for that), so a start
/// that cannot happen writes nothing, and returns an error when the session
/// could not be opened. If it fails after the record was written, the record
/// is ended `failed`, so no record is left `starting`. `after_attach` appends
/// what the host's result adds right after `host_attached`.
///
/// For a host that waits, the session is over when `open` returns. Unless a
/// hook already moved it, it goes to `running` and then ends with the exit
/// code. For a host that does not wait, the session is `running` once
/// attached.
///
/// # Errors
///
/// What `open` returned, after the record (if any) is ended `failed`.
pub fn run_interactive_session<Ho: Clone, E>(
    ports: &(impl LifecyclePorts<Ho> + ?Sized),
    run: &InteractiveRun<Ho>,
    open: impl FnOnce() -> Result<HostOpened, E>,
    after_attach: impl FnOnce(&HostOpened),
) -> Result<InteractiveResult, E> {
    let opened = match open() {
        Ok(opened) => opened,
        Err(e) => {
            // No record means the host or harness check failed before anything was written.
            if ports.state().is_some() {
                end_failed(ports, SessionRunState::Starting);
            }
            return Err(e);
        }
    };
    let harness_session_id = run
        .preset_harness_session_id
        .clone()
        .or_else(|| opened.harness_session_id.clone());
    ports.emit(
        LifecycleEvent::HostAttached {
            host: Some(run.host.clone()),
            harness_session_id: harness_session_id.clone(),
            pid: None,
        },
        None,
    );
    after_attach(&opened);
    let state_now = || ports.state().unwrap_or(SessionRunState::Starting);
    if !run.waits {
        if state_now() == SessionRunState::Starting {
            ports.emit(
                LifecycleEvent::StateChanged {
                    from: Some(SessionRunState::Starting),
                    to: SessionRunState::Running,
                    cause: "host_attached".to_string(),
                },
                None,
            );
        }
        return Ok(InteractiveResult {
            exit_code: opened.exit_code,
            harness_session_id,
            ended_at: None,
        });
    }
    let ended_at = ports.now();
    if state_now() == SessionRunState::Starting {
        ports.emit(
            LifecycleEvent::StateChanged {
                from: Some(SessionRunState::Starting),
                to: SessionRunState::Running,
                cause: "host_returned".to_string(),
            },
            Some(&ended_at),
        );
    }
    end_exited(
        ports,
        SessionRunState::Starting,
        opened.exit_code,
        &ended_at,
        false,
    );
    Ok(InteractiveResult {
        exit_code: opened.exit_code,
        harness_session_id,
        ended_at: Some(ended_at),
    })
}

/// The run a session belongs to, and whether this start created it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunContext {
    /// The run.
    pub run: String,
    /// What it is about.
    pub subject: Option<String>,
    /// Whether this start owns the run (and so journals its start and end).
    pub minted: bool,
    /// The run in whose environment this start was made, when the launcher
    /// chose a different run.
    pub parent_run: Option<String>,
}

/// The given run, else the run tag in `env`, else a new one. A given run that
/// differs from the run tag already in `env` is a new run on purpose. It
/// nests under the environment's run (`parent_run`) and counts as minted. The
/// subject is the given one, else the subject tag, else `fallback_subject`.
/// Tags are read as [`correlation_from_env`] reads them.
pub fn resolve_run(
    given_run: Option<&str>,
    given_subject: Option<&str>,
    fallback_subject: Option<&str>,
    env: &(impl EnvSource + ?Sized),
) -> RunContext {
    let from_env = correlation_from_env(env);
    let run = given_run
        .map(str::to_string)
        .or_else(|| from_env.run.clone());
    let nested = match (given_run, from_env.run.as_deref()) {
        (Some(given), Some(inherited)) => given != inherited,
        _ => false,
    };
    RunContext {
        minted: run.is_none() || nested,
        run: run.unwrap_or_else(|| new_run_id(None)),
        parent_run: if nested { from_env.run } else { None },
        subject: given_subject
            .map(str::to_string)
            .or(from_env.subject)
            .or_else(|| fallback_subject.map(str::to_string)),
    }
}

/// Whether `id` is safe to look up as a directory name:
/// `^[A-Za-z0-9][A-Za-z0-9._-]*$`.
fn is_safe_id(id: &str) -> bool {
    let mut bytes = id.bytes();
    bytes.next().is_some_and(|b| b.is_ascii_alphanumeric())
        && bytes.all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// The session and op invocation that launched session `id`, read from
/// `env`. Each is kept only if it is a live launcher. The parent session must
/// have a record (`parent_ended_at` answers `Some` with its `endedAt`) that
/// had not ended before `started_at`. The invocation's process (the
/// invocation pid tag) must be alive (`pid_alive`). Otherwise a variable left
/// in a long-lived shell, or by a crashed op, would create a false parent
/// link.
///
/// `parent_ended_at` returns `None` when the parent has no record,
/// `Some(None)` when it has not ended. The pid tag is read as JavaScript's
/// `Number` reads it, so `0x10` is 16.
#[allow(clippy::option_option, reason = "no record differs from not ended")]
pub fn resolve_lineage(
    id: &str,
    started_at: &str,
    parent_ended_at: impl FnOnce(&str) -> Option<Option<String>>,
    pid_alive: impl FnOnce(u32) -> bool,
    env: &(impl EnvSource + ?Sized),
) -> Option<SessionParent> {
    let (session, invocation) = lineage_from_env(env, Some(id))?;
    let session = session.filter(|s| {
        let record = if is_safe_id(s) {
            parent_ended_at(s)
        } else {
            None
        };
        let ended = |ended_at: &Option<String>| {
            matches!(
                (
                    ended_at.as_deref().and_then(js::parse_instant_ms),
                    js::parse_instant_ms(started_at)
                ),
                (Some(end), Some(start)) if end < start
            )
        };
        record.is_some_and(|r| !ended(&r))
    });
    let pid = read_tag(env, INVOCATION_PID_ENV_VAR).map_or(f64::NAN, |t| js::js_number(&t));
    // A pid of 0 or less is not a single process: `kill(0)` would signal a group.
    let live =
        pid.fract() == 0.0 && pid > 0.0 && pid <= f64::from(u32::MAX) && pid_alive(pid_u32(pid));
    let invocation = invocation.filter(|_| live);
    if session.is_none() && invocation.is_none() {
        None
    } else {
        Some(SessionParent {
            session,
            invocation,
        })
    }
}

#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "checked integral and within u32"
)]
fn pid_u32(pid: f64) -> u32 {
    pid as u32
}
