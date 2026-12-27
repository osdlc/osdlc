//! The adapter contract, and the built-in adapters.
//!
//! An adapter plans a command line from a spec and parses the output back.
//! Both are pure; [`call_agent`](crate::call_agent) does all the process
//! handling, so an adapter is easy to unit test.

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::conversation::{Conversation, Usage};
use crate::failure::{ClassifyOptions, FailureCause, FailureOutput};
use crate::js::num;
use crate::plan::PlannedCall;
use crate::spec::AgentCallSpec;

pub(crate) mod antigravity;
pub(crate) mod claude;
pub(crate) mod claude_style;
pub(crate) mod codex;
pub(crate) mod copilot;
pub(crate) mod cursor;
pub(crate) mod cursor_permissions;
pub(crate) mod custom;
pub(crate) mod deepseek;
pub(crate) mod droid;
pub(crate) mod failure;
pub(crate) mod opencode;
pub(crate) mod pi;
pub(crate) mod qwen;
pub(crate) mod shared;
pub(crate) mod template;

/// An output stream of the child process.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stream {
    /// Standard output.
    Stdout,
    /// Standard error.
    Stderr,
}

impl Stream {
    /// `stdout` or `stderr`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stdout => "stdout",
            Self::Stderr => "stderr",
        }
    }
}

/// What cut a run short.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CutShortBy {
    /// The spec's `timeout_ms` elapsed.
    Timeout,
    /// The caller cancelled.
    Abort,
}

/// What actually came back from the child process. Read from JSON, a
/// missing field takes its default.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RawProcessOutput {
    /// Everything the child wrote to stdout, decoded as UTF-8 (lossily).
    pub stdout: String,
    /// Everything the child wrote to stderr; for a run that never started,
    /// why.
    pub stderr: String,
    /// `None` when the process did not exit on its own (killed, or never
    /// started).
    pub exit_code: Option<i32>,
    /// Wall-clock time of the run, in milliseconds.
    pub duration_ms: u64,
    /// The run was cut short: a timeout elapsed, or the caller cancelled.
    pub timed_out: bool,
    /// Which came first when the run was cut short.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cut_short_by: Option<CutShortBy>,
    /// The first stream that passed `max_output_bytes`. A stream that passed
    /// the cap is cut to it on a character boundary; a stream under the cap is
    /// left whole. When the cap stopped the run, `timed_out` is `false`. When
    /// a timeout or cancel came first, `timed_out` is `true` and stays the
    /// cause, and this field still marks the truncation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_limit: Option<Stream>,
    /// The signal that ended the child, when it died on one (such as
    /// `SIGKILL`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signal: Option<String>,
    /// The prompt could not be fully written to the child's stdin, because
    /// the child exited or closed the pipe first. The agent answered a
    /// truncated prompt. `None` when the write completed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stdin_error: Option<String>,
    /// Contents of `read_back` temp files, keyed by [`TempFile::name`](crate::TempFile::name).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<IndexMap<String, String>>,
}

impl RawProcessOutput {
    /// Output of a run that exited with `exit_code`, for tests and for parsing
    /// the output of a process you spawned yourself.
    pub fn exited(stdout: impl Into<String>, stderr: impl Into<String>, exit_code: i32) -> Self {
        Self {
            stdout: stdout.into(),
            stderr: stderr.into(),
            exit_code: Some(exit_code),
            ..Self::default()
        }
    }
}

/// An adapter's parsed view of a raw run, before assembly into an
/// [`AgentResult`](crate::AgentResult).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedOutput {
    /// Best-effort final assistant answer as plain text.
    pub text: String,
    /// The parsed JSON answer when `output.schema` was requested and the text
    /// parsed; `Some(Value::Null)` for a `null` answer.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::js::present"
    )]
    pub structured: Option<Value>,
    /// The session id, when the output has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// Token counts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<Usage>,
    /// Cost in US dollars.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "num::ser_opt"
    )]
    pub cost_usd: Option<f64>,
    /// The model, when the output names it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Why the agent stopped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_reason: Option<String>,
    /// Parsed JSONL events when a streaming format was used.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub events: Option<Vec<Value>>,
    /// The agent itself reported failure (distinct from a nonzero exit).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_error: Option<bool>,
    /// The agent's own account of the failure.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_detail: Option<String>,
}

impl ParsedOutput {
    pub(crate) fn text(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            ..Self::default()
        }
    }
}

/// A boxed error from caller code: a custom adapter's `args` or `parse`.
pub type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// Why an adapter could not plan a call.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum PlanError {
    /// A [`template_adapter`](crate::template_adapter)'s slots do not fit the
    /// spec's model or effort ([`template_refusal`](crate::template_refusal)).
    #[error("{name}: {refusal}")]
    TemplateRefused {
        /// The adapter's name.
        name: String,
        /// Why.
        refusal: String,
    },
    /// The spec sets [`PermissionSpec::locked`](crate::PermissionSpec::locked),
    /// and the agent cannot hold to it or another field would loosen it.
    #[error("{name}: permissions.locked {refusal}")]
    LockedRefused {
        /// The adapter's name.
        name: String,
        /// Why.
        refusal: String,
    },
    /// A [`custom_adapter`](crate::custom_adapter)'s `args` failed.
    #[error("{0}")]
    Args(BoxError),
}

/// Why an adapter could not read a run's output. [`call_agent`](crate::call_agent)
/// turns it into `ok: false` with reason `agent-error`.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct ParseError {
    /// What went wrong.
    pub message: String,
}

impl ParseError {
    /// An error with this message.
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

/// One agent CLI. [`plan`](Self::plan) turns a spec into a command line and
/// [`parse_result`](Self::parse_result) turns output into fields. Both are
/// pure. The runner does all process handling.
pub trait AgentAdapter: Send + Sync {
    /// The adapter's name, reported as [`PlannedCall::agent`].
    fn name(&self) -> &str;

    /// The binary to spawn: the first element of [`command`](Self::command).
    fn binary(&self) -> &str;

    /// The full command prefix, such as `["npx", "-y", "@anthropic-ai/claude-code"]`
    /// or just `["claude"]`; [`detect_agents`](crate::detect_agents) runs it
    /// with `--version` appended. `None` means `[binary]`.
    fn command(&self) -> Option<&[String]> {
        None
    }

    /// Plans the call for a spec.
    ///
    /// # Errors
    /// When the spec cannot be expressed at all (the built-in adapters never
    /// fail; template and custom adapters can).
    fn plan(&self, spec: &AgentCallSpec) -> Result<PlannedCall, PlanError>;

    /// Reads a finished run's output into fields.
    ///
    /// # Errors
    /// When the output cannot be read (the built-in adapters never fail).
    fn parse_result(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<ParsedOutput, ParseError>;

    /// Converts the raw transcript into the normalized conversation model.
    /// The default has none.
    ///
    /// # Errors
    /// When the transcript cannot be converted, such as a timestamp out of
    /// range.
    fn to_conversation(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<Option<Conversation>, ParseError> {
        let _ = (planned, raw);
        Ok(None)
    }

    /// Says why a failed run failed, from its output alone (pure). `None`
    /// when the run did not fail or the cause is not a [`FailureCause`]. The
    /// default classifies nothing.
    fn classify_failure(
        &self,
        output: &FailureOutput<'_>,
        options: &ClassifyOptions,
    ) -> Option<FailureCause> {
        let _ = (output, options);
        None
    }
}

impl<T: AgentAdapter + ?Sized> AgentAdapter for Box<T> {
    fn name(&self) -> &str {
        (**self).name()
    }
    fn binary(&self) -> &str {
        (**self).binary()
    }
    fn command(&self) -> Option<&[String]> {
        (**self).command()
    }
    fn plan(&self, spec: &AgentCallSpec) -> Result<PlannedCall, PlanError> {
        (**self).plan(spec)
    }
    fn parse_result(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<ParsedOutput, ParseError> {
        (**self).parse_result(planned, raw)
    }
    fn to_conversation(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<Option<Conversation>, ParseError> {
        (**self).to_conversation(planned, raw)
    }
    fn classify_failure(
        &self,
        output: &FailureOutput<'_>,
        options: &ClassifyOptions,
    ) -> Option<FailureCause> {
        (**self).classify_failure(output, options)
    }
}
