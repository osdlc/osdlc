//! The envelope every line of a log carries, and the correlation ids that
//! fill it.
//!
//! `session`, `run` and `subject` are present when known: from the caller, or
//! from the `OBSERVE_SESSION`, `OBSERVE_RUN` and `OBSERVE_SUBJECT` variables a
//! launched process tree inherits.
//!
//! For now every tag is written under two names: its `OBSERVE_*` name and the
//! `SDLC_*` name it had before 0.3.3 of the TypeScript twin. Readers use
//! [`read_tag`]: the `SDLC_*` value when it is set and differs from the
//! `OBSERVE_*` value, else the `OBSERVE_*` value. So processes started by an
//! older writer are still read.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::env::EnvSource;
use crate::js;

/// The envelope version written as `v`.
pub const LOG_ENVELOPE_VERSION: u32 = 1;

/// Who wrote a line: a session `launcher`, a harness `hook`, a `digest` of a
/// finished session, an `op` (a unit of work a tool runs), or the `cli`
/// itself. A closed list, as in the TypeScript twin: adding a source is a
/// breaking change.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LogSource {
    /// A session launcher.
    Launcher,
    /// A harness hook reporter.
    Hook,
    /// A digest of a finished session.
    Digest,
    /// An op: a unit of work a tool runs.
    Op,
    /// The command-line tool itself.
    Cli,
}

impl LogSource {
    /// Every source, in the TypeScript twin's `LOG_SOURCES` order.
    pub const ALL: [Self; 5] = [
        Self::Launcher,
        Self::Hook,
        Self::Digest,
        Self::Op,
        Self::Cli,
    ];

    /// The wire name: `launcher`, `hook`, `digest`, `op` or `cli`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Launcher => "launcher",
            Self::Hook => "hook",
            Self::Digest => "digest",
            Self::Op => "op",
            Self::Cli => "cli",
        }
    }
}

/// The fields every log line starts with: the envelope version `v`, the
/// instant `ts`, the event `kind`, the `writer` machine ([`machine_id`](crate::machine_id)),
/// the correlation ids when known, and the `source`.
///
/// Serialised in that order, as the TypeScript twin's `LogEnvelopeSchema`
/// writes it. A log's own events add their fields after these with
/// [`LogEnvelope::line`]. Reading ignores keys it does not know, as the
/// schema's parse does.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LogEnvelope {
    /// Always [`LOG_ENVELOPE_VERSION`]; any other value fails the parse.
    #[serde(deserialize_with = "version")]
    pub v: u32,
    /// The RFC 3339 instant the event happened.
    pub ts: String,
    /// The event kind.
    pub kind: String,
    /// The machine that wrote the line: [`machine_id`](crate::machine_id), a
    /// stable derived id, not the hostname.
    pub writer: String,
    /// The session the line belongs to.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "js::de::some"
    )]
    pub session: Option<String>,
    /// The run (a unit of work) the line belongs to.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "js::de::some"
    )]
    pub run: Option<String>,
    /// What the run is about (an issue, a pull request), free text.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "js::de::some"
    )]
    pub subject: Option<String>,
    /// Who wrote the line.
    pub source: LogSource,
}

fn version<'de, D: serde::Deserializer<'de>>(d: D) -> Result<u32, D::Error> {
    let v = js::de::int(d)?;
    if v == i64::from(LOG_ENVELOPE_VERSION) {
        Ok(LOG_ENVELOPE_VERSION)
    } else {
        Err(serde::de::Error::custom(format!(
            "envelope version {v} is not {LOG_ENVELOPE_VERSION}"
        )))
    }
}

impl LogEnvelope {
    /// An envelope at version [`LOG_ENVELOPE_VERSION`] with no correlation
    /// ids. Add them with [`LogEnvelope::with_correlation`].
    pub fn new(
        ts: impl Into<String>,
        kind: impl Into<String>,
        writer: impl Into<String>,
        source: LogSource,
    ) -> Self {
        Self {
            v: LOG_ENVELOPE_VERSION,
            ts: ts.into(),
            kind: kind.into(),
            writer: writer.into(),
            session: None,
            run: None,
            subject: None,
            source,
        }
    }

    /// This envelope with the ids `correlation` holds; an id it lacks is left
    /// as it was.
    #[must_use]
    pub fn with_correlation(mut self, correlation: &Correlation) -> Self {
        if correlation.session.is_some() {
            self.session.clone_from(&correlation.session);
        }
        if correlation.run.is_some() {
            self.run.clone_from(&correlation.run);
        }
        if correlation.subject.is_some() {
            self.subject.clone_from(&correlation.subject);
        }
        self
    }

    /// Reads an envelope from a parsed line, as the TypeScript twin's
    /// `LogEnvelopeSchema.parse` does: keys it does not know are dropped.
    ///
    /// # Errors
    ///
    /// The parse error when a field is missing or has the wrong type, or `v`
    /// is not [`LOG_ENVELOPE_VERSION`].
    pub fn from_value(value: &Value) -> Result<Self, serde_json::Error> {
        Self::deserialize(value)
    }

    /// A whole log line: the envelope's fields, then `fields` (an object) in
    /// its order, as `LogEnvelopeSchema.extend(...)` lays an event out. A key
    /// of `fields` that the envelope also has replaces the envelope's value in
    /// the envelope's place.
    pub fn line(&self, fields: Map<String, Value>) -> Map<String, Value> {
        let mut out = match serde_json::to_value(self) {
            Ok(Value::Object(map)) => map,
            _ => Map::new(),
        };
        for (key, value) in fields {
            out.insert(key, value);
        }
        out
    }

    /// The envelope as one JSON line's text, as `JSON.stringify` writes it.
    pub fn to_json(&self) -> String {
        js::to_json(self).unwrap_or_default()
    }
}

/// The ids that tie a line to a session, a run (a unit of work) and the
/// subject it is about.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Correlation {
    /// The session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    /// The run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<String>,
    /// The subject.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
}

/// The prefix every tag had before 0.3.3; writers still set it beside the
/// `OBSERVE_` name.
const LEGACY_PREFIX: &str = "SDLC_";
const PREFIX: &str = "OBSERVE_";

/// The pre-0.3.3 name of tag `name`: `OBSERVE_RUN` was `SDLC_RUN`. A name
/// without the `OBSERVE_` prefix is returned as it is.
///
/// Internal in the TypeScript twin; public here so the conformance suite can
/// run it.
pub fn legacy_name(name: &str) -> String {
    match name.strip_prefix(PREFIX) {
        Some(rest) => format!("{LEGACY_PREFIX}{rest}"),
        None => name.to_string(),
    }
}

/// Tag `name` as `env` carries it. Writers set both names to one value. When
/// they differ, the legacy `SDLC_*` value was set later, by a pre-0.3.3
/// writer nested inside a newer session, so it wins. Otherwise the
/// `OBSERVE_*` value is used.
///
/// Internal in the TypeScript twin; public here for readers of the other tags.
pub fn read_tag(env: &(impl EnvSource + ?Sized), name: &str) -> Option<String> {
    let current = env.var(name);
    match env.var(&legacy_name(name)) {
        Some(legacy) if Some(&legacy) != current.as_ref() => Some(legacy),
        _ => current,
    }
}

/// `tags` with each name also set under its legacy `SDLC_*` name, right
/// after it, for readers older than 0.3.3. `None` is a variable to unset.
pub(crate) fn with_legacy_names(
    tags: Vec<(&str, Option<String>)>,
) -> Vec<(String, Option<String>)> {
    let mut out: Vec<(String, Option<String>)> = Vec::with_capacity(tags.len() * 2);
    for (name, value) in tags {
        set(&mut out, name.to_string(), value.clone());
        set(&mut out, legacy_name(name), value);
    }
    out
}

/// Sets `name` in an ordered list, in its first place when already there, as
/// a JavaScript object assignment does.
fn set(out: &mut Vec<(String, Option<String>)>, name: String, value: Option<String>) {
    match out.iter_mut().find(|(n, _)| *n == name) {
        Some(slot) => slot.1 = value,
        None => out.push((name, value)),
    }
}

/// Names the run (the unit of work) a process belongs to, so every line it
/// writes joins that run. Writers also set `SDLC_RUN`; readers accept either.
pub const RUN_ENV_VAR: &str = "OBSERVE_RUN";
/// Names what the run is about (an issue, a pull request), free text. Writers
/// also set `SDLC_SUBJECT`; readers accept either.
pub const SUBJECT_ENV_VAR: &str = "OBSERVE_SUBJECT";
/// The id of the top-level op invocation in progress, exported for the op's
/// duration. A session that op launches records it as its parent invocation;
/// the session's own process tree clears it. Writers also set
/// `SDLC_INVOCATION`; readers accept either.
pub const INVOCATION_ENV_VAR: &str = "OBSERVE_INVOCATION";
/// The pid of the process that exported [`INVOCATION_ENV_VAR`].
/// [`correlation_from_env`] does not check it. The lifecycle's lineage check
/// drops an invocation id whose pid is gone, so a leaked id is not recorded
/// as a session's parent. Writers also set `SDLC_INVOCATION_PID`; readers
/// accept either.
pub const INVOCATION_PID_ENV_VAR: &str = "OBSERVE_INVOCATION_PID";
/// Names the session a launched agent belongs to. The process scan reads it
/// back. Writers also set `SDLC_SESSION`; readers accept either.
pub const SESSION_ENV_VAR: &str = "OBSERVE_SESSION";

/// The correlation ids in `env` (pass [`ProcessEnv`](crate::ProcessEnv) for
/// this process's). Each tag is read under its `OBSERVE_*` and `SDLC_*`
/// names; the `SDLC_*` value wins when it is set and differs. An unset or
/// empty variable is left out.
pub fn correlation_from_env(env: &(impl EnvSource + ?Sized)) -> Correlation {
    let non_empty = |name| read_tag(env, name).filter(|v| !v.is_empty());
    Correlation {
        session: non_empty(SESSION_ENV_VAR),
        run: non_empty(RUN_ENV_VAR),
        subject: non_empty(SUBJECT_ENV_VAR),
    }
}

/// Crockford base32 has no I, L, O or U, so an id is easy to read aloud and copy.
const CROCKFORD: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/// A sortable id: `prefix`, 10 base32 characters of the millisecond time
/// `now_ms` (`None` for now), then 16 of randomness from the OS. This is the
/// ULID layout with a prefix. Ids created later sort later as strings. Within
/// one millisecond the order is random.
///
/// # Panics
///
/// When the OS has no random source to read, which `getrandom` reports only
/// on a broken or unsupported platform.
pub fn new_sortable_id(prefix: &str, now_ms: Option<u64>) -> String {
    let mut bytes = [0u8; 16];
    #[allow(clippy::expect_used, reason = "documented: no OS random source")]
    getrandom::fill(&mut bytes).expect("the OS random source is readable");
    sortable_id_from(prefix, now_ms.unwrap_or_else(now_ms_u64), bytes)
}

/// [`new_sortable_id`] with its random bytes given, for a reproducible id.
pub fn sortable_id_from(prefix: &str, now_ms: u64, random: [u8; 16]) -> String {
    let mut time = [0u8; 10];
    let mut rest = now_ms;
    for slot in time.iter_mut().rev() {
        *slot = CROCKFORD[usize::try_from(rest % 32).unwrap_or(0)];
        rest /= 32;
    }
    let mut out = String::with_capacity(prefix.len() + 26);
    out.push_str(prefix);
    out.extend(time.iter().map(|&b| char::from(b)));
    out.extend(
        random
            .iter()
            .map(|&b| char::from(CROCKFORD[usize::from(b % 32)])),
    );
    out
}

fn now_ms_u64() -> u64 {
    u64::try_from(crate::time::now_ms()).unwrap_or(0)
}

/// A run id: `r-` and a [`new_sortable_id`], created at `now_ms` (`None` for now).
pub fn new_run_id(now_ms: Option<u64>) -> String {
    new_sortable_id("r-", now_ms)
}

/// The session and op invocation that started a session, read from `env`.
/// `None` when neither is set. `self_session` is the session's own id, which
/// is never its own parent.
pub(crate) fn lineage_from_env(
    env: &(impl EnvSource + ?Sized),
    self_session: Option<&str>,
) -> Option<(Option<String>, Option<String>)> {
    let session = read_tag(env, SESSION_ENV_VAR)
        .filter(|s| !s.is_empty() && Some(s.as_str()) != self_session);
    let invocation = read_tag(env, INVOCATION_ENV_VAR).filter(|s| !s.is_empty());
    if session.is_none() && invocation.is_none() {
        None
    } else {
        Some((session, invocation))
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    #[test]
    fn the_legacy_value_wins_when_it_differs() {
        let env: HashMap<String, String> = [
            ("OBSERVE_RUN".to_string(), "r-new".to_string()),
            ("SDLC_RUN".to_string(), "r-old".to_string()),
            ("OBSERVE_SESSION".to_string(), String::new()),
        ]
        .into();
        let c = correlation_from_env(&env);
        assert_eq!(c.run.as_deref(), Some("r-old"));
        assert_eq!(c.session, None);
    }

    #[test]
    fn an_envelope_serialises_in_schema_order() {
        let e = LogEnvelope::new("2026-10-09T09:00:00.000Z", "x", "m-0", LogSource::Op)
            .with_correlation(&Correlation {
                run: Some("r-1".into()),
                ..Correlation::default()
            });
        assert_eq!(
            e.to_json(),
            r#"{"v":1,"ts":"2026-10-09T09:00:00.000Z","kind":"x","writer":"m-0","run":"r-1","source":"op"}"#
        );
    }

    #[test]
    fn a_sortable_id_encodes_the_time() {
        assert_eq!(
            sortable_id_from("r-", 0, [0; 16]),
            format!("r-{}", "0".repeat(26))
        );
        assert_eq!(&sortable_id_from("", 32, [33; 16])[..11], "00000000101");
    }
}
