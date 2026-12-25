//! How a launched agent process is tagged: the environment a launcher sets on
//! every launch and resume, read back by the process scan and by the agent's
//! own tools.
//!
//! Every tag is set under its `OBSERVE_*` name and, for readers older than
//! 0.3.3, under its `SDLC_*` name too. Readers use the `SDLC_*` value when it
//! is set and differs, else the `OBSERVE_*` value (see
//! [`read_tag`](crate::read_tag)).

use command_seam::RunOptions;

use crate::env::EnvSource;
use crate::envelope::{
    INVOCATION_ENV_VAR, INVOCATION_PID_ENV_VAR, RUN_ENV_VAR, SESSION_ENV_VAR, SUBJECT_ENV_VAR,
    read_tag, with_legacy_names,
};
use crate::machine::{MACHINE_ENV_VAR, machine_id};

/// Whether `id` has the shape `crypto.randomUUID()` produces, letters in
/// either case. A launcher mints session ids in this shape; the session model
/// itself accepts any string. Check an id with it before using it as a
/// directory name.
pub fn is_session_id(id: &str) -> bool {
    let groups: Vec<&str> = id.split('-').collect();
    groups.len() == 5
        && groups
            .iter()
            .zip([8, 4, 4, 4, 12])
            .all(|(g, len)| g.len() == len && g.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// The project root a session was launched from. An installed hook has a
/// fixed command that cannot carry it, so a hook reporter reads it from here.
/// Writers also set `SDLC_PROJECT_ROOT`; readers accept either.
pub const PROJECT_ROOT_ENV_VAR: &str = "OBSERVE_PROJECT_ROOT";
/// Names the task the session works on. Empty when there is none. Writers
/// also set `SDLC_TASK`; readers accept either.
pub const TASK_ENV_VAR: &str = "OBSERVE_TASK";
/// The exact command the agent should run its tool as. Unset when the
/// session has no pin. Writers also set `SDLC_PINNED_CMD`; readers accept
/// either.
pub const PINNED_CMD_ENV_VAR: &str = "OBSERVE_PINNED_CMD";
/// Who runs the session's work, as the launcher's text for it (for example a
/// `harness/model@effort` reference). Empty when unknown. This crate carries
/// the text and does not parse it. Writers also set `SDLC_AUTHOR`; readers
/// accept either.
pub const AUTHOR_ENV_VAR: &str = "OBSERVE_AUTHOR";

/// What [`session_env`] tags a session's agent process with.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct SessionEnvOptions {
    /// The session's id.
    pub id: String,
    /// The pinned command the agent should run its tool as.
    pub pin: Option<String>,
    /// The task the session works on, when the caller knows one.
    pub task: Option<String>,
    /// The project root of the launch. Unset, the tag stays unset.
    pub project_root: Option<String>,
    /// The run the session belongs to.
    pub run: Option<String>,
    /// What the run is about; defaults to the task.
    pub subject: Option<String>,
    /// Who runs the work, as the launcher's text.
    pub author: Option<String>,
    /// This machine's id; defaults to [`machine_id`].
    pub machine: Option<String>,
}

impl SessionEnvOptions {
    /// Options for session `id` with nothing else set.
    pub fn new(id: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            ..Self::default()
        }
    }

    /// With the pinned command.
    #[must_use]
    pub fn pin(mut self, pin: impl Into<String>) -> Self {
        self.pin = Some(pin.into());
        self
    }

    /// With the task.
    #[must_use]
    pub fn task(mut self, task: impl Into<String>) -> Self {
        self.task = Some(task.into());
        self
    }

    /// With the project root.
    #[must_use]
    pub fn project_root(mut self, root: impl Into<String>) -> Self {
        self.project_root = Some(root.into());
        self
    }

    /// With the run.
    #[must_use]
    pub fn run(mut self, run: impl Into<String>) -> Self {
        self.run = Some(run.into());
        self
    }

    /// With the subject.
    #[must_use]
    pub fn subject(mut self, subject: impl Into<String>) -> Self {
        self.subject = Some(subject.into());
        self
    }

    /// With the author text.
    #[must_use]
    pub fn author(mut self, author: impl Into<String>) -> Self {
        self.author = Some(author.into());
        self
    }

    /// With this machine's id, so [`machine_id`] is not called.
    #[must_use]
    pub fn machine(mut self, machine: impl Into<String>) -> Self {
        self.machine = Some(machine.into());
        self
    }
}

/// Environment to set on a child, in order: `Some` sets the variable, `None`
/// unsets it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SessionEnv(pub Vec<(String, Option<String>)>);

impl SessionEnv {
    /// The value set for `name`: `Some(None)` when it is unset on purpose,
    /// `None` when the list does not name it.
    #[allow(
        clippy::option_option,
        reason = "named-and-unset differs from not named"
    )]
    pub fn get(&self, name: &str) -> Option<Option<&str>> {
        self.0
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_deref())
    }

    /// `opts` with every variable set or removed.
    pub fn apply(&self, mut opts: RunOptions) -> RunOptions {
        for (name, value) in &self.0 {
            opts = match value {
                Some(v) => opts.env(name, v),
                None => opts.env_remove(name),
            };
        }
        opts
    }
}

/// Env tags for a session's agent process, applied on every launch and
/// resume. Each tag is set under its `OBSERVE_*` name and its legacy `SDLC_*`
/// name, and always overridden so a parent session's value does not leak
/// through:
///
/// - `OBSERVE_SESSION` is the session's `id`.
/// - `OBSERVE_TASK` is the given task or empty.
/// - `OBSERVE_RUN` is empty when the session has no run.
/// - `OBSERVE_SUBJECT` is the given subject, else the task, else empty.
/// - `OBSERVE_INVOCATION` and its pid are empty. The agent's own tool calls
///   set their own, and the launching op's values must not look like theirs.
/// - `OBSERVE_AUTHOR` is the given author text or empty.
/// - `OBSERVE_PINNED_CMD` is the given `pin`, unset when there is none.
/// - `OBSERVE_PROJECT_ROOT` is the given project root, unset when there is none.
/// - `OBSERVE_MACHINE_ID` carries `machine`, so the session's hook processes
///   do not probe the platform per tool call. Without `machine` it calls
///   [`machine_id`], with that function's side effects.
///
/// A launcher reads the parent's session and invocation from its own
/// environment before these overwrite them for the child.
pub fn session_env(session: &SessionEnvOptions) -> SessionEnv {
    let task = session.task.clone().unwrap_or_default();
    SessionEnv(with_legacy_names(vec![
        (SESSION_ENV_VAR, Some(session.id.clone())),
        (PROJECT_ROOT_ENV_VAR, session.project_root.clone()),
        (TASK_ENV_VAR, Some(task.clone())),
        (RUN_ENV_VAR, Some(session.run.clone().unwrap_or_default())),
        (
            SUBJECT_ENV_VAR,
            Some(session.subject.clone().unwrap_or(task)),
        ),
        (INVOCATION_ENV_VAR, Some(String::new())),
        (INVOCATION_PID_ENV_VAR, Some(String::new())),
        (
            AUTHOR_ENV_VAR,
            Some(session.author.clone().unwrap_or_default()),
        ),
        (PINNED_CMD_ENV_VAR, session.pin.clone()),
        (
            MACHINE_ENV_VAR,
            Some(session.machine.clone().unwrap_or_else(machine_id)),
        ),
    ]))
}

/// The author text in `env`, read from [`AUTHOR_ENV_VAR`] or `SDLC_AUTHOR`
/// (the `SDLC_*` value wins when it differs). `None` when unset or empty.
pub fn author_from_env(env: &(impl EnvSource + ?Sized)) -> Option<String> {
    read_tag(env, AUTHOR_ENV_VAR).filter(|v| !v.is_empty())
}
