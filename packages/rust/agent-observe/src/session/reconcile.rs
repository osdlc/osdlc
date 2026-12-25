//! Reconcile: end the records that never got an end event. A launcher killed
//! mid-run, a pane closed under a host that does not wait, or a harness with
//! no hooks (`capture: launch-only`) all leave a record `running` forever.
//! This module looks for evidence that the session is gone. Only with enough
//! evidence does it move the record to `ended` with outcome `lost`. Reconcile
//! never ends a record any other way and never revives one.
//!
//! The code here only decides and runs the steps. The probes are passed in
//! ([`ReconcileProbes`]): it reads no config, host registry or adapter.
//!
//! `lost` is final. A hook that arrives for such a record should be recorded
//! as a mismatch ([`ended_as_lost`] detects this) and must not revive it. The
//! reducer already ignores a second `ended` and a second `outcome`, so a
//! reconciler that races a hook (or another reconciler) needs no lock. For
//! the same reason the record is read again just before the end is written.
//!
//! The decision ([`decide_reconcile`] and its types) is stable. The run over
//! a store ([`reconcile_sessions`] and its types) is experimental.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use super::model::{SessionOutcome, SessionRecord, SessionRunState, SessionVocabulary};
use crate::js;
use crate::machine::machine_id;

/// The record fields reconcile reads. Every consumer's session record has
/// them; [`SessionRecord`] and [`ReconcilableRecord`] implement it.
pub trait Reconcilable {
    /// The session id.
    fn id(&self) -> &str;
    /// The harness, as its wire name.
    fn harness(&self) -> &str;
    /// The host, as its wire name; `None` for headless.
    fn host(&self) -> Option<&str>;
    /// The current state.
    fn state(&self) -> SessionRunState;
    /// The outcome, once known.
    fn outcome(&self) -> Option<SessionOutcome>;
    /// When it started, RFC 3339.
    fn started_at(&self) -> &str;
    /// The machine that launched it.
    fn machine(&self) -> &str;
}

impl<V: SessionVocabulary> Reconcilable for SessionRecord<V> {
    fn id(&self) -> &str {
        &self.id
    }
    fn harness(&self) -> &str {
        self.harness.as_ref()
    }
    fn host(&self) -> Option<&str> {
        self.host.as_ref().map(AsRef::as_ref)
    }
    fn state(&self) -> SessionRunState {
        self.state
    }
    fn outcome(&self) -> Option<SessionOutcome> {
        self.outcome
    }
    fn started_at(&self) -> &str {
        &self.started_at
    }
    fn machine(&self) -> &str {
        &self.machine
    }
}

/// The record fields reconcile reads, as plain data: the TypeScript twin's
/// `ReconcilableRecord`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconcilableRecord {
    /// The session id.
    pub id: String,
    /// The harness.
    pub harness: String,
    /// The host; `None` for headless.
    pub host: Option<String>,
    /// The current state.
    pub state: SessionRunState,
    /// The outcome, once known.
    pub outcome: Option<SessionOutcome>,
    /// When it started.
    pub started_at: String,
    /// The machine that launched it.
    pub machine: String,
}

impl Reconcilable for ReconcilableRecord {
    fn id(&self) -> &str {
        &self.id
    }
    fn harness(&self) -> &str {
        &self.harness
    }
    fn host(&self) -> Option<&str> {
        self.host.as_deref()
    }
    fn state(&self) -> SessionRunState {
        self.state
    }
    fn outcome(&self) -> Option<SessionOutcome> {
        self.outcome
    }
    fn started_at(&self) -> &str {
        &self.started_at
    }
    fn machine(&self) -> &str {
        &self.machine
    }
}

/// The default grace period, 15 minutes. It allows for a slow `ps` and a
/// transcript written late, not for a slow agent.
pub const DEFAULT_GRACE_MS: i64 = 15 * 60_000;

/// What the host says about a session's pane.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HostOpen {
    /// A pane for this harness at this cwd is open.
    Open,
    /// The host has no such pane.
    Closed,
    /// The host has no `find`, or the record has no host to ask.
    NoHost,
    /// Asking failed, which is not evidence of absence.
    Failed,
}

impl From<Option<bool>> for HostOpen {
    fn from(answer: Option<bool>) -> Self {
        match answer {
            Some(true) => Self::Open,
            Some(false) => Self::Closed,
            None => Self::NoHost,
        }
    }
}

/// What the probes say about one non-ended session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReconcileEvidence {
    /// A process tagged with the session id is running (child processes
    /// count). `None`: the scan could not run.
    pub process: Option<bool>,
    /// What the host says.
    pub host_open: HostOpen,
    /// Milliseconds since the newest sign of life (events, activity, transcript).
    pub quiet_ms: i64,
    /// How long a session may be quiet, with no process and no pane, before
    /// it counts as lost.
    pub grace_ms: i64,
}

/// What [`decide_reconcile`] concluded: `live` (a process or a pane),
/// `quiet` (no process, but within the grace period), `unknown` (a probe
/// could not tell) or `lost` (end the record).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReconcileVerdict {
    /// A process or a pane.
    Live,
    /// No process, but within the grace period.
    Quiet,
    /// A probe could not tell.
    Unknown,
    /// End the record.
    Lost,
}

/// A [`ReconcileVerdict`] and the reason for it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReconcileDecision {
    /// The verdict.
    pub verdict: ReconcileVerdict,
    /// For `lost`, the `state_changed` cause. For the other verdicts, the
    /// reason in the report.
    pub reason: String,
}

/// The decision table. A record is ended only when the grace period has
/// passed and both checks agree it is gone: no process, and no pane. When
/// there is no host to ask, the process check decides alone. A record is
/// never ended when the process scan could not tell or the host probe failed.
pub fn decide_reconcile(e: &ReconcileEvidence) -> ReconcileDecision {
    let decision = |verdict, reason: &str| ReconcileDecision {
        verdict,
        reason: reason.to_string(),
    };
    if e.process == Some(true) {
        return decision(ReconcileVerdict::Live, "a process carries the session id");
    }
    if e.host_open == HostOpen::Open {
        return decision(ReconcileVerdict::Live, "the host has a pane open");
    }
    if e.process.is_none() {
        return decision(ReconcileVerdict::Unknown, "processes could not be scanned");
    }
    if e.host_open == HostOpen::Failed {
        return decision(
            ReconcileVerdict::Unknown,
            "the host could not be asked (the probe failed)",
        );
    }
    if e.quiet_ms < e.grace_ms {
        return decision(
            ReconcileVerdict::Quiet,
            "no process, but active within the grace period",
        );
    }
    decision(
        ReconcileVerdict::Lost,
        if e.host_open == HostOpen::Closed {
            "no process, pane gone"
        } else {
            "no process, no host to ask"
        },
    )
}

/// The cause a reconcile end carries on its `state_changed` event.
pub(crate) fn reconcile_cause(reason: &str) -> String {
    format!("reconcile: {reason}")
}

/// Whether a record in `state` with `outcome` was ended by reconcile (outcome
/// `lost`). A later hook for it is a mismatch.
pub fn ended_as_lost(state: SessionRunState, outcome: Option<SessionOutcome>) -> bool {
    state == SessionRunState::Ended && outcome == Some(SessionOutcome::Lost)
}

/// What a digest backfill did for one record during [`reconcile_sessions`].
/// Experimental.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[non_exhaustive]
pub enum BackfillStatus {
    /// Digested.
    #[serde(rename = "done")]
    Done,
    /// Partly digested.
    #[serde(rename = "partial")]
    Partial,
    /// Not ready yet.
    #[serde(rename = "pending")]
    Pending,
    /// Another process holds it.
    #[serde(rename = "busy")]
    Busy,
    /// Skipped.
    #[serde(rename = "skipped")]
    Skipped,
    /// The digest failed.
    #[serde(rename = "failed")]
    Failed,
    /// The harness has no adapter, so no digest can run.
    #[serde(rename = "no adapter")]
    NoAdapter,
    /// A dry run would digest it.
    #[serde(rename = "would backfill")]
    WouldBackfill,
}

/// The verdict on one row of a [`ReconcileReport`]. Experimental.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RowVerdict {
    /// A process or a pane.
    Live,
    /// No process, but within the grace period.
    Quiet,
    /// A probe could not tell.
    Unknown,
    /// Ended by this run, or one a dry run would end.
    Lost,
    /// An ended record whose process still runs. It is never revived (a
    /// relaunch is a new session).
    EndedButLive,
    /// Already ended.
    Ended,
}

impl From<ReconcileVerdict> for RowVerdict {
    fn from(v: ReconcileVerdict) -> Self {
        match v {
            ReconcileVerdict::Live => Self::Live,
            ReconcileVerdict::Quiet => Self::Quiet,
            ReconcileVerdict::Unknown => Self::Unknown,
            ReconcileVerdict::Lost => Self::Lost,
        }
    }
}

/// What reconcile did to a row's record. Experimental.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ReconcileAction {
    /// Nothing.
    None,
    /// Moved to ended/lost.
    Ended,
    /// A dry run would end it.
    WouldEnd,
}

/// One record's line in a [`ReconcileReport`]. Experimental.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReconcileRow {
    /// The session id.
    pub id: String,
    /// The harness.
    pub harness: String,
    /// The host.
    pub host: Option<String>,
    /// The record's state when it was checked.
    pub state: SessionRunState,
    /// The verdict.
    pub verdict: RowVerdict,
    /// Why.
    pub reason: String,
    /// What was done.
    pub action: ReconcileAction,
    /// Present when a digest was considered.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backfill: Option<BackfillStatus>,
}

/// What [`reconcile_sessions`] did: a row per record it reports on, and the
/// count of each verdict. Experimental.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReconcileReport {
    /// The rows.
    pub rows: Vec<ReconcileRow>,
    /// Records ended (or that a dry run would end).
    pub lost: usize,
    /// Records with a live process or pane.
    pub live: usize,
    /// Records with no process, still within the grace period.
    pub quiet: usize,
    /// Records a probe could not decide.
    pub unknown: usize,
}

/// A probe's error: what a failed host query or a failed end reports.
pub type ProbeError = Box<dyn std::error::Error + Send + Sync>;

/// The probes [`reconcile_sessions`] works with, all supplied by the
/// consumer. Experimental.
pub trait ReconcileProbes<R> {
    /// Ids of running sessions, or `None` when the scan could not run.
    /// [`live_session_ids`](super::live_session_ids) is the usual answer.
    fn live_ids(&self) -> Option<HashSet<String>>;
    /// The host's answer for a non-ended record: `Ok(None)` when there is no
    /// host to ask. An error counts as unknown, never as gone.
    ///
    /// # Errors
    ///
    /// When asking the host failed.
    fn host_open(&self, record: &R) -> Result<Option<bool>, ProbeError>;
    /// The instant (ms since the epoch) of the newest sign of life for
    /// `record`, never before its start. A value after 30 December 9999
    /// counts as unknown, never as gone (the TypeScript twin's dates end in
    /// 275760). So does one too small for a date, such as `i64::MIN`, when the
    /// start does not parse.
    fn last_evidence(&self, record: &R) -> i64;
    /// The record as it is now (a fresh read), or `None`.
    fn reread(&self, id: &str) -> Option<R>;
    /// Appends the end (`state_changed`, `outcome` lost, `ended`) stamped `ts`.
    ///
    /// # Errors
    ///
    /// When the end could not be written; [`reconcile_sessions`] stops there.
    fn end(&self, record: &R, ts: &str, cause: &str) -> Result<(), ProbeError>;
    /// Whether the harness has an adapter, so a digest can run.
    fn has_adapter(&self, harness: &str) -> bool;
    /// Whether the session already has a digest marker.
    fn has_digest(&self, record: &R) -> bool;
    /// Runs the digest. Reports a failure as [`BackfillStatus::Failed`].
    fn digest(&self, record: &R) -> BackfillStatus;
}

/// How [`reconcile_sessions`] runs. Experimental.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct ReconcileOptions {
    /// The current instant, ms since the epoch.
    pub now_ms: i64,
    /// See [`ReconcileEvidence::grace_ms`]; [`DEFAULT_GRACE_MS`] by default.
    pub grace_ms: i64,
    /// Report what would be ended and backfilled, and write nothing.
    pub dry_run: bool,
    /// This machine's id. Only its records are reconciled. `None` for
    /// [`machine_id`], with that function's side effects.
    pub machine: Option<String>,
    /// Also digest already-ended records that have no digest marker.
    pub backfill: bool,
}

impl ReconcileOptions {
    /// Options at `now_ms` with the default grace, no dry run, this machine
    /// and no backfill.
    pub fn new(now_ms: i64) -> Self {
        Self {
            now_ms,
            grace_ms: DEFAULT_GRACE_MS,
            dry_run: false,
            machine: None,
            backfill: false,
        }
    }

    /// With the grace period.
    #[must_use]
    pub fn grace_ms(mut self, grace_ms: i64) -> Self {
        self.grace_ms = grace_ms;
        self
    }

    /// As a dry run.
    #[must_use]
    pub fn dry_run(mut self, dry_run: bool) -> Self {
        self.dry_run = dry_run;
        self
    }

    /// For machine `machine`.
    #[must_use]
    pub fn machine(mut self, machine: impl Into<String>) -> Self {
        self.machine = Some(machine.into());
        self
    }

    /// With backfill.
    #[must_use]
    pub fn backfill(mut self, backfill: bool) -> Self {
        self.backfill = backfill;
        self
    }
}

/// Why [`reconcile_sessions`] stopped.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum ReconcileError {
    /// The probe's `end` failed for this session.
    #[error("ending session {id} failed: {source}")]
    End {
        /// The session.
        id: String,
        /// The probe's error.
        source: ProbeError,
    },
    /// The end instant is outside the dates this crate writes, 2 January -9999
    /// to 30 December 9999. A record like that is reported as unknown, so this
    /// takes a fresh read whose start no longer parses.
    #[error("the end instant {0} ms is out of range")]
    Instant(i64),
}

/// The instant (ms) a lost record ended: its last evidence, never before its
/// start. A `startedAt` that does not parse is no bound.
fn end_instant(evidence_at: i64, started_at: &str) -> i64 {
    js::parse_instant_ms(started_at).map_or(evidence_at, |start| evidence_at.max(start))
}

fn backfill_of<R: Reconcilable>(
    probes: &impl ReconcileProbes<R>,
    opts: &ReconcileOptions,
    record: &R,
) -> Option<BackfillStatus> {
    if !probes.has_adapter(record.harness()) {
        return Some(BackfillStatus::NoAdapter);
    }
    if probes.has_digest(record) {
        return None;
    }
    Some(if opts.dry_run {
        BackfillStatus::WouldBackfill
    } else {
        probes.digest(record)
    })
}

/// Reconciles `records`, only this machine's (another machine's records are
/// history). Each non-ended record is probed. When the table says `lost`, the
/// record is ended at the time of the last evidence, never before its start,
/// so durations and cost windows stay correct. A record ended by this run is
/// digested when its harness has an adapter and it has no digest marker yet.
/// With `backfill`, so is a record that had already ended. Experimental.
///
/// # Errors
///
/// [`ReconcileError::End`] when the probe's `end` fails; the records before
/// it were reconciled.
pub fn reconcile_sessions<R: Reconcilable>(
    records: &[R],
    opts: &ReconcileOptions,
    probes: &impl ReconcileProbes<R>,
) -> Result<ReconcileReport, ReconcileError> {
    let machine = opts.machine.clone().unwrap_or_else(machine_id);
    let live = probes.live_ids();
    let mut rows = Vec::new();
    for record in records {
        if record.machine() != machine {
            continue;
        }
        let row = |verdict: RowVerdict, reason: &str, action, backfill| ReconcileRow {
            id: record.id().to_string(),
            harness: record.harness().to_string(),
            host: record.host().map(str::to_string),
            state: record.state(),
            verdict,
            reason: reason.to_string(),
            action,
            backfill,
        };
        if record.state() == SessionRunState::Ended {
            let alive = live.as_ref().is_some_and(|l| l.contains(record.id()));
            let backfill = if opts.backfill {
                backfill_of(probes, opts, record)
            } else {
                None
            };
            if !alive && backfill.is_none() {
                continue;
            }
            rows.push(if alive {
                row(
                    RowVerdict::EndedButLive,
                    "ended, but a process still carries the session id",
                    ReconcileAction::None,
                    backfill,
                )
            } else {
                row(RowVerdict::Ended, "ended", ReconcileAction::None, backfill)
            });
            continue;
        }

        let evidence_at = probes.last_evidence(record);
        let mut decision = decide_reconcile(&ReconcileEvidence {
            process: live.as_ref().map(|l| l.contains(record.id())),
            host_open: probes
                .host_open(record)
                .map_or(HostOpen::Failed, HostOpen::from),
            quiet_ms: opts.now_ms.saturating_sub(evidence_at),
            grace_ms: opts.grace_ms,
        });
        // Only these two verdicts rest on how long it has been quiet.
        if matches!(
            decision.verdict,
            ReconcileVerdict::Quiet | ReconcileVerdict::Lost
        ) && js::iso_ms(end_instant(evidence_at, record.started_at())).is_none()
        {
            decision = ReconcileDecision {
                verdict: ReconcileVerdict::Unknown,
                reason: "how long it has been quiet could not be told".to_string(),
            };
        }
        if decision.verdict != ReconcileVerdict::Lost {
            rows.push(row(
                decision.verdict.into(),
                &decision.reason,
                ReconcileAction::None,
                None,
            ));
            continue;
        }
        if opts.dry_run {
            rows.push(row(
                decision.verdict.into(),
                &decision.reason,
                ReconcileAction::WouldEnd,
                None,
            ));
            continue;
        }
        // A hook or another reconciler may have ended it since the listing.
        // The fresh read wins.
        let fresh = match probes.reread(record.id()) {
            Some(fresh) if fresh.state() != SessionRunState::Ended => fresh,
            _ => {
                rows.push(row(
                    RowVerdict::Ended,
                    "ended by someone else first",
                    ReconcileAction::None,
                    None,
                ));
                continue;
            }
        };
        let at = end_instant(evidence_at, fresh.started_at());
        let ts = js::iso_ms(at).ok_or(ReconcileError::Instant(at))?;
        probes
            .end(&fresh, &ts, &reconcile_cause(&decision.reason))
            .map_err(|source| ReconcileError::End {
                id: fresh.id().to_string(),
                source,
            })?;
        let backfill = backfill_of(probes, opts, &fresh);
        rows.push(row(
            decision.verdict.into(),
            &decision.reason,
            ReconcileAction::Ended,
            backfill,
        ));
    }
    let count = |f: &dyn Fn(&ReconcileRow) -> bool| rows.iter().filter(|r| f(r)).count();
    Ok(ReconcileReport {
        lost: count(&|r| r.action != ReconcileAction::None),
        live: count(&|r| r.verdict == RowVerdict::Live),
        quiet: count(&|r| r.verdict == RowVerdict::Quiet),
        unknown: count(&|r| r.verdict == RowVerdict::Unknown),
        rows,
    })
}
