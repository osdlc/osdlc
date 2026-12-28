//! Running a call: plan, spawn, parse, and assemble the result.

use std::any::Any;
use std::fmt;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use command_seam::{CommandRunner, ProcessGroups};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};

use crate::adapters::{AgentAdapter, ParsedOutput, PlanError, RawProcessOutput, Stream};
use crate::conversation::Conversation;
use crate::env::{WINDOWS, child_env, missing_path_reason};
use crate::failure::{ClassifyOptions, FailureCause, FailureOutput};
use crate::js;
use crate::plan::{PlannedCall, TMP_TOKEN, plan_call};
use crate::project_files::{Restore, apply_project_file};
use crate::spawn::{CancelToken, SpawnOptions, spawn_collect};
use crate::spec::AgentCallSpec;

/// How a failed run ended, on [`CallError::reason`].
///
/// Open: a later minor release may add reasons. Match the ones you know and
/// keep a wildcard arm for the rest.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[non_exhaustive]
pub enum CallErrorReason {
    /// The process never started: binary or working directory missing, empty
    /// argv, a NUL byte in an argument, no `PATH` in a trimmed environment, a
    /// project file the call edits held by another run or not editable, or the
    /// host stopping after a forwarded signal.
    SpawnFailed,
    /// `timeout_ms` elapsed or the caller cancelled.
    Timeout,
    /// The process exited with a nonzero code, or ended on a signal the
    /// runner did not send (such as an out-of-memory kill). For a signal,
    /// `detail` names it.
    NonzeroExit,
    /// The process exited 0 but the agent reported failure, or the adapter
    /// could not read the output.
    AgentError,
    /// stdout or stderr passed `max_output_bytes`, and the run was stopped.
    /// `detail` names the stream.
    OutputLimit,
}

impl CallErrorReason {
    /// The kebab-case spelling, as serialized: `spawn-failed`, `timeout`,
    /// `nonzero-exit`, `agent-error` or `output-limit`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::SpawnFailed => "spawn-failed",
            Self::Timeout => "timeout",
            Self::NonzeroExit => "nonzero-exit",
            Self::AgentError => "agent-error",
            Self::OutputLimit => "output-limit",
        }
    }
}

impl fmt::Display for CallErrorReason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Why a run failed, on [`AgentResult::error`]. [`call_agent`] returns it in
/// the result rather than as an `Err`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallError {
    /// How the run ended.
    pub reason: CallErrorReason,
    /// A human-readable explanation, taken from the agent's output where
    /// there is one.
    pub detail: String,
    /// Why the provider refused the run, when the adapter can tell from the
    /// output: authentication, a rate limit (with its reset time) or
    /// exhausted credit. `reason` says how the run ended, `cause` says why.
    /// `None` when the adapter does not classify, the output names no such
    /// cause, or the run ended by `spawn-failed`, `timeout` or
    /// `output-limit`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cause: Option<FailureCause>,
}

impl CallError {
    fn new(reason: CallErrorReason, detail: impl Into<String>) -> Self {
        Self {
            reason,
            detail: detail.into(),
            cause: None,
        }
    }
}

impl fmt::Display for CallError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.reason, self.detail)
    }
}

impl std::error::Error for CallError {}

/// Everything a run produced: the normalized fields plus the untouched raw
/// output. Serialized, the fields of [`output`](Self::output) sit at the top
/// level, as in the TypeScript twin's `AgentResult`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentResult {
    /// The adapter's parsed view: text, structured answer, session id,
    /// usage, cost, model. When the run failed before parsing, `text` is the
    /// trimmed stdout and the rest is `None`.
    #[serde(flatten)]
    pub output: ParsedOutput,
    /// The run succeeded: no [`error`](Self::error).
    pub ok: bool,
    /// `None` when the process did not exit on its own.
    pub exit_code: Option<i32>,
    /// Wall-clock time of the run, in milliseconds.
    pub duration_ms: u64,
    /// Why the run failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<CallError>,
    /// The plan that ran: argv, env additions, notes and spec. Temp-file paths
    /// still read [`TMP_TOKEN`].
    pub planned: PlannedCall,
    /// Raw process output, always kept.
    pub raw: RawProcessOutput,
    /// Normalized transcript, when
    /// [`capture_conversation`](CallOptions::capture_conversation) was asked
    /// for and the adapter has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation: Option<Conversation>,
}

impl std::ops::Deref for AgentResult {
    type Target = ParsedOutput;

    fn deref(&self) -> &ParsedOutput {
        &self.output
    }
}

/// A callback for the agent's output as it arrives.
pub type OutputCallback<'a> = Box<dyn FnMut(&str, Stream) + Send + 'a>;

/// A callback for the agent's pid and argv once it has started.
pub type SpawnCallback<'a> = Box<dyn FnMut(u32, &[String]) + Send + 'a>;

/// Per-run options for [`call_agent`], separate from the spec.
#[derive(Default)]
pub struct CallOptions<'a> {
    /// Also convert the transcript into the normalized conversation model.
    pub capture_conversation: bool,
    /// Cancels the run early: the agent's process group is stopped, or
    /// nothing is spawned when it is already cancelled. The result is
    /// `ok: false` with reason `timeout` and detail `aborted by the caller`.
    pub cancel: Option<CancelToken>,
    /// Called with the agent's output as it arrives, for a host that shows
    /// progress while it waits. Each chunk is decoded UTF-8 text, whole
    /// characters only, tagged with its stream; the chunks of one stream
    /// join to exactly what `raw` collects. Nothing is delivered past
    /// `max_output_bytes`. It runs on the thread reading the output, so keep
    /// it quick. If it panics, the panic is caught, the callback is not
    /// called again for this run, and the run carries on.
    pub on_output: Option<OutputCallback<'a>>,
    /// Called once, right after the process starts, with its pid and its argv
    /// (temp-file paths filled in, the binary as named, before the `PATH`
    /// lookup), for a host that tracks running calls. Not called when nothing starts. A panic is
    /// caught and the run carries on. There is no exit callback: the call
    /// returning is the exit.
    pub on_spawn: Option<SpawnCallback<'a>>,
    /// The process-group handle the agent's group registers with. A host
    /// that calls [`ProcessGroups::stop_on_signals`] on it gets SIGINT,
    /// SIGTERM or SIGHUP forwarded to the agent; once it is stopped, a new
    /// call starts no agent and returns reason `spawn-failed`. Default: a
    /// fresh handle of the call's own.
    pub groups: Option<ProcessGroups>,
    /// Runs the agent's process in place of a [`SpawnRunner`](command_seam::SpawnRunner),
    /// for a host that has a runner of its own or a test that starts nothing.
    /// It gets the whole argv: the binary as an absolute path (a bare name is
    /// still looked up on the child's `PATH`, and `spawn-failed` when it is
    /// not there; a binary given as a path is passed as given), then the
    /// arguments with the temp-file paths filled in. The run options hold the
    /// child's environment, stdin, working directory, timeout, output cap and
    /// process group. A runner bound to a binary is refused with
    /// `spawn-failed`.
    ///
    /// `on_output`, `on_spawn` and `cancel` during a run need a runner that
    /// has its own [`run_observed`](CommandRunner::run_observed). With one that
    /// has not, `on_output` gets each stream once when the run ends, and
    /// `timeout_ms` holds only if the runner honours
    /// [`RunOptions::timeout`](command_seam::RunOptions::timeout).
    pub runner: Option<&'a dyn CommandRunner>,
}

impl fmt::Debug for CallOptions<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CallOptions")
            .field("capture_conversation", &self.capture_conversation)
            .field("cancel", &self.cancel)
            .field("on_output", &self.on_output.is_some())
            .field("on_spawn", &self.on_spawn.is_some())
            .field("groups", &self.groups.is_some())
            .field("runner", &self.runner.is_some())
            .finish()
    }
}

/// Why [`call_agent`] did not run a call at all. A run that started and
/// failed is not an `Err`: it is `ok: false` in the [`AgentResult`].
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum CallAgentError {
    /// `max_output_bytes` was `Some(0)`.
    #[error("maxOutputBytes must be a positive number or Infinity, got 0")]
    InvalidMaxOutputBytes,
    /// The adapter could not plan the call.
    #[error(transparent)]
    Plan(#[from] PlanError),
    /// A [`TempFile::name`](crate::TempFile::name) is not a plain file name:
    /// empty, or holding `/`, `\` or `..`.
    #[error("temp file name {} is not a plain file name", js::stringify(&serde_json::Value::from(.0.as_str())))]
    TempFileName(String),
    /// The per-call temp directory could not be created or written. A
    /// directory that was made is removed.
    #[error("{0}")]
    TempDir(#[source] std::io::Error),
}

/// `max_output_bytes` as the runner applies it: `None` for no cap.
fn output_cap(value: Option<u64>) -> Result<Option<u64>, CallAgentError> {
    match value {
        Some(0) => Err(CallAgentError::InvalidMaxOutputBytes),
        other => Ok(other),
    }
}

/// The longest delay the TypeScript twin's timer holds, kept for parity.
const MAX_TIMER_MS: u64 = (1 << 31) - 1;

/// `timeout_ms` as the runner applies it: `None` for no timeout (not given,
/// or 0), else capped at 2^31-1 ms, as the TypeScript twin caps it.
fn timeout_cap(value: Option<u64>) -> Option<Duration> {
    value
        .filter(|ms| *ms > 0)
        .map(|ms| Duration::from_millis(ms.min(MAX_TIMER_MS)))
}

fn is_plain_file_name(name: &str) -> bool {
    !name.is_empty() && !name.contains('/') && !name.contains('\\') && !name.contains("..")
}

/// Plans a call, runs the CLI and normalizes the result. A failed run is
/// not an `Err`: it returns `ok: false` with an [`error`](AgentResult::error).
///
/// The child runs in its own process group (on unix), and the group is
/// stopped on timeout, cancel or the output cap: SIGTERM, then SIGKILL after
/// 5 s. The child inherits the parent's environment plus `spec.env`, unless
/// `spec.inherit_env` or `spec.unset_env` trims it. A bare binary name is
/// looked up on the absolute entries of the child's `PATH` only.
///
/// Because the agent has its own process group, a terminal Ctrl+C or a kill
/// of the host does not reach it. Pass a [`ProcessGroups`] handle in
/// [`CallOptions::groups`] and call its
/// [`stop_on_signals`](ProcessGroups::stop_on_signals) once, or cancel from
/// the host's own signal handler.
///
/// # Errors
/// [`CallAgentError`] when `spec.max_output_bytes` is `Some(0)`, planning
/// fails, a temp file name is not a plain file name, or the per-call temp
/// directory cannot be created or written. An adapter that cannot read the
/// output is not an `Err`: the result is `ok: false` with reason
/// `agent-error`.
pub fn call_agent(
    adapter: &dyn AgentAdapter,
    spec: &AgentCallSpec,
    options: CallOptions<'_>,
) -> Result<AgentResult, CallAgentError> {
    let max_output_bytes = output_cap(spec.max_output_bytes)?;
    let planned = plan_call(adapter, spec)?;
    let capture = options.capture_conversation;
    let raw = execute(&planned, spec, max_output_bytes, options)?;
    Ok(assemble_result(
        adapter,
        planned,
        raw,
        &ClassifyOptions::default(),
        capture,
    ))
}

/// The message of a caught panic.
fn panic_message(payload: &(dyn Any + Send)) -> String {
    payload
        .downcast_ref::<&str>()
        .map(|s| (*s).to_string())
        .or_else(|| payload.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "the parser panicked".into())
}

fn parser_failed(message: &str) -> CallError {
    CallError::new(
        CallErrorReason::AgentError,
        format!("the adapter's parser threw: {message}"),
    )
}

/// Turns a finished run into the result: picks the error, parses, classifies
/// the cause, and converts the conversation. Pure apart from the adapter.
pub fn assemble_result(
    adapter: &dyn AgentAdapter,
    planned: PlannedCall,
    raw: RawProcessOutput,
    classify: &ClassifyOptions,
    capture_conversation: bool,
) -> AgentResult {
    let spec = &planned.spec;
    let argv0 = planned.argv.first().map_or("undefined", String::as_str);
    let mut error: Option<CallError> = None;
    if let (Some(stream), false) = (raw.output_limit, raw.timed_out) {
        error = Some(CallError::new(
            CallErrorReason::OutputLimit,
            format!(
                "{} passed maxOutputBytes ({} bytes); the run was stopped and its output truncated",
                stream.as_str(),
                spec.max_output_bytes
                    .map_or_else(|| "undefined".to_string(), |n| n.to_string())
            ),
        ));
    } else if raw.exit_code.is_none() && !raw.timed_out {
        error = Some(match &raw.signal {
            None => CallError::new(CallErrorReason::SpawnFailed, js::trim(&raw.stderr)),
            Some(signal) => CallError::new(
                CallErrorReason::NonzeroExit,
                format!(
                    "{argv0} was killed by signal {signal}: {}",
                    js::slice_head(js::trim(&raw.stderr), 500)
                ),
            ),
        });
    } else if raw.timed_out {
        error = Some(CallError::new(
            CallErrorReason::Timeout,
            if raw.cut_short_by == Some(crate::adapters::CutShortBy::Abort) {
                "aborted by the caller".to_string()
            } else {
                format!("killed after {}ms", spec.timeout_ms.unwrap_or(0))
            },
        ));
    }

    let mut parsed = ParsedOutput::text(js::trim(&raw.stdout));
    if error.is_none() {
        match catch_unwind(AssertUnwindSafe(|| adapter.parse_result(&planned, &raw))) {
            Ok(Ok(output)) => parsed = output,
            Ok(Err(e)) => error = Some(parser_failed(&e.message)),
            Err(payload) => error = Some(parser_failed(&panic_message(payload.as_ref()))),
        }
    }

    if error.is_none() && raw.exit_code != Some(0) {
        let stderr_tail = js::slice_head(js::trim(&raw.stderr), 500);
        let code = raw
            .exit_code
            .map_or_else(|| "null".to_string(), |c| c.to_string());
        let exited = if stderr_tail.is_empty() {
            format!("{argv0} exited {code}")
        } else {
            format!("{argv0} exited {code}: {stderr_tail}")
        };
        let detail = [parsed.error_detail.clone(), Some(exited)]
            .into_iter()
            .flatten()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("; ");
        error = Some(CallError::new(CallErrorReason::NonzeroExit, detail));
    } else if error.is_none() && parsed.is_error == Some(true) {
        error = Some(CallError::new(
            CallErrorReason::AgentError,
            parsed
                .error_detail
                .clone()
                .unwrap_or_else(|| "the agent reported an error".into()),
        ));
    }

    if let Some(error) = error.as_mut().filter(|e| {
        matches!(
            e.reason,
            CallErrorReason::NonzeroExit | CallErrorReason::AgentError
        )
    }) {
        // Classification is best effort and never changes the result.
        let output = FailureOutput::from(&raw);
        if let Ok(Some(cause)) = catch_unwind(AssertUnwindSafe(|| {
            adapter.classify_failure(&output, classify)
        })) {
            error.cause = Some(cause);
        }
    }

    let mut result = AgentResult {
        output: parsed,
        ok: error.is_none(),
        exit_code: raw.exit_code,
        duration_ms: raw.duration_ms,
        error,
        planned,
        raw,
        conversation: None,
    };
    if capture_conversation {
        let converted = catch_unwind(AssertUnwindSafe(|| {
            adapter.to_conversation(&result.planned, &result.raw)
        }));
        let failure = match converted {
            Ok(Ok(conversation)) => {
                result.conversation = conversation;
                None
            }
            Ok(Err(e)) => Some(e.message),
            Err(payload) => Some(panic_message(payload.as_ref())),
        };
        if let Some(message) = failure {
            result.ok = false;
            result.error.get_or_insert_with(|| parser_failed(&message));
        }
    }
    result
}

/// A run that never started, for a step before the spawn that failed.
fn not_started(stderr: String) -> RawProcessOutput {
    RawProcessOutput {
        stderr,
        ..RawProcessOutput::default()
    }
}

/// The system temp folder, `/tmp` when `TMPDIR` is empty: `std::env::temp_dir`
/// returns the empty path then, which is the current folder, such as a pull
/// request's checkout.
fn temp_root() -> PathBuf {
    let dir = std::env::temp_dir();
    if dir.as_os_str().is_empty() {
        PathBuf::from("/tmp")
    } else {
        dir
    }
}

/// Restores project files in reverse order when dropped.
struct Restores(Vec<Restore>);

impl Drop for Restores {
    fn drop(&mut self) {
        while let Some(restore) = self.0.pop() {
            restore.release();
        }
    }
}

fn execute(
    planned: &PlannedCall,
    spec: &AgentCallSpec,
    max_output_bytes: Option<u64>,
    options: CallOptions<'_>,
) -> Result<RawProcessOutput, CallAgentError> {
    if let Some(file) = planned
        .temp_files
        .iter()
        .find(|f| !is_plain_file_name(&f.name))
    {
        return Err(CallAgentError::TempFileName(file.name.clone()));
    }
    // Dropped last, so the project files are put back after the temp
    // directory is gone, as in the TypeScript twin.
    let mut restores = Restores(Vec::new());
    let cwd: PathBuf = match &planned.cwd {
        Some(cwd) => cwd.clone(),
        None => std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
    };
    for edit in planned.project_files.iter().flatten() {
        match apply_project_file(&cwd, edit) {
            Ok(restore) => restores.0.push(restore),
            Err(message) => return Ok(not_started(message)),
        }
    }

    let temp_dir = if planned.temp_files.is_empty() {
        None
    } else {
        let dir = tempfile::Builder::new()
            .prefix("agent-call-")
            .tempdir_in(temp_root())
            .map_err(CallAgentError::TempDir)?;
        for file in &planned.temp_files {
            std::fs::write(dir.path().join(&file.name), &file.content)
                .map_err(CallAgentError::TempDir)?;
        }
        Some(dir)
    };
    let dir_text = temp_dir
        .as_ref()
        .map(|d| d.path().to_string_lossy().into_owned());
    let resolve = |value: &str| match &dir_text {
        Some(dir) => value.replace(TMP_TOKEN, dir),
        None => value.to_string(),
    };

    let argv: Vec<String> = planned.argv.iter().map(|a| resolve(a)).collect();
    let env = child_env(std::env::vars_os(), spec, &planned.env, resolve, WINDOWS);
    if let Some(reason) =
        missing_path_reason(argv.first().map_or("", String::as_str), spec, &env, WINDOWS)
    {
        return Ok(not_started(reason));
    }

    let CallOptions {
        cancel,
        mut on_output,
        mut on_spawn,
        groups,
        runner,
        ..
    } = options;
    let started = Instant::now();
    let mut raw = spawn_collect(
        &argv,
        SpawnOptions {
            stdin: planned.stdin.clone(),
            cwd: planned.cwd.clone(),
            env,
            timeout: timeout_cap(spec.timeout_ms),
            cancel,
            max_output_bytes,
            on_output: on_output.as_mut().map(|f| f.as_mut() as _),
            on_spawn: on_spawn.as_mut().map(|f| f.as_mut() as _),
            groups: groups.unwrap_or_default(),
            runner,
        },
    );
    raw.duration_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);

    if let Some(dir) = &temp_dir {
        raw.files = read_back(planned, dir.path());
    }
    Ok(raw)
}

fn read_back(planned: &PlannedCall, dir: &Path) -> Option<IndexMap<String, String>> {
    let files: IndexMap<String, String> = planned
        .temp_files
        .iter()
        .filter(|file| file.read_back)
        // The CLI may not have written it, for example when it failed early.
        .filter_map(|file| {
            let bytes = std::fs::read(dir.join(&file.name)).ok()?;
            Some((
                file.name.clone(),
                String::from_utf8_lossy(&bytes).into_owned(),
            ))
        })
        .collect();
    (!files.is_empty()).then_some(files)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timeout_cap_reads_zero_as_none() {
        assert_eq!(timeout_cap(None), None);
        assert_eq!(timeout_cap(Some(0)), None);
        assert_eq!(timeout_cap(Some(5)), Some(Duration::from_millis(5)));
        assert_eq!(
            timeout_cap(Some(u64::MAX)),
            Some(Duration::from_millis(MAX_TIMER_MS))
        );
    }

    #[test]
    fn plain_file_names() {
        assert!(is_plain_file_name("schema.json"));
        for bad in ["", "a/b", "a\\b", "..", "x..y"] {
            assert!(!is_plain_file_name(bad));
        }
    }
}
