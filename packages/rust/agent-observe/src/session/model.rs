//! The session model: the event log that is a session's source of truth, the
//! state machine, and the record that log reduces to.
//!
//! Each session directory holds an append-only `events.jsonl`, one
//! `{ts, kind, ...}` object per line, and `record.json` is only the
//! projection [`reduce_session_events`] computes from it. A writer appends an
//! event and reduces the whole log again, never a read-modify-write of the
//! last projection, so two processes on one machine cannot overwrite each
//! other's newer state with older state.
//!
//! The consumer defines the harness, host and launch-flag vocabularies by
//! implementing [`SessionVocabulary`]; the TypeScript twin's
//! `defineSessionModel` is that type parameter here. [`LooseVocabulary`]
//! accepts any non-empty string and any launch-flag object, for a reader that
//! must stay able to read a log after a harness or host is added or removed.
//!
//! State machine: `starting` to `running`, `idle` or `ended`; `running` to
//! `waiting_for_input`, `idle`, `done` or `ended`; `waiting_for_input` to
//! `running`, `idle`, `done` or `ended`; `idle` to `running`,
//! `waiting_for_input`, `done` or `ended`; `done` (the agent declared its task
//! finished, by a `done` event) to `done` (declared again), `running` (a new
//! prompt) or `ended`. `ended` takes no `state_changed`. Only a `resumed` event
//! leaves it, back to `starting`, for a new run of the same harness session.
//! Any other `state_changed` is ignored by the reducer (reported in
//! `ignored`, still present in the log). A repeated `ended`, a `resumed` on a
//! session that has not ended, or a `host_attached`, `pid_recorded` or `done`
//! on an ended session, is ignored the same way. `output`, `outcome`,
//! `pr_linked`, `named`, `interrupted`, `closed`, `usage_sample` and
//! `harness_session_resolved` still apply after the end, since each describes
//! the session, not its state. `interrupted`, `closed` and `usage_sample` set
//! no record field.
//!
//! Keys renamed in 0.3.3 of the TypeScript twin: the `launched` event and the
//! record write `harness`, `launchFlags` and `pin`. Logs and records written
//! before carry `engine`, `claudeFlags` and `sdlcPin`. The readers here read
//! those as the new keys, so an existing store loads unchanged.
//!
//! Name: the record's `name` is the latest `named` event from a `person`, else
//! the name the `launched` event carried (`nameSource` `launch`), else the
//! latest `named` event from the `harness`. A title the harness generated
//! never replaces a name a person or the launcher chose.

use std::fmt::Debug;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use etag_write::{AtomicWriteOptions, WriteError};
use serde::de::DeserializeOwned;
use serde::ser::SerializeMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{Map, Value};

use crate::envelope::LogSource;
use crate::js;
use crate::writer::{AppendOptions, JsonlError, append_jsonl, parse_jsonl, read_jsonl_from};

// ── Vocabulary ───────────────────────────────────────────────────────────

/// A session's current state. The module docs list the legal moves. A closed
/// list: adding a state is a breaking change.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionRunState {
    /// Launched, not yet running.
    Starting,
    /// The agent is working.
    Running,
    /// The agent waits on a person.
    WaitingForInput,
    /// The agent is idle.
    Idle,
    /// The agent declared its task finished.
    Done,
    /// Over. Only a `resumed` event leaves it.
    Ended,
}

impl SessionRunState {
    /// Every state, in the TypeScript twin's `SESSION_RUN_STATES` order.
    pub const ALL: [Self; 6] = [
        Self::Starting,
        Self::Running,
        Self::WaitingForInput,
        Self::Idle,
        Self::Done,
        Self::Ended,
    ];

    /// The wire name, such as `waiting_for_input`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Starting => "starting",
            Self::Running => "running",
            Self::WaitingForInput => "waiting_for_input",
            Self::Idle => "idle",
            Self::Done => "done",
            Self::Ended => "ended",
        }
    }

    fn legal_targets(self) -> &'static [Self] {
        use SessionRunState::{Done, Ended, Idle, Running, WaitingForInput};
        match self {
            Self::Starting => &[Running, Idle, Ended],
            Self::Running => &[WaitingForInput, Idle, Done, Ended],
            Self::WaitingForInput => &[Running, Idle, Done, Ended],
            Self::Idle => &[Running, WaitingForInput, Done, Ended],
            // Only a new prompt leaves `done`. `done` again restates the declaration.
            Self::Done => &[Running, Done, Ended],
            Self::Ended => &[],
        }
    }
}

/// Whether `from` to `to` is a `state_changed` the machine allows. Leaving
/// `ended` takes a `resumed` event, not a `state_changed`, so every move from
/// `ended` is `false` here.
pub fn is_legal_transition(from: SessionRunState, to: SessionRunState) -> bool {
    from.legal_targets().contains(&to)
}

/// How a session ended: `ok`, `failed`, `cancelled`, `timeout` (killed at its
/// time limit) or `lost` (reconcile found it gone). A closed list.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionOutcome {
    /// It succeeded.
    Ok,
    /// It failed.
    Failed,
    /// It was cancelled.
    Cancelled,
    /// It was killed at its time limit.
    Timeout,
    /// Reconcile found it gone.
    Lost,
}

impl SessionOutcome {
    /// Every outcome, in the TypeScript twin's `SESSION_OUTCOMES` order.
    pub const ALL: [Self; 5] = [
        Self::Ok,
        Self::Failed,
        Self::Cancelled,
        Self::Timeout,
        Self::Lost,
    ];
}

/// How much of a session's activity the writer can see: `hooks` when the
/// harness reports to a hook reporter, `launch-only` when only the launch
/// and, for a headless run, its exit are known.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SessionCapture {
    /// The harness reports to a hook reporter.
    Hooks,
    /// Only the launch, and a headless run's exit, are known.
    LaunchOnly,
}

/// What a session's first message was: a named `workflow` or `skill`, or a
/// `prompt` text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum SessionLaunched {
    /// A named workflow.
    Workflow {
        /// Its name.
        name: String,
    },
    /// A named skill.
    Skill {
        /// Its name.
        name: String,
    },
    /// A prompt text.
    Prompt {
        /// The text.
        text: String,
    },
}

/// Who chose a session's name: a `person` (a rename), the `launch` (an
/// explicit name), or the `harness` (a title it generated).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionNameSource {
    /// A rename by a person.
    Person,
    /// An explicit name at launch.
    Launch,
    /// A title the harness generated.
    Harness,
}

/// Who a `named` event's name came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NamedSource {
    /// A rename by a person.
    Person,
    /// A title the harness generated.
    Harness,
}

/// Whether a session ran with no terminal (`headless`) or in a host's
/// terminal (`interactive`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionKind {
    /// No terminal.
    Headless,
    /// In a host's terminal.
    Interactive,
}

/// What started the session: a `task` (with the lease that holds it), a pull
/// request (`pr`), a `wizard` step, a `person`, an `orchestrator` tick, or
/// `spawned`. `lease` and `tick` are `None` until the caller that knows them
/// passes them in. `spawned` is a session no launcher made: a hook reported a
/// harness session that a tagged session's agent started directly, and the
/// hook reporter filed a record for it. A closed union.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum SessionOrigin {
    /// A task, with the lease that holds it.
    Task {
        /// The lease, once known.
        #[serde(deserialize_with = "js::de::required")]
        lease: Option<String>,
    },
    /// A pull request.
    Pr {
        /// Its number.
        #[serde(deserialize_with = "js::de::int")]
        number: i64,
    },
    /// A wizard step.
    Wizard {
        /// The step.
        step: String,
    },
    /// A person.
    Person,
    /// An orchestrator tick.
    Orchestrator {
        /// The tick, once known.
        #[serde(deserialize_with = "js::de::required")]
        tick: Option<String>,
    },
    /// Started by another session's agent directly.
    Spawned,
}

/// Who started a session: the agent session and the op invocation it was
/// launched from, each `None` when there was none.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionParent {
    /// The parent agent session.
    #[serde(deserialize_with = "js::de::required")]
    pub session: Option<String>,
    /// The parent op invocation.
    #[serde(deserialize_with = "js::de::required")]
    pub invocation: Option<String>,
}

/// The token and cost counts a `usage_sample` event carries. Each count is
/// `None` when the harness did not report it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSample {
    /// The model.
    #[serde(deserialize_with = "js::de::required")]
    pub model: Option<String>,
    /// Input tokens.
    #[serde(deserialize_with = "js::de::number_required")]
    pub input_tokens: Option<f64>,
    /// Output tokens.
    #[serde(deserialize_with = "js::de::number_required")]
    pub output_tokens: Option<f64>,
    /// Tokens read from the cache.
    #[serde(deserialize_with = "js::de::number_required")]
    pub cache_read_tokens: Option<f64>,
    /// Tokens written to the cache.
    #[serde(deserialize_with = "js::de::number_required")]
    pub cache_write_tokens: Option<f64>,
    /// All tokens.
    #[serde(deserialize_with = "js::de::number_required")]
    pub total_tokens: Option<f64>,
    /// The cost in US dollars.
    #[serde(deserialize_with = "js::de::number_required")]
    pub cost_usd: Option<f64>,
}

/// What an agent declares with a `done` event: the work it was given
/// succeeded or failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionDoneOutcome {
    /// It succeeded.
    Ok,
    /// It failed.
    Failed,
}

/// The agent's own statement that it finished its task
/// ([`SessionRecord::done`]). This differs from the session's `outcome`,
/// which is how the session ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionDone {
    /// When the agent declared done.
    pub at: String,
    /// The outcome it declared.
    pub outcome: SessionDoneOutcome,
    /// Its note.
    #[serde(deserialize_with = "js::de::required")]
    pub note: Option<String>,
}

/// Who ran the session, written once at launch: the harness, the reference as
/// requested, and the model and effort the launch named.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(bound(serialize = "H: Serialize", deserialize = "H: Deserialize<'de>"))]
pub struct SessionAuthor<H> {
    /// The harness.
    pub tool: H,
    /// The reference as requested.
    #[serde(deserialize_with = "js::de::required")]
    pub requested: Option<String>,
    /// The model the launch named.
    #[serde(deserialize_with = "js::de::required")]
    pub model: Option<String>,
    /// The effort the launch named.
    #[serde(deserialize_with = "js::de::required")]
    pub effort: Option<String>,
}

/// The types a consumer's session vocabulary is made of: the harnesses, the
/// hosts and the launch flags a resume replays. Reading a log checks each
/// value against its type, as the TypeScript twin's schemas do; a line that
/// does not read is skipped.
///
/// ```
/// use agent_observe::session::{NonEmptyString, SessionVocabulary};
/// use serde::{Deserialize, Serialize};
///
/// #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
/// #[serde(rename_all = "lowercase")]
/// enum Harness { Alpha, Beta }
///
/// impl AsRef<str> for Harness {
///     fn as_ref(&self) -> &str {
///         match self { Harness::Alpha => "alpha", Harness::Beta => "beta" }
///     }
/// }
///
/// #[derive(Debug, Clone, PartialEq)]
/// struct Mine;
///
/// impl SessionVocabulary for Mine {
///     type Harness = Harness;
///     type Host = NonEmptyString;
///     type LaunchFlags = serde_json::Map<String, serde_json::Value>;
/// }
/// ```
pub trait SessionVocabulary: Debug + Clone + PartialEq + 'static {
    /// A harness (an agent CLI). Its wire form is a string.
    type Harness: Serialize + DeserializeOwned + Debug + Clone + PartialEq + AsRef<str>;
    /// A host a session can open in. Its wire form is a string.
    type Host: Serialize + DeserializeOwned + Debug + Clone + PartialEq + AsRef<str>;
    /// The launch flags a resume replays.
    type LaunchFlags: Serialize + DeserializeOwned + Debug + Clone + PartialEq;
}

/// The vocabulary with none of its own: any non-empty harness or host string,
/// any launch-flag object. The TypeScript twin's `looseSessionModel`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LooseVocabulary;

impl SessionVocabulary for LooseVocabulary {
    type Harness = NonEmptyString;
    type Host = NonEmptyString;
    type LaunchFlags = Map<String, Value>;
}

/// A string that is not empty: the loose vocabulary's harness and host.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
#[serde(transparent)]
pub struct NonEmptyString(String);

impl NonEmptyString {
    /// `text`, or `None` when it is empty.
    pub fn new(text: impl Into<String>) -> Option<Self> {
        let text = text.into();
        (!text.is_empty()).then_some(Self(text))
    }

    /// The text.
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl AsRef<str> for NonEmptyString {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Display for NonEmptyString {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl<'de> Deserialize<'de> for NonEmptyString {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let text = String::deserialize(d)?;
        Self::new(text).ok_or_else(|| serde::de::Error::custom("an empty string"))
    }
}

// ── Events ───────────────────────────────────────────────────────────────

/// One line of a session's event log: the instant, who wrote it when it was
/// not the launcher, and the event. Serialises as `{ts, via?, kind, ...}`, the
/// TypeScript twin's key order.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(bound = "")]
pub struct SessionEvent<V: SessionVocabulary> {
    /// The RFC 3339 instant the event happened.
    pub ts: String,
    /// Who wrote the event, when it was not the launcher (`hook` for a hook
    /// reporter). Absent reads as `launcher`.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "js::de::some"
    )]
    pub via: Option<LogSource>,
    /// The event.
    #[serde(flatten)]
    pub body: SessionEventBody<V>,
}

impl<V: SessionVocabulary> SessionEvent<V> {
    /// An event at `ts` written by the launcher.
    pub fn new(ts: impl Into<String>, body: SessionEventBody<V>) -> Self {
        Self {
            ts: ts.into(),
            via: None,
            body,
        }
    }

    /// This event, written by `via`.
    #[must_use]
    pub fn via(mut self, via: LogSource) -> Self {
        self.via = Some(via);
        self
    }

    /// Reads an event from a parsed log line, the keys renamed in 0.3.3 read
    /// as their new names. `None` when it is not an event this vocabulary
    /// knows.
    pub fn from_value(value: &Value) -> Option<Self> {
        Self::deserialize(with_current_keys(value)).ok()
    }

    /// The line as `JSON.stringify` writes it.
    pub fn to_json(&self) -> String {
        js::to_json(self).unwrap_or_default()
    }
}

/// The kinds of session event and their fields. A reader skips a line whose
/// kind it does not know.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    bound = ""
)]
#[non_exhaustive]
pub enum SessionEventBody<V: SessionVocabulary> {
    /// The launcher started the session. Always the first event.
    Launched(Box<LaunchedEvent<V>>),
    /// The session opened on a host (`None` for headless), with what was known.
    HostAttached {
        /// The host.
        #[serde(deserialize_with = "js::de::required")]
        host: Option<V::Host>,
        /// The harness's own id for its conversation, when the host knew it.
        /// Absent in a log written before 0.6, which called it
        /// `harnessSessionId`: the event still reads, with its host and pid,
        /// and the id is not carried over.
        #[serde(default)]
        conversation_id: Option<String>,
        /// The harness process's pid, when known.
        #[serde(deserialize_with = "js::de::int_required")]
        pid: Option<i64>,
    },
    /// A wrapper process recorded the harness process's pid.
    PidRecorded {
        /// The pid.
        #[serde(deserialize_with = "js::de::int")]
        pid: i64,
    },
    /// The agent declared its task finished.
    Done {
        /// The outcome it declared.
        outcome: SessionDoneOutcome,
        /// Its note.
        #[serde(deserialize_with = "js::de::required")]
        note: Option<String>,
    },
    /// The harness's own session id became known.
    HarnessSessionResolved {
        /// The id.
        conversation_id: String,
        /// How it was found.
        how: String,
        /// Where the harness keeps its transcript, when it reported one.
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            deserialize_with = "js::de::some"
        )]
        transcript_path: Option<String>,
    },
    /// The session moved to another state.
    StateChanged {
        /// The writer's view of the state when it planned the event; may be stale.
        #[serde(deserialize_with = "js::de::required")]
        from: Option<SessionRunState>,
        /// The new state.
        to: SessionRunState,
        /// Why.
        cause: String,
    },
    /// Token and cost counts.
    UsageSample {
        /// Which kind of session reported them.
        source: SessionKind,
        /// The counts.
        usage: UsageSample,
    },
    /// Where a headless run's captured output was written.
    Output {
        /// The path.
        #[serde(deserialize_with = "js::de::required")]
        log_path: Option<String>,
    },
    /// How the session ended.
    Outcome {
        /// The outcome.
        outcome: SessionOutcome,
        /// The exit code, when there was one.
        #[serde(deserialize_with = "js::de::int_required")]
        exit_code: Option<i64>,
    },
    /// The session was linked to a pull request.
    PrLinked {
        /// The number.
        #[serde(deserialize_with = "js::de::int")]
        pr_number: i64,
    },
    /// The session was named.
    Named {
        /// The name.
        name: String,
        /// `person` for a rename, `harness` for a title the harness generated.
        source: NamedSource,
    },
    /// An interrupt was sent. Log-only.
    Interrupted {
        /// Who or what sent it, such as `close-out`.
        cause: String,
        /// The host it went through; `None` for a headless session.
        #[serde(deserialize_with = "js::de::required")]
        host: Option<V::Host>,
    },
    /// The host pane was closed. Log-only.
    Closed {
        /// Who or what closed it.
        cause: String,
        /// The host whose pane was closed.
        host: V::Host,
    },
    /// The session ended.
    Ended,
    /// An ended session was reopened for a new run of the same harness session.
    Resumed {
        /// The host the resumed process runs in.
        #[serde(deserialize_with = "js::de::required")]
        host: Option<V::Host>,
        /// Its pid, when known.
        #[serde(deserialize_with = "js::de::int_required")]
        pid: Option<i64>,
    },
}

/// The fields of a `launched` event, in the order a line carries them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", bound = "")]
#[allow(
    clippy::option_option,
    reason = "absent and null are different on the wire"
)]
pub struct LaunchedEvent<V: SessionVocabulary> {
    /// The session id.
    pub id: String,
    /// The harness. Written `engine` before 0.3.3.
    pub harness: V::Harness,
    /// `headless` or `interactive`.
    pub session_kind: SessionKind,
    /// What started it.
    pub origin: SessionOrigin,
    /// Who ran it.
    pub author: SessionAuthor<V::Harness>,
    /// The host; `None` for headless.
    #[serde(deserialize_with = "js::de::required")]
    pub host: Option<V::Host>,
    /// The launch directory.
    pub cwd: String,
    /// The git branch in `cwd` at launch, if it could be read.
    #[serde(deserialize_with = "js::de::required")]
    pub branch: Option<String>,
    /// What the first message was.
    pub launched: SessionLaunched,
    /// An explicit name the launcher passed. Absent when it passed none.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "js::de::some"
    )]
    pub name: Option<String>,
    /// The caller's limit key this dispatch counts against.
    #[serde(deserialize_with = "js::de::required")]
    pub operation: Option<String>,
    /// The launch flags, replayed on resume. Written `claudeFlags` before 0.3.3.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "js::de::some"
    )]
    pub launch_flags: Option<V::LaunchFlags>,
    /// The pinned command. Written `sdlcPin` before 0.3.3.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "js::de::some"
    )]
    pub pin: Option<String>,
    /// How the session is observed. Absent on a log written before hooks existed.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "js::de::some"
    )]
    pub capture: Option<SessionCapture>,
    /// The launching machine's id.
    pub machine: String,
    /// Who launched it. `Some(None)` when neither git nor the OS named anyone.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "js::de::some_nullable"
    )]
    pub started_by: Option<Option<String>>,
    /// The launching machine's hostname.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "js::de::some"
    )]
    pub hostname: Option<String>,
    /// The launching machine's IANA time zone.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "js::de::some"
    )]
    pub tz: Option<String>,
    /// The run the session belongs to.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "js::de::some_nullable"
    )]
    pub run: Option<Option<String>>,
    /// What the run is about.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "js::de::some_nullable"
    )]
    pub subject: Option<Option<String>>,
    /// The basename of the task the session works on.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "js::de::some_nullable"
    )]
    pub task: Option<Option<String>>,
    /// The machine that wrote the log.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "js::de::some"
    )]
    pub writer: Option<String>,
    /// The session and op invocation that launched this one.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "js::de::some_nullable"
    )]
    pub parent: Option<Option<SessionParent>>,
}

/// On-disk keys renamed in 0.3.3, old to new.
const RENAMED_KEYS: [(&str, &str); 3] = [
    ("engine", "harness"),
    ("claudeFlags", "launchFlags"),
    ("sdlcPin", "pin"),
];

/// `value` with each key renamed in 0.3.3 under its new name, in the same
/// place. Where both names are present the new one wins. Anything that is not
/// an object is returned as it is.
pub(crate) fn with_current_keys(value: &Value) -> Value {
    let Value::Object(map) = value else {
        return value.clone();
    };
    let renamed = |key: &str| {
        RENAMED_KEYS
            .iter()
            .find(|(old, _)| *old == key)
            .map(|(_, new)| *new)
    };
    if !map.keys().any(|k| renamed(k).is_some()) {
        return value.clone();
    }
    let mut out = Map::new();
    for (key, v) in map {
        match renamed(key) {
            Some(new) if map.contains_key(new) => {}
            Some(new) => {
                out.insert(new.to_string(), v.clone());
            }
            None => {
                out.insert(key.clone(), v.clone());
            }
        }
    }
    Value::Object(out)
}

// ── Record ───────────────────────────────────────────────────────────────

/// A session's record, the projection of its event log.
///
/// It serialises in the order the TypeScript twin's reducer builds it, the
/// order `record.json` holds, so a record written by either twin is the same
/// bytes. Reading accepts any key order and fills the fields `name`,
/// `nameSource`, `conversationId`, `branch`, `prNumber`, `operation` and
/// `pid` with `None` when absent.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", bound = "")]
#[allow(
    clippy::option_option,
    reason = "absent and null are different on the wire"
)]
pub struct SessionRecord<V: SessionVocabulary> {
    /// The session id.
    pub id: String,
    /// The harness the session runs. Written `engine` before 0.3.3.
    pub harness: V::Harness,
    /// `headless` or `interactive`. `host` is `None` exactly when headless.
    pub kind: SessionKind,
    /// What started it.
    pub origin: SessionOrigin,
    /// Who ran it.
    pub author: SessionAuthor<V::Harness>,
    /// The current state. Only a `resumed` event leaves `ended`.
    pub state: SessionRunState,
    /// How it ended. `None` until an `outcome` event arrives.
    #[serde(deserialize_with = "js::de::required")]
    pub outcome: Option<SessionOutcome>,
    /// `None` for a headless run.
    #[serde(deserialize_with = "js::de::required")]
    pub host: Option<V::Host>,
    /// The launch directory.
    pub cwd: String,
    /// What the first message was.
    pub launched: SessionLaunched,
    /// The session's chosen name, by the order in the module docs.
    #[serde(default)]
    pub name: Option<String>,
    /// Who chose `name`. `None` exactly when `name` is.
    #[serde(default)]
    pub name_source: Option<SessionNameSource>,
    /// When it started.
    pub started_at: String,
    /// `None` while the session is still running, or when nothing observed its end.
    #[serde(deserialize_with = "js::de::required")]
    pub ended_at: Option<String>,
    /// `None` while the child is still running.
    #[serde(deserialize_with = "js::de::int_required")]
    pub exit_code: Option<i64>,
    /// The harness's own id for the session, once known.
    #[serde(default)]
    pub conversation_id: Option<String>,
    /// Where the harness keeps its transcript, once a hook reported it.
    #[serde(default, deserialize_with = "js::de::some")]
    pub transcript_path: Option<String>,
    /// Where a headless run's captured output was written.
    #[serde(deserialize_with = "js::de::required")]
    pub log_path: Option<String>,
    /// The git branch checked out in `cwd` at launch, if it could be read.
    #[serde(default)]
    pub branch: Option<String>,
    /// A PR number cached once something resolved the session for a PR.
    #[serde(default, deserialize_with = "js::de::int_nullable")]
    pub pr_number: Option<i64>,
    /// The caller's limit key this dispatch counts against.
    #[serde(default)]
    pub operation: Option<String>,
    /// The spawned harness process's pid.
    #[serde(default, deserialize_with = "js::de::int_nullable")]
    pub pid: Option<i64>,
    /// The agent's own `done` declaration. Cleared when a new prompt moves
    /// the session back to `running`. A session that ends while done keeps it.
    #[serde(default, deserialize_with = "js::de::some")]
    pub done: Option<SessionDone>,
    /// The launch flags, replayed on resume.
    #[serde(default, deserialize_with = "js::de::some")]
    pub launch_flags: Option<V::LaunchFlags>,
    /// The pinned command, replayed on resume.
    #[serde(default, deserialize_with = "js::de::some")]
    pub pin: Option<String>,
    /// How the session is observed.
    #[serde(default, deserialize_with = "js::de::some")]
    pub capture: Option<SessionCapture>,
    /// The derived machine id of the machine that launched the session.
    pub machine: String,
    /// Who launched it. Absent on an older log; `Some(None)` when neither git
    /// nor the OS named anyone, or identity capture was off.
    #[serde(default, deserialize_with = "js::de::some_nullable")]
    pub started_by: Option<Option<String>>,
    /// The launching machine's hostname.
    #[serde(default, deserialize_with = "js::de::some")]
    pub hostname: Option<String>,
    /// The launching machine's IANA time zone.
    #[serde(default, deserialize_with = "js::de::some")]
    pub tz: Option<String>,
    /// The run the session belongs to.
    #[serde(default, deserialize_with = "js::de::some")]
    pub run: Option<String>,
    /// The task or PR the session is about.
    #[serde(default, deserialize_with = "js::de::some")]
    pub subject: Option<String>,
    /// The basename of the task the session works on.
    #[serde(default, deserialize_with = "js::de::some")]
    pub task: Option<String>,
    /// The session and op invocation that launched this one.
    #[serde(default, deserialize_with = "js::de::some")]
    pub parent: Option<SessionParent>,
    /// Length in bytes of the event log this record was projected from.
    #[serde(default, deserialize_with = "js::de::int_some")]
    pub log_bytes: Option<i64>,
    /// Whether `done` was added before `transcriptPath`, which decides their
    /// order in `record.json`.
    #[serde(skip)]
    order: DoneFirst,
}

/// A layout detail that never makes two records unequal.
#[derive(Debug, Clone, Copy, Default)]
struct DoneFirst(bool);

impl PartialEq for DoneFirst {
    fn eq(&self, _: &Self) -> bool {
        true
    }
}

impl<V: SessionVocabulary> SessionRecord<V> {
    fn launched(event: &LaunchedEvent<V>, ts: &str) -> Self {
        Self {
            id: event.id.clone(),
            harness: event.harness.clone(),
            kind: event.session_kind,
            origin: event.origin.clone(),
            author: event.author.clone(),
            state: SessionRunState::Starting,
            outcome: None,
            host: event.host.clone(),
            cwd: event.cwd.clone(),
            launched: event.launched.clone(),
            name: None,
            name_source: None,
            started_at: ts.to_string(),
            ended_at: None,
            exit_code: None,
            conversation_id: None,
            transcript_path: None,
            log_path: None,
            branch: event.branch.clone(),
            pr_number: None,
            operation: event.operation.clone(),
            pid: None,
            done: None,
            launch_flags: event.launch_flags.clone(),
            pin: event.pin.clone(),
            capture: event.capture,
            machine: event.machine.clone(),
            started_by: event.started_by.clone(),
            hostname: event.hostname.clone(),
            tz: event.tz.clone(),
            run: event.run.clone().flatten(),
            subject: event.subject.clone().flatten(),
            task: event.task.clone().flatten(),
            parent: event.parent.clone().flatten(),
            log_bytes: None,
            order: DoneFirst(false),
        }
    }

    /// Reads a record from parsed `record.json` content, the keys renamed in
    /// 0.3.3 read as their new names.
    ///
    /// # Errors
    ///
    /// The parse error when the value is not a record of this vocabulary.
    pub fn from_value(value: &Value) -> Result<Self, serde_json::Error> {
        Self::deserialize(with_current_keys(value))
    }

    /// `record.json`'s text for this record: `JSON.stringify(record, null, 2)`.
    pub fn to_json_pretty(&self) -> String {
        js::to_json_pretty(self).unwrap_or_default()
    }
}

impl<V: SessionVocabulary> Serialize for SessionRecord<V> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut m = s.serialize_map(None)?;
        m.serialize_entry("id", &self.id)?;
        m.serialize_entry("harness", &self.harness)?;
        m.serialize_entry("host", &self.host)?;
        m.serialize_entry("cwd", &self.cwd)?;
        m.serialize_entry("kind", &self.kind)?;
        m.serialize_entry("origin", &self.origin)?;
        m.serialize_entry("author", &self.author)?;
        m.serialize_entry("state", &self.state)?;
        m.serialize_entry("outcome", &self.outcome)?;
        m.serialize_entry("launched", &self.launched)?;
        m.serialize_entry("name", &self.name)?;
        m.serialize_entry("nameSource", &self.name_source)?;
        m.serialize_entry("startedAt", &self.started_at)?;
        m.serialize_entry("endedAt", &self.ended_at)?;
        m.serialize_entry("exitCode", &self.exit_code)?;
        m.serialize_entry("conversationId", &self.conversation_id)?;
        m.serialize_entry("logPath", &self.log_path)?;
        m.serialize_entry("branch", &self.branch)?;
        m.serialize_entry("prNumber", &self.pr_number)?;
        m.serialize_entry("operation", &self.operation)?;
        m.serialize_entry("pid", &self.pid)?;
        m.serialize_entry("machine", &self.machine)?;
        if let Some(v) = &self.started_by {
            m.serialize_entry("startedBy", v)?;
        }
        optional(&mut m, "hostname", self.hostname.as_ref())?;
        optional(&mut m, "tz", self.tz.as_ref())?;
        optional(&mut m, "run", self.run.as_ref())?;
        optional(&mut m, "subject", self.subject.as_ref())?;
        optional(&mut m, "task", self.task.as_ref())?;
        optional(&mut m, "parent", self.parent.as_ref())?;
        optional(&mut m, "launchFlags", self.launch_flags.as_ref())?;
        optional(&mut m, "pin", self.pin.as_ref())?;
        optional(&mut m, "capture", self.capture.as_ref())?;
        if self.order.0 {
            optional(&mut m, "done", self.done.as_ref())?;
            optional(&mut m, "transcriptPath", self.transcript_path.as_ref())?;
        } else {
            optional(&mut m, "transcriptPath", self.transcript_path.as_ref())?;
            optional(&mut m, "done", self.done.as_ref())?;
        }
        optional(&mut m, "logBytes", self.log_bytes.as_ref())?;
        m.end()
    }
}

fn optional<M: SerializeMap, T: Serialize + ?Sized>(
    m: &mut M,
    key: &str,
    value: Option<&T>,
) -> Result<(), M::Error> {
    match value {
        Some(v) => m.serialize_entry(key, v),
        None => Ok(()),
    }
}

/// Why the reducer skipped an event.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IgnoredReason {
    /// It came before the `launched` event.
    BeforeLaunched,
    /// A second `launched` event.
    RepeatedLaunched,
    /// A second `outcome` in one run.
    RepeatedOutcome,
    /// A move the state machine does not allow.
    IllegalTransition,
    /// It changes the state of an ended session.
    AfterEnded,
}

/// An event the reducer skipped: its index in the log, the event, and why.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(bound = "")]
pub struct IgnoredEvent<V: SessionVocabulary> {
    /// Index into the event list.
    pub index: usize,
    /// The event.
    pub event: SessionEvent<V>,
    /// Why it was skipped.
    pub reason: IgnoredReason,
}

/// What the reducer computed from a log: the record, its state and outcome,
/// and the events it skipped.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(bound = "")]
pub struct SessionReduction<V: SessionVocabulary> {
    /// `None` until a `launched` event is seen.
    pub record: Option<SessionRecord<V>>,
    /// `None` until a `launched` event is seen.
    pub state: Option<SessionRunState>,
    /// `None` until an `outcome` event arrives.
    pub outcome: Option<SessionOutcome>,
    /// The events skipped.
    pub ignored: Vec<IgnoredEvent<V>>,
}

/// Reduces `events`, in file order, to the session's record. File order, not
/// `ts` order, decides. A line is appended when the event happens on the
/// writing machine, so clock skew between a launcher and a hook process
/// cannot reorder events.
pub fn reduce_session_events<V: SessionVocabulary>(
    events: &[SessionEvent<V>],
) -> SessionReduction<V> {
    use SessionEventBody as E;
    use SessionRunState as S;

    let mut record: Option<SessionRecord<V>> = None;
    let mut state: Option<SessionRunState> = None;
    let mut outcome: Option<SessionOutcome> = None;
    let mut ended_seen = false;
    let mut launch_name: Option<String> = None;
    let mut person_name: Option<String> = None;
    let mut harness_name: Option<String> = None;
    let mut ignored = Vec::new();

    for (index, event) in events.iter().enumerate() {
        let mut skip = |reason| {
            ignored.push(IgnoredEvent {
                index,
                event: event.clone(),
                reason,
            });
        };
        if let E::Launched(launched) = &event.body {
            if record.is_some() {
                skip(IgnoredReason::RepeatedLaunched);
                continue;
            }
            record = Some(SessionRecord::launched(launched, &event.ts));
            state = Some(S::Starting);
            launch_name.clone_from(&launched.name);
            continue;
        }
        let (Some(rec), Some(current)) = (record.as_mut(), state) else {
            skip(IgnoredReason::BeforeLaunched);
            continue;
        };
        let refused = if current == S::Ended {
            IgnoredReason::AfterEnded
        } else {
            IgnoredReason::IllegalTransition
        };
        match &event.body {
            E::Launched(_) => {}
            E::HostAttached {
                host,
                conversation_id,
                pid,
            } => {
                if current == S::Ended {
                    skip(IgnoredReason::AfterEnded);
                    continue;
                }
                rec.host.clone_from(host);
                // A resolved harness id is not erased by a later attach that has none.
                if conversation_id.is_some() {
                    rec.conversation_id.clone_from(conversation_id);
                }
                // A wrapper process may have recorded the pid before the launcher attaches.
                if pid.is_some() {
                    rec.pid = *pid;
                }
            }
            E::PidRecorded { pid } => {
                if current == S::Ended {
                    skip(IgnoredReason::AfterEnded);
                    continue;
                }
                rec.pid = Some(*pid);
            }
            E::Done {
                outcome: done,
                note,
            } => {
                if !is_legal_transition(current, S::Done) {
                    skip(refused);
                    continue;
                }
                state = Some(S::Done);
                if rec.done.is_none() {
                    rec.order = DoneFirst(false);
                }
                rec.done = Some(SessionDone {
                    at: event.ts.clone(),
                    outcome: *done,
                    note: note.clone(),
                });
            }
            E::HarnessSessionResolved {
                conversation_id,
                transcript_path,
                ..
            } => {
                rec.conversation_id = Some(conversation_id.clone());
                if let Some(path) = transcript_path {
                    if rec.transcript_path.is_none() {
                        rec.order = DoneFirst(rec.done.is_some());
                    }
                    rec.transcript_path = Some(path.clone());
                }
            }
            E::StateChanged { to, .. } => {
                if !is_legal_transition(current, *to) {
                    skip(refused);
                    continue;
                }
                // `from` is the writer's view and may be stale: only whether `to`
                // is legal from the current state matters.
                state = Some(*to);
                // A new prompt reopens a done session.
                if *to == S::Running {
                    rec.done = None;
                }
                // The launcher pairs this with an `ended` event, which stamps the
                // same instant. A log with only this half must still read as over.
                if *to == S::Ended && rec.ended_at.is_none() {
                    rec.ended_at = Some(event.ts.clone());
                }
            }
            E::Output { log_path } => rec.log_path.clone_from(log_path),
            E::Outcome {
                outcome: ended_as,
                exit_code,
            } => {
                // The outcome may arrive after `ended`, but only once.
                if outcome.is_some() {
                    skip(IgnoredReason::RepeatedOutcome);
                    continue;
                }
                outcome = Some(*ended_as);
                rec.exit_code = *exit_code;
            }
            E::PrLinked { pr_number } => rec.pr_number = Some(*pr_number),
            E::Named { name, source } => match source {
                NamedSource::Person => person_name = Some(name.clone()),
                NamedSource::Harness => harness_name = Some(name.clone()),
            },
            // Log-only: no record field, no run state. Tokens and cost are not
            // record fields either.
            E::Interrupted { .. } | E::Closed { .. } | E::UsageSample { .. } => {}
            E::Ended => {
                if ended_seen {
                    skip(IgnoredReason::AfterEnded);
                    continue;
                }
                ended_seen = true;
                state = Some(S::Ended);
                // A `state_changed` to `ended` may already have stamped it.
                if rec.ended_at.is_none() {
                    rec.ended_at = Some(event.ts.clone());
                }
            }
            E::Resumed { host, pid } => {
                if current != S::Ended {
                    skip(IgnoredReason::IllegalTransition);
                    continue;
                }
                state = Some(S::Starting);
                ended_seen = false;
                outcome = None;
                rec.host.clone_from(host);
                rec.pid = *pid;
                rec.ended_at = None;
                rec.exit_code = None;
            }
        }
    }

    let (name, name_source) = if let Some(n) = person_name {
        (Some(n), Some(SessionNameSource::Person))
    } else if let Some(n) = launch_name {
        (Some(n), Some(SessionNameSource::Launch))
    } else if let Some(n) = harness_name {
        (Some(n), Some(SessionNameSource::Harness))
    } else {
        (None, None)
    };
    let record = record.map(|mut r| {
        r.name = name;
        r.name_source = name_source;
        r.state = state.unwrap_or(S::Starting);
        r.outcome = outcome;
        r
    });
    SessionReduction {
        record,
        state,
        outcome,
        ignored,
    }
}

// ── Files ────────────────────────────────────────────────────────────────

/// The name of a session's append-only event log inside its directory.
pub const EVENTS_FILE: &str = "events.jsonl";
/// The name of a session's projected record inside its directory.
pub const RECORD_FILE: &str = "record.json";

/// How many times a projection is retried while other writers append.
const PROJECTION_ATTEMPTS: usize = 5;

/// The path of the event log in session directory `dir`.
pub fn session_events_path(dir: &Path) -> PathBuf {
    dir.join(EVENTS_FILE)
}

/// A session directory could not be written or read.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum SessionLogError {
    /// Other writers kept appending to the log while it was reduced, so no
    /// stable projection could be written.
    #[error(
        "session log {} kept growing while it was being projected; record.json was not settled",
        path.display()
    )]
    KeptGrowing {
        /// The log.
        path: PathBuf,
    },
    /// Reading the log or its size failed.
    #[error("session log I/O failed: {0}")]
    Io(#[from] io::Error),
    /// Appending to the log failed.
    #[error(transparent)]
    Append(#[from] JsonlError),
    /// Writing `record.json` failed.
    #[error(transparent)]
    Write(#[from] WriteError),
    /// An event or record could not be serialised.
    #[error("session JSON failed: {0}")]
    Json(#[from] serde_json::Error),
}

impl SessionLogError {
    /// The error's kind as the conformance suite names it.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::KeptGrowing { .. } => "kept_growing",
            Self::Io(_) => "io",
            Self::Append(_) => "append",
            Self::Write(_) => "write",
            Self::Json(_) => "json",
        }
    }
}

/// Appends one event as one line (a single append write, synced, so a crash
/// leaves the whole line or a torn tail that [`parse_session_events`] drops).
/// Keep lines under 4 KiB by convention. `launched` carries a prompt's text
/// and is the one kind that can exceed it. Does not update `record.json`;
/// [`record_session_event_in`] does both.
///
/// # Errors
///
/// [`SessionLogError::Append`] when the line cannot be written.
pub fn append_session_event<V: SessionVocabulary>(
    dir: &Path,
    event: &SessionEvent<V>,
) -> Result<(), SessionLogError> {
    append_jsonl(&session_events_path(dir), event, AppendOptions::default())?;
    Ok(())
}

/// The events in `text`, in order. A final line with no newline is a torn
/// write and is not an event. A complete line that is not JSON, or not a
/// known event, is skipped, so a kind a later writer adds does not break an
/// older reader.
pub fn parse_session_events<V: SessionVocabulary>(text: &str) -> Vec<SessionEvent<V>> {
    parse_jsonl(text)
        .iter()
        .filter_map(SessionEvent::from_value)
        .collect()
}

/// The events in a session directory. Empty when there is no log.
///
/// # Errors
///
/// [`SessionLogError::Io`] when the log exists and cannot be read.
pub fn read_session_events<V: SessionVocabulary>(
    dir: &Path,
) -> Result<Vec<SessionEvent<V>>, SessionLogError> {
    match fs::read(session_events_path(dir)) {
        Ok(bytes) => Ok(parse_session_events(&String::from_utf8_lossy(&bytes))),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e.into()),
    }
}

/// The events appended after a byte offset of a session's log, and the offset
/// to resume from.
#[derive(Debug, Clone, PartialEq)]
pub struct SessionEventsTail<V: SessionVocabulary> {
    /// The events, in order.
    pub events: Vec<SessionEvent<V>>,
    /// The offset to pass next.
    pub offset: u64,
}

/// The events appended after byte `offset` of a session's log, with the
/// offset to resume from. See [`read_jsonl_from`].
///
/// # Errors
///
/// [`SessionLogError::Io`] when the open log cannot be read.
pub fn tail_session_events<V: SessionVocabulary>(
    dir: &Path,
    offset: u64,
) -> Result<SessionEventsTail<V>, SessionLogError> {
    let tail = read_jsonl_from(&session_events_path(dir), offset)?;
    Ok(SessionEventsTail {
        events: tail
            .values
            .iter()
            .filter_map(SessionEvent::from_value)
            .collect(),
        offset: tail.offset,
    })
}

/// A record [`record_session_event_applied_in`] wrote, and whether the
/// reducer applied the appended event.
#[derive(Debug, Clone, PartialEq)]
pub struct AppliedRecord<V: SessionVocabulary> {
    /// The record as written to `record.json`, with its `logBytes`.
    pub record: SessionRecord<V>,
    /// `false` when the reducer ignored the appended event, for example an
    /// `ended` that lost a race to another writer's.
    pub applied: bool,
}

/// Appends `event` to the session in `dir`, reduces the whole log again and
/// rewrites `record.json` from it, with the log length the projection covers
/// (`logBytes`). The log can grow while this process reduces it (a hook
/// process appending), so the length is checked again after the write and
/// the reduction is repeated. `None` when the log has no usable `launched`
/// event yet.
///
/// The TypeScript twin takes the event and its `ts` apart; here `ts` is on
/// the event.
///
/// # Errors
///
/// [`SessionLogError::KeptGrowing`] when the log never stops growing (the
/// `record.json` last written may not cover the whole log; its `logBytes`
/// marks it stale, so [`read_session_record_in`] reduces the log instead), or
/// the I/O error that stopped the append, the read or the write.
pub fn record_session_event_in<V: SessionVocabulary>(
    dir: &Path,
    event: &SessionEvent<V>,
) -> Result<Option<SessionRecord<V>>, SessionLogError> {
    Ok(record_session_event_applied_in(dir, event)?.map(|a| a.record))
}

/// [`record_session_event_in`], also reporting whether the reducer applied
/// the appended event. A caller that mirrors events elsewhere mirrors only
/// the applied ones, so the mirror cannot disagree with the record.
///
/// # Errors
///
/// As [`record_session_event_in`].
pub fn record_session_event_applied_in<V: SessionVocabulary>(
    dir: &Path,
    event: &SessionEvent<V>,
) -> Result<Option<AppliedRecord<V>>, SessionLogError> {
    append_session_event(dir, event)?;
    let appended = js::to_json(event)?;
    let log_path = session_events_path(dir);
    for _ in 0..PROJECTION_ATTEMPTS {
        let bytes = fs::read(&log_path)?;
        let reduction =
            reduce_session_events(&parse_session_events::<V>(&String::from_utf8_lossy(&bytes)));
        let Some(mut record) = reduction.record else {
            return Ok(None);
        };
        let length = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
        record.log_bytes = Some(i64::try_from(length).unwrap_or(i64::MAX));
        etag_write::write_atomic_opts(
            &dir.join(RECORD_FILE),
            js::to_json_pretty(&record)?.as_bytes(),
            // 0600 like `events.jsonl`, which the record projects.
            &AtomicWriteOptions::default().mode(0o600),
        )?;
        if fs::metadata(&log_path)?.len() == length {
            let applied = !reduction
                .ignored
                .iter()
                .any(|i| js::to_json(&i.event).is_ok_and(|text| text == appended));
            return Ok(Some(AppliedRecord { record, applied }));
        }
    }
    Err(SessionLogError::KeptGrowing { path: log_path })
}

/// The record in session directory `dir`: `record.json`, unless
/// `events.jsonl` has a different length than the one the projection covers
/// or `record.json` is missing, in which case the log is reduced in memory. A
/// reader never writes. A `record.json` with no `events.jsonl` beside it is
/// returned as it stands. `None` for an absent or malformed record.
///
/// # Errors
///
/// [`SessionLogError::Io`] when the log exists but its size or content
/// cannot be read. The TypeScript twin throws there too.
pub fn read_session_record_in<V: SessionVocabulary>(
    dir: &Path,
) -> Result<Option<SessionRecord<V>>, SessionLogError> {
    let log_path = session_events_path(dir);
    let projection: Option<Value> = fs::read(dir.join(RECORD_FILE))
        .ok()
        .and_then(|bytes| serde_json::from_str(&String::from_utf8_lossy(&bytes)).ok());
    let covered = projection
        .as_ref()
        .and_then(Value::as_object)
        .and_then(|o| o.get("logBytes"));
    let log_stale = if log_path.exists() {
        let size = fs::metadata(&log_path)?.len();
        #[allow(clippy::cast_precision_loss, reason = "a JavaScript number compare")]
        let same = covered.and_then(Value::as_f64) == Some(size as f64);
        !same
    } else {
        false
    };
    if log_stale {
        let bytes = fs::read(&log_path)?;
        let events = parse_session_events::<V>(&String::from_utf8_lossy(&bytes));
        return Ok(reduce_session_events(&events).record);
    }
    Ok(projection.and_then(|p| SessionRecord::from_value(&p).ok()))
}
