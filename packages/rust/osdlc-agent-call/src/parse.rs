//! Parsing a CLI's output for a caller that spawned the process itself.

use std::panic::{AssertUnwindSafe, catch_unwind};

use serde_json::{Map, Value};

use crate::adapters::{ParsedOutput, RawProcessOutput};
use crate::failure::AgentRef;
use crate::js;
use crate::plan::PlannedCall;
use crate::spec::{AgentCallSpec, OutputFormat, OutputSpec};

/// What [`parse_output`] reads beyond stdout and the format.
#[derive(Debug, Clone, PartialEq)]
pub struct ParseOptions {
    /// The run's stderr. Default: empty.
    pub stderr: String,
    /// The run's exit code; `None` for a run that did not exit on its own.
    /// Default: `Some(0)`.
    pub exit_code: Option<i32>,
    /// The JSON Schema the call asked for, as `spec.output.schema` does: it
    /// marks that a structured answer was requested.
    pub schema: Option<Map<String, Value>>,
}

impl Default for ParseOptions {
    fn default() -> Self {
        Self {
            stderr: String::new(),
            exit_code: Some(0),
            schema: None,
        }
    }
}

/// Parses a CLI's output into the fields [`call_agent`](crate::call_agent)
/// returns, for a caller that spawned the process itself. `format` is the
/// `--output-format` (or `--json`) the CLI was asked for: the format the
/// adapter's `plan` would have chosen.
///
/// It does the work of [`AgentAdapter::parse_result`](crate::AgentAdapter::parse_result)
/// without a [`PlannedCall`], and where the output carries a `modelUsage` map
/// (claude's json envelope) it also fills `model` with the model that used
/// the most tokens.
///
/// Never fails. Empty or malformed output, or an unknown agent name, gives
/// an output with empty `text` and every other field `None`; an adapter that
/// reads the output but finds no result sets `is_error`. A `codex` text run
/// reads its answer from a file the runner arranges, so `text` is stdout.
/// Call `parse_result` directly if you need that.
///
/// Experimental.
pub fn parse_output<'a>(
    agent: impl Into<AgentRef<'a>>,
    stdout: &str,
    format: OutputFormat,
    options: &ParseOptions,
) -> ParsedOutput {
    let parsed = agent.into().with(|adapter| {
        let spec = AgentCallSpec {
            output: Some(OutputSpec {
                format: Some(format),
                schema: options.schema.clone(),
            }),
            ..AgentCallSpec::new("")
        };
        let mut planned = PlannedCall::new(adapter.name(), &spec, format);
        planned.argv = vec![adapter.binary().to_string()];
        let raw = RawProcessOutput {
            stdout: stdout.to_string(),
            stderr: options.stderr.clone(),
            exit_code: options.exit_code,
            ..RawProcessOutput::default()
        };
        // An adapter's parser must not take the caller down: a panic reads
        // as malformed output, as a throw does in the TypeScript twin.
        let mut parsed = catch_unwind(AssertUnwindSafe(|| adapter.parse_result(&planned, &raw)))
            .ok()?
            .ok()?;
        if parsed.model.is_none() && format == OutputFormat::Json {
            let envelope = js::try_parse_json(stdout);
            if let Some(model) = dominant_model(js::get(envelope.as_ref(), &["modelUsage"])) {
                parsed.model = Some(model);
            }
        }
        Some(parsed)
    });
    parsed.unwrap_or_else(|| ParsedOutput::text(""))
}

/// The model with the most tokens in claude's `modelUsage` map. A run can
/// span several models (a small model for side calls), and the one that did
/// most of the work is the run's model.
fn dominant_model(model_usage: js::Js<'_>) -> Option<String> {
    let map = model_usage?.as_object()?;
    let mut best: Option<(&String, f64)> = None;
    for (model, usage) in js::entries(map) {
        let tokens: f64 = [
            "inputTokens",
            "outputTokens",
            "cacheReadInputTokens",
            "cacheCreationInputTokens",
        ]
        .iter()
        .map(|key| js::as_num(js::get(Some(usage), &[key])).unwrap_or(0.0))
        .sum();
        if best.is_none_or(|(_, most)| tokens > most) {
            best = Some((model, tokens));
        }
    }
    best.map(|(model, _)| model.clone())
}
