//! Observability for tools that run coding agents: the Rust twin of
//! `@osdlc/observe`.
//!
//! - The crate root (the twin's `.` entry): the JSONL log envelope
//!   ([`LogEnvelope`]), the correlation ids passed to child processes as
//!   `OBSERVE_*` environment variables ([`correlation_from_env`]), sortable
//!   ids, the crash-safe JSONL writer and reader ([`append_jsonl`],
//!   [`read_jsonl_from`]) and the stable machine id ([`machine_id`]).
//! - [`session`] (`./session`): session records, their event log, state
//!   machine and reducer, the env tags a launcher sets, the process scan,
//!   reconcile and the lifecycle of a started session.
//! - [`hook`] (`./hook`): one envelope for the payload a harness sends on a
//!   hook's stdin.
//! - [`redact`] (`./redact`): the always-on redactor in front of the writer.
//!
//! On-disk formats are byte-compatible with the TypeScript twin: the same
//! field names and order, and the same line framing. The conformance suite
//! in `packages/conformance/agent-observe` runs both.
//!
//! ```
//! use agent_observe::{append_jsonl, read_jsonl, AppendOptions, LogEnvelope, LogSource};
//!
//! let dir = tempfile::tempdir().unwrap();
//! let log = dir.path().join("events.jsonl");
//! let line = LogEnvelope::new("2026-10-09T09:00:00.000Z", "op.start", "m-0123456789abcdef", LogSource::Op);
//! append_jsonl(&log, &line, AppendOptions::default()).unwrap();
//! assert_eq!(read_jsonl(&log).unwrap()[0]["kind"], "op.start");
//! ```

mod env;
mod envelope;
pub mod hook;
mod js;
mod machine;
mod platform;
pub mod redact;
pub mod session;
mod time;
mod writer;

pub use env::{EnvFn, EnvSource, ProcessEnv};
pub use envelope::{
    Correlation, INVOCATION_ENV_VAR, INVOCATION_PID_ENV_VAR, LOG_ENVELOPE_VERSION, LogEnvelope,
    LogSource, RUN_ENV_VAR, SESSION_ENV_VAR, SUBJECT_ENV_VAR, correlation_from_env, legacy_name,
    new_run_id, new_sortable_id, read_tag, sortable_id_from,
};
pub use machine::{
    LiveMachineProbe, LiveOriginatorProbe, MACHINE_ENV_VAR, MachineProbe, Originator,
    OriginatorProbe, derive_machine_id, hostname, is_this_machine, machine_id,
    machine_id_cache_path, resolve_machine_id, resolve_originator, resolve_originator_with,
};
pub use platform::Platform;
pub use writer::{
    AppendOptions, JsonlError, JsonlTail, append_jsonl, jsonl_size, parse_jsonl, read_jsonl,
    read_jsonl_from,
};

/// Now, as `new Date().toISOString()` writes it: the instant a caller stamps
/// an event with.
pub fn now_iso() -> String {
    time::now_iso()
}
