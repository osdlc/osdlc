//! Why a provider refused a run, read from the run's output alone.

use std::time::{SystemTime, UNIX_EPOCH};

use jiff::tz::TimeZone;
use serde::{Deserialize, Serialize};

use crate::adapters::{AgentAdapter, RawProcessOutput};
use crate::registry::builtin_adapter;
use crate::spec::AgentName;

/// Why a provider refused a run, when the output says. Set on
/// [`CallError::cause`](crate::CallError::cause) and returned by
/// [`classify_failure`].
///
/// The kinds are open: a later minor release may add one.
///
/// Experimental: the wording each CLI uses is matched from published
/// messages, not live captures, so what is classified may change in a minor
/// release.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
#[non_exhaustive]
pub enum FailureCause {
    /// The credential is missing, expired or rejected.
    Auth,
    /// A usage or rate limit was hit.
    RateLimit {
        /// An ISO 8601 time when the output states one, else `None`
        /// (serialized as `null`).
        reset_at: Option<String>,
        /// A short label such as `weekly limit`, for display, not matching.
        limit: String,
    },
    /// Credit or billing is exhausted. The key will not work until it is
    /// topped up.
    Quota,
}

/// The part of a finished run that classification reads. A
/// [`RawProcessOutput`] converts to one, and so does the output of a process
/// you spawned yourself.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FailureOutput<'a> {
    /// The run's stdout.
    pub stdout: &'a str,
    /// The run's stderr.
    pub stderr: &'a str,
    /// `None` when the process did not exit on its own (killed, or never
    /// started).
    pub exit_code: Option<i32>,
}

impl<'a> From<&'a RawProcessOutput> for FailureOutput<'a> {
    fn from(raw: &'a RawProcessOutput) -> Self {
        Self {
            stdout: &raw.stdout,
            stderr: &raw.stderr,
            exit_code: raw.exit_code,
        }
    }
}

/// When and where a reset time such as `resets 3pm` is read.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct ClassifyOptions {
    /// The current time. Default: [`SystemTime::now`].
    pub now: Option<SystemTime>,
    /// The IANA zone, such as `Europe/Paris`, that a reset time naming no zone
    /// is read in. Default, and for a name the zone database does not know:
    /// the system's zone. The TypeScript twin always reads the machine's
    /// local zone, so this field is Rust only.
    pub time_zone: Option<String>,
}

impl ClassifyOptions {
    /// Options that read reset times against `now`.
    pub fn at(now: SystemTime) -> Self {
        Self {
            now: Some(now),
            time_zone: None,
        }
    }

    /// The same options, reading a zone-less reset time in `zone`.
    #[must_use]
    pub fn in_zone(mut self, zone: impl Into<String>) -> Self {
        self.time_zone = Some(zone.into());
        self
    }

    /// `now` as a JavaScript time value.
    pub(crate) fn now_ms(&self) -> f64 {
        let now = self.now.unwrap_or_else(SystemTime::now);
        let ms = match now.duration_since(UNIX_EPOCH) {
            Ok(after) => after.as_secs_f64() * 1000.0,
            Err(before) => -(before.duration().as_secs_f64() * 1000.0),
        };
        ms.floor()
    }

    pub(crate) fn zone(&self) -> TimeZone {
        self.time_zone
            .as_deref()
            .and_then(|name| TimeZone::get(name).ok())
            .unwrap_or_else(TimeZone::system)
    }
}

/// An adapter, or a built-in agent's name, for [`classify_failure`] and
/// [`parse_output`](crate::parse_output).
#[derive(Clone, Copy)]
pub enum AgentRef<'a> {
    /// An adapter to use as it is.
    Adapter(&'a dyn AgentAdapter),
    /// A name resolved to its built-in adapter. A name that is not a built-in
    /// agent resolves to none.
    Name(&'a str),
}

impl std::fmt::Debug for AgentRef<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Adapter(adapter) => f.debug_tuple("Adapter").field(&adapter.name()).finish(),
            Self::Name(name) => f.debug_tuple("Name").field(name).finish(),
        }
    }
}

impl<'a, T: AgentAdapter> From<&'a T> for AgentRef<'a> {
    fn from(adapter: &'a T) -> Self {
        Self::Adapter(adapter)
    }
}

impl<'a> From<&'a dyn AgentAdapter> for AgentRef<'a> {
    fn from(adapter: &'a dyn AgentAdapter) -> Self {
        Self::Adapter(adapter)
    }
}

impl<'a> From<&'a str> for AgentRef<'a> {
    fn from(name: &'a str) -> Self {
        Self::Name(name)
    }
}

impl From<AgentName> for AgentRef<'static> {
    fn from(name: AgentName) -> Self {
        Self::Name(name.as_str())
    }
}

impl AgentRef<'_> {
    /// Runs `f` with the adapter, or returns `None` for an unknown name.
    pub(crate) fn with<R>(self, f: impl FnOnce(&dyn AgentAdapter) -> Option<R>) -> Option<R> {
        match self {
            Self::Adapter(adapter) => f(adapter),
            Self::Name(name) => f(builtin_adapter(name)?.as_ref()),
        }
    }
}

/// Says why a failed run failed, for a caller that spawned the CLI itself.
/// Pass the adapter or the built-in agent name, and the run's output.
/// `options.now` resolves a relative or wall-clock reset time such as
/// "resets 3pm".
///
/// Returns `None` when the run succeeded, when the cause is not one of
/// [`FailureCause`], and for an adapter that does not classify. Only the
/// failure text is read, never the agent's own answer, so an answer that
/// talks about rate limits is not a rate limit.
///
/// Experimental, as [`FailureCause`] is.
pub fn classify_failure<'a>(
    agent: impl Into<AgentRef<'a>>,
    output: &FailureOutput<'_>,
    options: &ClassifyOptions,
) -> Option<FailureCause> {
    agent
        .into()
        .with(|adapter| adapter.classify_failure(output, options))
}
