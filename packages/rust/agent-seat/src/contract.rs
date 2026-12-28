//! The host contract: somewhere on this machine a person's work can be put
//! in front of them, a terminal tab, a workspace in a multiplexer, an editor.
//!
//! A [`Host`] fulfils the contract in parts. Each part is a trait of its own
//! ([`SessionPart`], [`SendPart`], ...) that a host hands out from an
//! accessor ([`Host::send_part`], ...) only when its app supports it, so an
//! app that can open an agent session but not run an arbitrary command is
//! still a host. A caller asks for the part it needs with [`require_part`]
//! and gets a [`HostPartMissing`] naming the host and the part when it is
//! missing, never a silent fallback to another host: the person chose this
//! one.

use std::collections::BTreeMap;
use std::fmt;
use std::str::FromStr;
use std::sync::Arc;

use indexmap::IndexMap;
use osdlc_agent_call::{ClaudeLaunchFlags, ModelChoice};
use serde::{Deserialize, Deserializer, Serialize};

pub use detect_harness::Platform;

/// Where a session opens: one of the built-in hosts. Every host is a
/// wrapper that runs any harness, so `HostName` names where and
/// [`Harness`] names which.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum HostName {
    /// The caller's own terminal.
    Terminal,
    /// The Orca app.
    Orca,
    /// The cmux app.
    Cmux,
    /// tmux.
    Tmux,
    /// The herdr terminal multiplexer.
    Herdr,
    /// The Herdr desktop app.
    HerdrApp,
    /// The otty app.
    Otty,
    /// WezTerm.
    Wezterm,
    /// VS Code, Cursor or Windsurf, through the companion extension.
    Vscode,
    /// A JetBrains IDE, through the companion plugin.
    Jetbrains,
    /// A new GUI terminal window.
    Window,
}

/// Every [`HostName`], in a fixed order.
pub const HOST_NAMES: [HostName; 11] = [
    HostName::Terminal,
    HostName::Orca,
    HostName::Cmux,
    HostName::Tmux,
    HostName::Herdr,
    HostName::HerdrApp,
    HostName::Otty,
    HostName::Wezterm,
    HostName::Vscode,
    HostName::Jetbrains,
    HostName::Window,
];

impl HostName {
    /// The name as written in config and on the wire, such as `herdr-app`.
    pub fn as_str(self) -> &'static str {
        match self {
            HostName::Terminal => "terminal",
            HostName::Orca => "orca",
            HostName::Cmux => "cmux",
            HostName::Tmux => "tmux",
            HostName::Herdr => "herdr",
            HostName::HerdrApp => "herdr-app",
            HostName::Otty => "otty",
            HostName::Wezterm => "wezterm",
            HostName::Vscode => "vscode",
            HostName::Jetbrains => "jetbrains",
            HostName::Window => "window",
        }
    }
}

impl fmt::Display for HostName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// A name that is none of [`HOST_NAMES`].
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("unknown host '{0}'")]
pub struct UnknownHostName(pub String);

impl FromStr for HostName {
    type Err = UnknownHostName;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        HOST_NAMES
            .into_iter()
            .find(|h| h.as_str() == s)
            .ok_or_else(|| UnknownHostName(s.to_string()))
    }
}

/// The coding-agent CLI a session runs, by its tool id: a built-in one
/// (`claude`, `codex`, ...) or one a caller declares. See
/// [`validate_harness`](crate::validate_harness).
pub type Harness = String;

/// Environment changes for a process: a value sets the variable, `None`
/// unsets it. Kept in the order given, which is the order they are applied.
pub type EnvOverrides = IndexMap<String, Option<String>>;

/// The variable a host sets in the pane to the caller's session id, so a
/// process there (a hook, a wrapper) can tell which session it belongs to.
/// Set on POSIX only (on Windows it would force the command through
/// PowerShell), except by the `terminal` host, which starts the process
/// itself, and the `window` host, whose line is for a POSIX shell: they set
/// it on every platform. A value the caller sets for this name in `env` wins.
pub const SESSION_ID_ENV: &str = "AGENT_SEAT_SESSION_ID";

/// The exit code a waiting host reports for a session it killed at the
/// deadline (the `timeout(1)` convention).
pub const WAIT_TIMEOUT_EXIT: i32 = 124;

/// Hosts that can hold a launch until the session exits, when asked to
/// ([`WaitRequest`]).
///
/// Experimental: to become a declaration on the host, like `acks_send`.
pub fn host_can_wait(host: HostName) -> bool {
    matches!(host, HostName::Tmux | HostName::Window)
}

/// The harness's executable: one word (a name on `PATH` or an absolute
/// path), or a launcher prefix (`["npx", "-y", "claude"]`) whose words lead
/// the argv.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Binary {
    /// One word.
    One(String),
    /// A launcher prefix.
    Words(Vec<String>),
}

impl Binary {
    /// The words, one or several.
    pub fn words(&self) -> Vec<String> {
        match self {
            Binary::One(w) => vec![w.clone()],
            Binary::Words(ws) => ws.clone(),
        }
    }
}

impl From<&str> for Binary {
    fn from(s: &str) -> Self {
        Binary::One(s.to_string())
    }
}

impl From<String> for Binary {
    fn from(s: String) -> Self {
        Binary::One(s)
    }
}

impl From<Vec<String>> for Binary {
    fn from(ws: Vec<String>) -> Self {
        Binary::Words(ws)
    }
}

/// Called when a waiting host killed the session at its deadline.
pub type DeadlineCallback = Arc<dyn Fn() + Send + Sync>;

/// Hold the launch until what it opened exits (a visible scheduled run): the
/// host returns the process's own exit code, or [`WAIT_TIMEOUT_EXIT`] after
/// killing the session at `timeout_ms`. `run_id` names the session on `tmux`
/// so a person can find it (`tmux attach -t …`); `window` has no name to give.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaitRequest {
    /// Names the session after the run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    /// The time left, milliseconds; `None` waits as long as the process runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
    /// Called by the host when it killed the session because `timeout_ms`
    /// ran out, before it returns: the only reliable sign of a deadline kill,
    /// since a process may itself exit [`WAIT_TIMEOUT_EXIT`].
    #[serde(skip)]
    pub on_deadline: Option<DeadlineCallback>,
}

impl fmt::Debug for WaitRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("WaitRequest")
            .field("run_id", &self.run_id)
            .field("timeout_ms", &self.timeout_ms)
            .field("on_deadline", &self.on_deadline.as_ref().map(|_| "Fn"))
            .finish()
    }
}

/// Open an interactive coding-agent session with `prompt` as its first
/// message. Other harnesses ignore the Claude-only flags in `claude`; `via`,
/// `model` and `effort` apply to claude, codex and pi.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRequest {
    /// The working directory.
    pub cwd: String,
    /// Which agent CLI runs.
    pub harness: Harness,
    /// The harness's executable or launcher prefix.
    pub binary: Binary,
    /// The first message.
    pub prompt: String,
    /// Tab / workspace title for hosts that show one.
    pub title: String,
    /// The caller's readable name for the session, fixed for its life
    /// (`PR-1234-fix-login`). `tmux` names the tmux session after it:
    /// anything outside `[A-Za-z0-9_-]` becomes `-`, it is cut to 64
    /// characters, and a name already taken gets `-2`, `-3` and so on. Give a
    /// `session_id` too: the later parts find a named session by its id,
    /// never by the name or by `cwd` alone. Every other host ignores it and
    /// shows `title`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Env vars set on the harness process.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<EnvOverrides>,
    /// A command prefix the harness argv runs under (`my-wrapper run --`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wrap: Option<Vec<String>>,
    /// The caller's id for this session: the host binds the pane it opens to
    /// it, so later parts given the same id reach this pane.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// The resolved model passed as the harness's model flag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The resolved effort passed as the harness's effort flag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// The launch mode the model needs, as flags before the model flag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub via: Option<Vec<String>>,
    /// Argv a per-launch observation adds before the prompt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub injected_argv: Option<Vec<String>>,
    /// A visible run's wait; only a host that can wait honours it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait: Option<WaitRequest>,
    /// Whether the new pane comes to the front (default true). `false` opens
    /// it in the background on `orca` and `herdr-app`, and focus brings it
    /// forward later. `window` does not raise the app for `false`, but the
    /// app may still come forward. Every other host ignores this field:
    /// `tmux`, `cmux`, `herdr` and `otty` always open in the background.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focus: Option<bool>,
    /// The Claude-only launch flags.
    #[serde(flatten)]
    pub claude: ClaudeLaunchFlags,
}

impl SessionRequest {
    /// A request with the required fields and nothing else set.
    pub fn new(
        cwd: impl Into<String>,
        harness: impl Into<String>,
        binary: impl Into<Binary>,
        prompt: impl Into<String>,
        title: impl Into<String>,
    ) -> Self {
        Self {
            cwd: cwd.into(),
            harness: harness.into(),
            binary: binary.into(),
            prompt: prompt.into(),
            title: title.into(),
            name: None,
            env: None,
            wrap: None,
            session_id: None,
            model: None,
            effort: None,
            via: None,
            injected_argv: None,
            wait: None,
            focus: None,
            claude: ClaudeLaunchFlags::default(),
        }
    }

    /// The model, effort and launch mode as agent-call's [`ModelChoice`].
    pub fn choice(&self) -> ModelChoice {
        ModelChoice {
            model: self.model.clone(),
            effort: self.effort.clone(),
            via: self.via.clone().unwrap_or_default(),
        }
    }
}

/// Run a command in a terminal the person can see.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandRequest {
    /// The working directory.
    pub cwd: String,
    /// The command.
    pub argv: Vec<String>,
    /// Tab / workspace title for hosts that show one.
    pub title: String,
    /// See [`SessionRequest::name`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Env vars set on the command.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<EnvOverrides>,
    /// The caller's session id to bind the pane to; the command also finds it
    /// in [`SESSION_ID_ENV`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// See [`SessionRequest::wait`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait: Option<WaitRequest>,
    /// See [`SessionRequest::focus`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focus: Option<bool>,
}

/// A query for live sessions: the caller's session id when it has one, else
/// (or for a session launched before ids were bound) the working directory.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FindQuery {
    /// The working directory.
    pub cwd: String,
    /// The caller's session id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
}

impl FindQuery {
    /// A query by working directory alone.
    pub fn at(cwd: impl Into<String>) -> Self {
        Self {
            cwd: cwd.into(),
            session_id: None,
        }
    }

    /// A query for the session `session_id`, opened in `cwd`.
    pub fn session(cwd: impl Into<String>, session_id: impl Into<String>) -> Self {
        Self {
            cwd: cwd.into(),
            session_id: Some(session_id.into()),
        }
    }
}

/// Deliver `text` into a session that is already open.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendRequest {
    /// The working directory of the session.
    pub cwd: String,
    /// The caller's session id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// The text to deliver.
    pub text: String,
    /// The harness of the session being addressed: a host that can attribute
    /// terminals to a harness narrows to that one and refuses when there is
    /// not exactly one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub harness: Option<Harness>,
}

impl SendRequest {
    /// The query part of the request.
    pub fn query(&self) -> FindQuery {
        FindQuery {
            cwd: self.cwd.clone(),
            session_id: self.session_id.clone(),
        }
    }
}

/// One live-or-dead session a host found.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundSession {
    /// The queried cwd from `find`; from `list`, the folder the host reports
    /// for the pane (empty when it reports none).
    pub cwd: String,
    /// Best-known harness identity, or `None` when the host cannot tell.
    pub harness: Option<Harness>,
    /// Whether an agent (or, for some hosts, any terminal) is live there. On
    /// tmux false is a dead pane, kept by `remain-on-exit`.
    /// `list_harness_processes` places no process in a session that is false
    /// and has a `tty`.
    pub alive: bool,
    /// ISO timestamp of last output, when the host has that signal.
    pub last_output_at: Option<String>,
    /// The host's own identifier for the pane: `None` when the host never
    /// reports one, `Some(None)` when it reports none for this pane.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "double_option"
    )]
    pub handle: Option<Option<String>>,
    /// The caller's session id the pane was opened for: `None` from a host
    /// that cannot report it, `Some(None)` when the pane has none.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "double_option"
    )]
    pub session_id: Option<Option<String>>,
    /// The title the host shows for the pane now: the name a person gave its
    /// tab, or the one the program in it set. Not the title the session was
    /// opened with. `None` from a host that cannot report it, `Some(None)`
    /// when it reports none.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "double_option"
    )]
    pub title: Option<Option<String>>,
    /// A process in the pane: the one the host started in it (tmux's
    /// `pane_pid`, usually a shell), or the one in its foreground
    /// (`herdr-app`). `None` from a host that cannot report it, `Some(None)`
    /// when it reports none for this pane. [`list_harness_processes`] places
    /// a process in the pane when it is this one or was started under it.
    ///
    /// [`list_harness_processes`]: crate::list_harness_processes
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "double_option"
    )]
    pub pid: Option<Option<u32>>,
    /// The pane's terminal device, such as `/dev/ttys012`. `None` from a host
    /// that cannot report it, `Some(None)` when it reports none for this pane.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "double_option"
    )]
    pub tty: Option<Option<String>>,
    /// Every harness process found in the pane, in process-table order. Set
    /// only by [`list_harness_processes`], and only on a session whose pane it
    /// could match: the host reports a `pid` or a `tty` for it, or marks its
    /// panes in the environment ([`Host::pane_env`]). An empty list means none
    /// was found in the pane the host reported, which for tmux is the
    /// session's current pane. A host that marks its panes has it left off
    /// while a harness process is running whose environment could not be read
    /// (such as another user's): that process may be in any of them.
    ///
    /// [`list_harness_processes`]: crate::list_harness_processes
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub processes: Option<Vec<HarnessProcess>>,
}

impl FoundSession {
    /// A session with the fields every host reports and none of the optional
    /// ones (`handle`, `session_id`, `title`, `pid`, `tty`, `processes`).
    pub fn new(
        cwd: impl Into<String>,
        harness: Option<Harness>,
        alive: bool,
        last_output_at: Option<String>,
    ) -> Self {
        Self {
            cwd: cwd.into(),
            harness,
            alive,
            last_output_at,
            handle: None,
            session_id: None,
            title: None,
            pid: None,
            tty: None,
            processes: None,
        }
    }
}

/// One running harness process, as [`list_harness_processes`] reports it.
///
/// Experimental: placing a process in a host's pane has been run on macOS
/// only, and the file Claude Code keeps per process is not documented.
///
/// [`list_harness_processes`]: crate::list_harness_processes
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessProcess {
    /// Which harness it is.
    pub harness: Harness,
    /// Its process id.
    pub pid: u32,
    /// The process that started it.
    pub ppid: u32,
    /// Its working folder, or `None` when that could not be read.
    pub cwd: Option<String>,
    /// Its terminal device, such as `/dev/ttys012`, or `None` for a process
    /// with none (a headless run).
    pub tty: Option<String>,
    /// The harness's own id for the conversation the process has open, where
    /// it can be read: from the file the harness keeps for the process
    /// (Claude Code), else from an id on its command line. Only an id read
    /// from the harness's own file follows a new conversation started inside
    /// the process (`/clear`).
    pub conversation_id: Option<String>,
    /// The caller's session id the process was started for:
    /// [`SESSION_ID_ENV`] in its environment. `None` otherwise. On macOS it
    /// is read the same way as [`env`](Self::env), so it can hold the text of
    /// the next variable, a secret included.
    pub session_id: Option<String>,
    /// The variables asked for with
    /// [`env_keys`](crate::ListHarnessProcessesOptions::env_keys) that the
    /// process has in its environment, by name. A variable it does not have
    /// is absent, and one set to nothing is an empty string. Empty when the
    /// environment could not be read. `None` when `env_keys` was not given.
    ///
    /// On macOS, text shaped like `NAME=` after a space inside another value
    /// is read as a variable of its own. Only names made of letters, digits
    /// and `_`, not starting with a digit, are found: a variable with any
    /// other name is read as part of the value before it, so a value here can
    /// hold another variable's, a secret included.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<BTreeMap<String, String>>,
    /// The host whose pane the process runs in, when one of the hosts asked
    /// shows that pane.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<HostName>,
    /// That pane's [`FoundSession::handle`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handle: Option<String>,
}

/// Why a session was not, or cannot be, brought forward: the `kind` of a
/// [`FocusFailure`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FocusFailureKind {
    /// The host shows no such session. A caller can offer to open one.
    NotFound,
    /// The host's app is not running, is not installed or did not answer.
    /// Start it, or retry.
    HostUnavailable,
    /// This host, or this caller's place in it, cannot bring a session
    /// forward. Nothing to retry.
    Unsupported,
    /// The host answered and bringing the session forward did not work;
    /// `detail` is what the host printed.
    Failed,
}

impl FocusFailureKind {
    /// The wire spelling, such as `host-unavailable`.
    pub fn as_str(self) -> &'static str {
        match self {
            FocusFailureKind::NotFound => "not-found",
            FocusFailureKind::HostUnavailable => "host-unavailable",
            FocusFailureKind::Unsupported => "unsupported",
            FocusFailureKind::Failed => "failed",
        }
    }
}

/// Why a session was not brought forward, in the shape `@osdlc/result`'s
/// `Failure` has: a `kind` to branch on, a `message` for a person, and, where
/// the host has them, a `hint` (what to do next) and a `detail` (the host
/// command's own output).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[error("{message}")]
pub struct FocusFailure {
    /// What kind of failure.
    pub kind: FocusFailureKind,
    /// One sentence for a person: the host's own first line when its command
    /// printed an error.
    pub message: String,
    /// What to do next, when the host knows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    /// Everything the host command printed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl FocusFailure {
    /// A failure of `kind` with `message` and nothing more: the TypeScript
    /// `notFocused(kind, message)`.
    pub fn new(kind: FocusFailureKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            hint: None,
            detail: None,
        }
    }

    /// The same failure with `detail`; an empty one is left out.
    #[must_use]
    pub fn with_detail(mut self, detail: Option<String>) -> Self {
        self.detail = detail.filter(|d| !d.is_empty());
        self
    }

    /// The same failure with `hint`.
    #[must_use]
    pub fn with_hint(mut self, hint: Option<String>) -> Self {
        self.hint = hint;
        self
    }

    /// `not-found`: the host answered and shows no session for the query.
    /// `why` replaces the default message.
    pub fn no_session(query: &FindQuery, why: Option<String>) -> Self {
        let message = why.unwrap_or_else(|| {
            let which = query
                .session_id
                .as_ref()
                .map_or(String::new(), |id| format!(" for session '{id}'"));
            format!("No session is open at {}{which}.", query.cwd)
        });
        Self::new(FocusFailureKind::NotFound, message)
    }
}

/// What [`FocusResultPart::focus_result`] and [`CanFocusPart::can_focus`]
/// return: `Ok(())`, or a [`FocusFailure`] that says why.
pub type FocusResult = Result<(), FocusFailure>;

fn double_option<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d).map(Some)
}

/// What `list` returns: every session a host shows, and whether that is all
/// of them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionListing {
    /// The sessions.
    pub sessions: Vec<FoundSession>,
    /// False when the host could not be read in full: a session absent from
    /// an incomplete listing may still be running.
    pub complete: bool,
}

impl SessionListing {
    /// An empty listing, complete or not.
    pub fn empty(complete: bool) -> Self {
        Self {
            sessions: Vec::new(),
            complete,
        }
    }
}

/// Which workspace holds a cwd, and whether this call had to open it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedWorkspace {
    /// The workspace root that contains the cwd.
    pub root: String,
    /// False when a workspace already contained the cwd.
    pub opened: bool,
}

/// What a `send` attempt learned about whether the message landed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendReceipt {
    /// False for "nothing to send to" or "the host rejected the send": the
    /// caller tries its next route.
    pub accepted: bool,
    /// True only when the host itself confirmed the harness consumed the input.
    pub ack: bool,
    /// True when the host cannot tell whether the text landed: its app says
    /// so, gave no answer before it was stopped or closed the connection, or
    /// took the text and not the Enter after it. The caller must not send it
    /// again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub uncertain: bool,
}

impl SendReceipt {
    /// Not sent.
    pub const REFUSED: Self = Self {
        accepted: false,
        ack: false,
        uncertain: false,
    };
    /// Sent; the host has no confirmation.
    pub const SENT: Self = Self {
        accepted: true,
        ack: false,
        uncertain: false,
    };
    /// Sent and confirmed taken in.
    pub const ACKED: Self = Self {
        accepted: true,
        ack: true,
        uncertain: false,
    };
    /// It may have landed: the host cannot tell.
    pub const UNCERTAIN: Self = Self {
        accepted: true,
        ack: false,
        uncertain: true,
    };

    /// [`SendReceipt::SENT`] when `ok`, else [`SendReceipt::REFUSED`].
    pub fn sent_if(ok: bool) -> Self {
        if ok { Self::SENT } else { Self::REFUSED }
    }
}

/// How far a session's work has come, for [`ProgressPart`].
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionProgress {
    /// From 0 (nothing done) to 1 (all done); a number outside that is taken
    /// as the nearer end.
    pub fraction: f64,
    /// Short text shown beside the bar, such as the step's name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// A [`SendReceipt`] from a harness's own process or daemon.
pub type NativeSendResult = SendReceipt;

/// What `session` returns: the exit code to report, and the harness's own id
/// for the session it started when one could be found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionLaunch {
    /// The process's own exit code for a host that waits on it, 0 for one
    /// that hands the work to another app.
    pub exit_code: i32,
    /// The harness's session id, or `None`.
    pub conversation_id: Option<String>,
}

/// The name of one operation a host may fulfil.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HostPart {
    /// Open an agent session.
    Session,
    /// Run a command.
    Terminal,
    /// Deliver a message into an open session.
    Send,
    /// Find live sessions at a cwd.
    Find,
    /// List every session.
    List,
    /// Bring a session forward.
    Focus,
    /// Bring a session forward, saying why when it was not.
    FocusResult,
    /// Tell whether a session can be brought forward.
    CanFocus,
    /// Read a session's screen.
    Capture,
    /// Close a session's pane.
    Close,
    /// Interrupt a session.
    Interrupt,
    /// Change the title shown for a session.
    Retitle,
    /// Show the progress of a session.
    Progress,
    /// Open a workspace for a directory.
    OpenWorkspace,
}

/// Every [`HostPart`].
pub const HOST_PARTS: [HostPart; 14] = [
    HostPart::Session,
    HostPart::Terminal,
    HostPart::Send,
    HostPart::Find,
    HostPart::List,
    HostPart::Focus,
    HostPart::FocusResult,
    HostPart::CanFocus,
    HostPart::Capture,
    HostPart::Close,
    HostPart::Interrupt,
    HostPart::Retitle,
    HostPart::Progress,
    HostPart::OpenWorkspace,
];

impl HostPart {
    /// The name as written on the wire, such as `openWorkspace`.
    pub fn as_str(self) -> &'static str {
        match self {
            HostPart::Session => "session",
            HostPart::Terminal => "terminal",
            HostPart::Send => "send",
            HostPart::Find => "find",
            HostPart::List => "list",
            HostPart::Focus => "focus",
            HostPart::FocusResult => "focusResult",
            HostPart::CanFocus => "canFocus",
            HostPart::Capture => "capture",
            HostPart::Close => "close",
            HostPart::Interrupt => "interrupt",
            HostPart::Retitle => "retitle",
            HostPart::Progress => "progress",
            HostPart::OpenWorkspace => "openWorkspace",
        }
    }

    /// What [`HostPartMissing`]'s message calls the part's action.
    fn action(self) -> &'static str {
        match self {
            HostPart::Session => "open an agent session",
            HostPart::Terminal => "run a command",
            HostPart::Send => "deliver a message into an already-open session",
            HostPart::Find => "find live sessions at a cwd",
            HostPart::List => "list every session it shows",
            HostPart::Focus => "bring a session forward",
            HostPart::FocusResult => "say why a session was not brought forward",
            HostPart::CanFocus => "tell whether a session can be brought forward",
            HostPart::Capture => "read the recent screen text of a session",
            HostPart::OpenWorkspace => "open a workspace for a directory",
            HostPart::Close => "close the pane of a session",
            HostPart::Interrupt => "interrupt a session",
            HostPart::Retitle => "change the title it shows for a session",
            HostPart::Progress => "show the progress of a session",
        }
    }
}

/// A host was asked for a part it does not fulfil.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("host '{host}' cannot {}", part.action())]
pub struct HostPartMissing {
    /// The host that lacks the part.
    pub host: HostName,
    /// The part it lacks.
    pub part: HostPart,
}

/// What kind of failure a [`HostError`] is. The wire spelling is snake_case.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[non_exhaustive]
pub enum HostErrorKind {
    /// A request had an empty argv.
    EmptyArgv,
    /// An environment variable name is not a plain identifier.
    InvalidEnvName,
    /// An assignment prefix was asked to unset a variable.
    CannotUnset,
    /// The harness binary is empty or holds an empty word.
    InvalidBinary,
    /// The harness has no interactive launch.
    NoInteractiveLaunch,
    /// The harness has no flags for the requested model or effort.
    ModelArgsRefused,
    /// The program the host needs is not installed or not configured.
    NotInstalled,
    /// The host's app refused or failed the launch.
    LaunchFailed,
    /// The host's app answered without what the launch needs.
    UnexpectedReply,
    /// The host's server is not running.
    ServerNotRunning,
    /// No window or IDE has a workspace containing the cwd.
    NoWorkspace,
    /// A VS Code window refused the request.
    Refused,
}

impl HostErrorKind {
    /// The wire spelling, such as `launch_failed`.
    pub fn as_str(self) -> &'static str {
        match self {
            HostErrorKind::EmptyArgv => "empty_argv",
            HostErrorKind::InvalidEnvName => "invalid_env_name",
            HostErrorKind::CannotUnset => "cannot_unset",
            HostErrorKind::InvalidBinary => "invalid_binary",
            HostErrorKind::NoInteractiveLaunch => "no_interactive_launch",
            HostErrorKind::ModelArgsRefused => "model_args_refused",
            HostErrorKind::NotInstalled => "not_installed",
            HostErrorKind::LaunchFailed => "launch_failed",
            HostErrorKind::UnexpectedReply => "unexpected_reply",
            HostErrorKind::ServerNotRunning => "server_not_running",
            HostErrorKind::NoWorkspace => "no_workspace",
            HostErrorKind::Refused => "refused",
        }
    }
}

/// A part that opens something (`session`, `terminal`, `open_workspace`)
/// failed. The message carries the host's own words, usually its stderr.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct HostError {
    /// What kind of failure.
    pub kind: HostErrorKind,
    /// The message, as the TypeScript twin words it.
    pub message: String,
}

impl HostError {
    /// An error of `kind` with `message`.
    pub fn new(kind: HostErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
        }
    }

    /// A launch the host's app failed.
    pub(crate) fn launch(message: impl Into<String>) -> Self {
        Self::new(HostErrorKind::LaunchFailed, message)
    }
}

impl From<osdlc_agent_call::InteractiveError> for HostError {
    fn from(e: osdlc_agent_call::InteractiveError) -> Self {
        let kind = match e {
            osdlc_agent_call::InteractiveError::NoInteractiveLaunch(_) => {
                HostErrorKind::NoInteractiveLaunch
            }
            _ => HostErrorKind::ModelArgsRefused,
        };
        Self::new(kind, e.to_string())
    }
}

/// The OSes a host runs on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Platforms {
    /// Every OS.
    All,
    /// These only.
    Only(Vec<Platform>),
}

impl Platforms {
    /// Whether `platform` is among them.
    pub fn contains(&self, platform: &Platform) -> bool {
        match self {
            Platforms::All => true,
            Platforms::Only(list) => list.contains(platform),
        }
    }
}

impl Serialize for Platforms {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            Platforms::All => s.serialize_str("all"),
            Platforms::Only(list) => {
                let names: Vec<&str> = list.iter().map(Platform::as_str).collect();
                names.serialize(s)
            }
        }
    }
}

/// The `session` part: open an interactive agent session.
pub trait SessionPart {
    /// Opens the session; the error carries the host's stderr.
    ///
    /// # Errors
    /// [`HostError`] when the harness argv cannot be built or the launch fails.
    fn session(&self, req: &SessionRequest) -> Result<SessionLaunch, HostError>;
}

/// The `terminal` part: run a command in a terminal the person can see.
pub trait TerminalPart {
    /// Runs the command; returns the exit code to report.
    ///
    /// # Errors
    /// [`HostError`] when the launch fails.
    fn terminal(&self, req: &CommandRequest) -> Result<i32, HostError>;
}

/// The `send` part: deliver text into an already-open session. Never fails:
/// "nothing to send to" is a receipt that is not accepted.
pub trait SendPart {
    /// Sends the text.
    fn send(&self, req: &SendRequest) -> SendReceipt;
}

/// The `find` part: what is live at a cwd (or for a session id) now.
pub trait FindPart {
    /// The sessions found; empty when there are none or the host call failed.
    fn find(&self, query: &FindQuery) -> Vec<FoundSession>;
}

/// The `list` part: every session the host shows.
pub trait ListPart {
    /// The listing; `complete: false` when it may miss sessions.
    fn list(&self) -> SessionListing;
}

/// The `focus` part: bring a session forward.
pub trait FocusPart {
    /// False when there is no such session or the host call failed.
    fn focus(&self, query: &FindQuery) -> bool;
}

/// The `focusResult` part: [`FocusPart::focus`], saying why when the session
/// was not brought forward.
pub trait FocusResultPart {
    /// Brings the session forward, or says why it did not.
    ///
    /// # Errors
    /// A [`FocusFailure`] when the session was not brought forward.
    fn focus_result(&self, query: &FindQuery) -> FocusResult;
}

/// The `canFocus` part: whether [`FocusPart::focus`] has what it needs, the
/// host answers and shows the session. It moves nothing on screen. `Ok` is
/// not a promise: the focus call itself can still fail. It asks the host, so
/// it costs about what `find` costs.
pub trait CanFocusPart {
    /// Whether the session can be brought forward.
    ///
    /// # Errors
    /// A [`FocusFailure`] that says why it cannot.
    fn can_focus(&self, query: &FindQuery) -> FocusResult;
}

/// The three focus parts of a host from one function, so the boolean and
/// the reason cannot disagree: the TypeScript `focusParts`. A type that
/// implements it has [`FocusPart`], [`FocusResultPart`] and [`CanFocusPart`];
/// its [`Host`] accessors still have to hand them out.
pub trait FocusAttempt {
    /// Finds the session and, when `act` is true, brings it forward; with
    /// `act` false it stops before the host call that moves something.
    ///
    /// # Errors
    /// A [`FocusFailure`] that says why the session was not, or cannot be,
    /// brought forward.
    fn attempt_focus(&self, query: &FindQuery, act: bool) -> FocusResult;
}

impl<T: FocusAttempt + ?Sized> FocusPart for T {
    fn focus(&self, query: &FindQuery) -> bool {
        self.attempt_focus(query, true).is_ok()
    }
}

impl<T: FocusAttempt + ?Sized> FocusResultPart for T {
    fn focus_result(&self, query: &FindQuery) -> FocusResult {
        self.attempt_focus(query, true)
    }
}

impl<T: FocusAttempt + ?Sized> CanFocusPart for T {
    fn can_focus(&self, query: &FindQuery) -> FocusResult {
        self.attempt_focus(query, false)
    }
}

/// The `capture` part: a session's recent screen text.
pub trait CapturePart {
    /// `None` when there is no such session or the host call failed.
    fn capture(&self, query: &FindQuery) -> Option<String>;
}

/// The `close` part: close a session's pane and kill what runs in it.
pub trait ClosePart {
    /// True when the host reported the close succeeded.
    fn close(&self, query: &FindQuery) -> bool;
}

/// The `interrupt` part: stop what a session is doing without ending it.
pub trait InterruptPart {
    /// True when the host reported the interrupt sent.
    fn interrupt(&self, query: &FindQuery) -> bool;
}

/// The `retitle` part: change the title the host shows for a session, such
/// as the step a workflow is at. Like `close`, a query with an id never falls
/// back to another session in the folder.
pub trait RetitlePart {
    /// True when the host reported it done; false when there is no such
    /// session, the title is blank or the host call failed. Line breaks and
    /// other control characters become spaces. The program in the session can
    /// set its own title afterwards, on a host that shows that one.
    fn retitle(&self, query: &FindQuery, title: &str) -> bool;
}

/// The `progress` part: show how far a session has come, where a person sees
/// it without opening the pane. Like `close`, a query with an id never falls
/// back to another session in the folder.
pub trait ProgressPart {
    /// True when the host reported it done; false when there is no such
    /// session, or more than one, the fraction is not a number, or the host
    /// call failed.
    fn progress(&self, query: &FindQuery, progress: &SessionProgress) -> bool;
}

/// The optional `open_workspace` part, for a host whose terminals live
/// inside a workspace (an IDE project): make sure one containing `cwd` is
/// open, opening its git root when none is. Idempotent.
pub trait OpenWorkspacePart {
    /// Opens (or finds) the workspace. `notice` is told, before a possibly
    /// slow open starts, what is about to happen.
    ///
    /// # Errors
    /// [`HostError`] when no workspace can be opened.
    fn open_workspace(
        &self,
        cwd: &str,
        notice: &mut dyn FnMut(&str),
    ) -> Result<OpenedWorkspace, HostError>;
}

/// One place a session can be opened: a name, the platforms it runs on, an
/// availability probe, and whichever parts it fulfils. A part accessor
/// returns `None` (the default) for a part the host lacks.
pub trait Host: Send + Sync {
    /// The host's name.
    fn name(&self) -> HostName;
    /// The OSes it can run on.
    fn platforms(&self) -> Platforms;
    /// Per unsupported OS, how to get this host anyway (`run inside WSL`).
    fn platform_hint(&self, platform: &Platform) -> Option<&str> {
        let _ = platform;
        None
    }
    /// True when this host's `send` normally reports `ack: true`.
    fn acks_send(&self) -> bool {
        false
    }
    /// The environment variable this host sets, in every process it starts
    /// in a pane, to that pane's [`FoundSession::handle`].
    /// [`list_harness_processes`](crate::list_harness_processes) reads it to
    /// tell which pane a process runs in, for a host that reports no process
    /// or terminal for its panes.
    fn pane_env(&self) -> Option<&str> {
        None
    }
    /// False when the host does not support this OS, or the binary or app it
    /// drives is not on this machine.
    fn available(&self) -> bool;

    /// The `session` part.
    fn session_part(&self) -> Option<&dyn SessionPart> {
        None
    }
    /// The `terminal` part.
    fn terminal_part(&self) -> Option<&dyn TerminalPart> {
        None
    }
    /// The `send` part.
    fn send_part(&self) -> Option<&dyn SendPart> {
        None
    }
    /// The `find` part.
    fn find_part(&self) -> Option<&dyn FindPart> {
        None
    }
    /// The `list` part.
    fn list_part(&self) -> Option<&dyn ListPart> {
        None
    }
    /// The `focus` part.
    fn focus_part(&self) -> Option<&dyn FocusPart> {
        None
    }
    /// The `focusResult` part.
    fn focus_result_part(&self) -> Option<&dyn FocusResultPart> {
        None
    }
    /// The `canFocus` part.
    fn can_focus_part(&self) -> Option<&dyn CanFocusPart> {
        None
    }
    /// The `capture` part.
    fn capture_part(&self) -> Option<&dyn CapturePart> {
        None
    }
    /// The `close` part.
    fn close_part(&self) -> Option<&dyn ClosePart> {
        None
    }
    /// The `interrupt` part.
    fn interrupt_part(&self) -> Option<&dyn InterruptPart> {
        None
    }
    /// The `retitle` part.
    fn retitle_part(&self) -> Option<&dyn RetitlePart> {
        None
    }
    /// The `progress` part.
    fn progress_part(&self) -> Option<&dyn ProgressPart> {
        None
    }
    /// The `open_workspace` part.
    fn open_workspace_part(&self) -> Option<&dyn OpenWorkspacePart> {
        None
    }
}

/// Whether `host` offers `part`.
pub fn has_part(host: &dyn Host, part: HostPart) -> bool {
    match part {
        HostPart::Session => host.session_part().is_some(),
        HostPart::Terminal => host.terminal_part().is_some(),
        HostPart::Send => host.send_part().is_some(),
        HostPart::Find => host.find_part().is_some(),
        HostPart::List => host.list_part().is_some(),
        HostPart::Focus => host.focus_part().is_some(),
        HostPart::FocusResult => host.focus_result_part().is_some(),
        HostPart::CanFocus => host.can_focus_part().is_some(),
        HostPart::Capture => host.capture_part().is_some(),
        HostPart::Close => host.close_part().is_some(),
        HostPart::Interrupt => host.interrupt_part().is_some(),
        HostPart::Retitle => host.retitle_part().is_some(),
        HostPart::Progress => host.progress_part().is_some(),
        HostPart::OpenWorkspace => host.open_workspace_part().is_some(),
    }
}

/// A part a caller can ask a host for with [`require_part`]: one of the
/// marker types in [`part`].
pub trait PartKind<'h> {
    /// Which part.
    const PART: HostPart;
    /// The part's trait object.
    type Fulfil: ?Sized + 'h;
    /// The part of `host`, when it has it.
    fn of(host: &'h dyn Host) -> Option<&'h Self::Fulfil>;
}

/// Marker types naming each part for [`require_part`]:
/// `require_part::<part::Send>(host)?.send(&req)`.
pub mod part {
    use super::*;

    macro_rules! parts {
        ($($marker:ident => $variant:ident, $tr:ident, $acc:ident;)*) => {$(
            #[doc = concat!("The `", stringify!($acc), "` accessor's part.")]
            #[derive(Debug, Clone, Copy)]
            pub struct $marker;
            impl<'h> PartKind<'h> for $marker {
                const PART: HostPart = HostPart::$variant;
                type Fulfil = dyn $tr + 'h;
                fn of(host: &'h dyn Host) -> Option<&'h (dyn $tr + 'h)> {
                    host.$acc()
                }
            }
        )*};
    }

    parts! {
        Session => Session, SessionPart, session_part;
        Terminal => Terminal, TerminalPart, terminal_part;
        Send => Send, SendPart, send_part;
        Find => Find, FindPart, find_part;
        List => List, ListPart, list_part;
        Focus => Focus, FocusPart, focus_part;
        FocusResult => FocusResult, FocusResultPart, focus_result_part;
        CanFocus => CanFocus, CanFocusPart, can_focus_part;
        Capture => Capture, CapturePart, capture_part;
        Close => Close, ClosePart, close_part;
        Interrupt => Interrupt, InterruptPart, interrupt_part;
        Retitle => Retitle, RetitlePart, retitle_part;
        Progress => Progress, ProgressPart, progress_part;
        OpenWorkspace => OpenWorkspace, OpenWorkspacePart, open_workspace_part;
    }
}

/// The named part of `host`, or [`HostPartMissing`].
///
/// ```
/// use agent_seat::hosts::terminal::terminal_host;
/// use agent_seat::{part, require_part};
///
/// let host = terminal_host();
/// assert!(require_part::<part::Session>(&host).is_ok());
/// let missing = require_part::<part::Find>(&host).err().unwrap();
/// assert_eq!(missing.to_string(), "host 'terminal' cannot find live sessions at a cwd");
/// ```
///
/// # Errors
/// [`HostPartMissing`] when the host lacks the part.
pub fn require_part<'h, P: PartKind<'h>>(
    host: &'h dyn Host,
) -> Result<&'h P::Fulfil, HostPartMissing> {
    P::of(host).ok_or(HostPartMissing {
        host: host.name(),
        part: P::PART,
    })
}

/// Whether `host` supports `platform`.
pub fn supports_platform(host: &dyn Host, platform: &Platform) -> bool {
    host.platforms().contains(platform)
}

/// Brings a session forward on any host and says why when it did not. A
/// host without the `focus` part answers `unsupported`. One with only the
/// boolean `focus` gives no reason, so its `find` is asked: nothing there is
/// `not-found`, anything else `failed`.
///
/// # Errors
/// A [`FocusFailure`] when the session was not brought forward.
pub fn try_focus(host: &dyn Host, query: &FindQuery) -> FocusResult {
    if let Some(part) = host.focus_result_part() {
        return part.focus_result(query);
    }
    let Some(focus) = host.focus_part() else {
        return Err(focus_unsupported(host));
    };
    if focus.focus(query) {
        return Ok(());
    }
    Err(not_shown_by_find(host, query).unwrap_or_else(|| {
        FocusFailure::new(
            FocusFailureKind::Failed,
            format!(
                "Host '{}' did not bring the session forward and gave no reason.",
                host.name()
            ),
        )
    }))
}

/// Whether a session can be brought forward on any host, without moving
/// anything on screen ([`CanFocusPart`]). A host with only the boolean
/// `focus` is asked through `find`.
///
/// # Errors
/// A [`FocusFailure`] that says why it cannot.
pub fn check_focus(host: &dyn Host, query: &FindQuery) -> FocusResult {
    if let Some(part) = host.can_focus_part() {
        return part.can_focus(query);
    }
    if host.focus_part().is_none() {
        return Err(focus_unsupported(host));
    }
    not_shown_by_find(host, query).map_or(Ok(()), Err)
}

/// `not-found` when the host has a `find` and it shows nothing for the query.
fn not_shown_by_find(host: &dyn Host, query: &FindQuery) -> Option<FocusFailure> {
    host.find_part()
        .is_some_and(|f| f.find(query).is_empty())
        .then(|| FocusFailure::no_session(query, None))
}

fn focus_unsupported(host: &dyn Host) -> FocusFailure {
    let missing = HostPartMissing {
        host: host.name(),
        part: HostPart::Focus,
    };
    FocusFailure::new(FocusFailureKind::Unsupported, missing.to_string())
}
