//! The session entry: the record of an agent session a launcher starts. The
//! `./session` entry of the TypeScript twin.
//!
//! Each session has an append-only event log, reduced to a record through a
//! fixed state machine ([`reduce_session_events`]). A process scan ([`scan_tagged_processes`])
//! reads back the env tags a launched agent carries ([`session_env`]).
//! Reconcile ([`reconcile_sessions`]) ends a record whose session is gone. The
//! lifecycle ([`run_headless_session`], [`run_interactive_session`]) appends
//! the events of a started session. The consumer defines the harness, host
//! and launch-flag vocabularies by implementing [`SessionVocabulary`].

mod env;
mod lifecycle;
mod model;
mod process_scan;
mod reconcile;
mod status;

pub use env::{
    AUTHOR_ENV_VAR, PINNED_CMD_ENV_VAR, PROJECT_ROOT_ENV_VAR, SessionEnv, SessionEnvOptions,
    TASK_ENV_VAR, author_from_env, is_session_id, session_env,
};
pub use lifecycle::{
    HeadlessExit, HeadlessResult, HostOpened, InteractiveResult, InteractiveRun, LifecycleEvent,
    LifecyclePorts, RunContext, end_session, resolve_lineage, resolve_run, run_headless_session,
    run_interactive_session,
};
pub use model::{
    AppliedRecord, EVENTS_FILE, IgnoredEvent, IgnoredReason, LaunchedEvent, LooseVocabulary,
    NamedSource, NonEmptyString, RECORD_FILE, SessionAuthor, SessionCapture, SessionDone,
    SessionDoneOutcome, SessionEvent, SessionEventBody, SessionEventsTail, SessionKind,
    SessionLaunched, SessionLogError, SessionNameSource, SessionOrigin, SessionOutcome,
    SessionParent, SessionRecord, SessionReduction, SessionRunState, SessionVocabulary,
    UsageSample, append_session_event, is_legal_transition, parse_session_events,
    read_session_events, read_session_record_in, record_session_event_applied_in,
    record_session_event_in, reduce_session_events, session_events_path, tail_session_events,
};
pub use process_scan::{
    ScanOptions, TaggedProcess, live_session_ids, parse_ps_environment, process_scan_supported,
    scan_tagged_processes,
};
pub use reconcile::{
    BackfillStatus, DEFAULT_GRACE_MS, HostOpen, ProbeError, Reconcilable, ReconcilableRecord,
    ReconcileAction, ReconcileDecision, ReconcileError, ReconcileEvidence, ReconcileOptions,
    ReconcileProbes, ReconcileReport, ReconcileRow, ReconcileVerdict, RowVerdict, decide_reconcile,
    ended_as_lost, reconcile_sessions,
};
pub use status::{AgentStatus, run_state_for_status};

/// A session event of the loose vocabulary.
pub type LooseSessionEvent = SessionEvent<LooseVocabulary>;
/// A session record of the loose vocabulary.
pub type LooseSessionRecord = SessionRecord<LooseVocabulary>;
