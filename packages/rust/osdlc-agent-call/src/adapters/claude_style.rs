//! The output shape of Claude Code's `--output-format json|stream-json`,
//! which other CLIs copy: a `result` envelope with `result`, `subtype`,
//! `is_error`, `session_id` and `usage`, and a stream of `assistant` and
//! `user` events whose `message.content` holds Anthropic content blocks.
//! claude and qwen print it. droid's json envelope and cursor's json and
//! stream envelopes do too, cursor with its own usage names. This module is
//! the one parser for it.

use serde_json::Value;

use crate::adapters::shared::with_structured;
use crate::adapters::{ParsedOutput, RawProcessOutput};
use crate::conversation::{Conversation, ConversationMessage, Part, RawTranscript, Role, Usage};
use crate::js::{self, as_num, as_str, get, items, or, parse_json_lines, try_parse_json};
use crate::plan::PlannedCall;
use crate::spec::OutputFormat;

/// Parses claude-style output for any of the three formats. `label` names
/// the CLI in error details, such as `qwen --output-format`. The `json`
/// format may be one envelope or an array of events whose last `result` is
/// the envelope (qwen prints the whole run as an array).
pub(crate) fn parse_claude_style(
    planned: &PlannedCall,
    raw: &RawProcessOutput,
    label: &str,
) -> ParsedOutput {
    if planned.output_format == OutputFormat::Text {
        return with_structured(planned, ParsedOutput::text(js::trim(&raw.stdout)));
    }

    if planned.output_format == OutputFormat::StreamJson {
        let events = parse_json_lines(&raw.stdout);
        let Some(result) = last_result(&events) else {
            // The stream ended without its final envelope (a crash, a kill,
            // or truncated output). The events are still returned so callers
            // can read them, and the exit code and stderr stay on the result.
            return ParsedOutput {
                is_error: Some(true),
                error_detail: Some(format!("{label} stream-json produced no result event")),
                events: Some(events),
                ..ParsedOutput::default()
            };
        };
        let mut parsed = claude_style_fields(Some(result), planned);
        parsed.model = first_model(&events);
        parsed.events = Some(events);
        return parsed;
    }

    let envelope = try_parse_json(&raw.stdout);
    match &envelope {
        Some(Value::Array(events)) => {
            if let Some(result) = last_result(events) {
                let mut parsed = claude_style_fields(Some(result), planned);
                parsed.model = first_model(events);
                parsed.events = Some(events.clone());
                return parsed;
            }
        }
        Some(object @ Value::Object(_)) => return claude_style_fields(Some(object), planned),
        _ => {}
    }
    ParsedOutput {
        text: js::trim(&raw.stdout).to_string(),
        is_error: Some(true),
        error_detail: Some(format!("{label} json produced no parseable envelope")),
        ..ParsedOutput::default()
    }
}

/// The fields of one result envelope (the `json` envelope or the stream's
/// `result` event). qwen differs from claude in two places, read as
/// fallbacks: a failed run carries `error.message` instead of `result` text,
/// and the schema answer is at `structured_result`.
pub(crate) fn claude_style_fields(envelope: Option<&Value>, planned: &PlannedCall) -> ParsedOutput {
    let text = as_str(get(envelope, &["result"])).unwrap_or("").to_string();
    let subtype = as_str(get(envelope, &["subtype"]));
    let is_error = js::is_true(get(envelope, &["is_error"])) || subtype == Some("error");
    let error_message = as_str(get(envelope, &["error", "message"]));
    let error_detail = if is_error {
        [Some(text.as_str()), error_message, subtype]
            .into_iter()
            .flatten()
            .find(|s| !s.is_empty())
            .or(subtype)
            .map(str::to_string)
    } else {
        None
    };
    let mut parsed = ParsedOutput {
        session_id: as_str(get(envelope, &["session_id"])).map(str::to_string),
        cost_usd: as_num(get(envelope, &["total_cost_usd"])),
        usage: claude_style_usage(get(envelope, &["usage"])),
        stop_reason: subtype.map(str::to_string),
        is_error: Some(is_error),
        error_detail,
        text,
        ..ParsedOutput::default()
    };
    if planned.spec.schema().is_some() {
        parsed.structured = or(
            get(envelope, &["structured_output"]),
            get(envelope, &["structured_result"]),
        )
        .filter(|v| !v.is_null())
        .cloned()
        .or_else(|| try_parse_json(&parsed.text));
    }
    parsed
}

/// Anthropic-named usage counters, as claude, qwen and droid report them.
pub(crate) fn claude_style_usage(usage: Option<&Value>) -> Option<Usage> {
    if !js::is_object(usage) {
        return None;
    }
    Some(Usage {
        input_tokens: as_num(get(usage, &["input_tokens"])),
        output_tokens: as_num(get(usage, &["output_tokens"])),
        cache_read_tokens: as_num(get(usage, &["cache_read_input_tokens"])),
        cache_write_tokens: as_num(get(usage, &["cache_creation_input_tokens"])),
        total_tokens: None,
    })
}

/// The conversation of a claude-style run. With events (stream-json, or a
/// json array), each `assistant` and `user` event's content becomes a
/// message. Otherwise only the prompt and the final answer are known.
pub(crate) fn claude_style_conversation(
    agent: &str,
    planned: &PlannedCall,
    raw: &RawProcessOutput,
    parsed: ParsedOutput,
) -> Conversation {
    let prompt = planned
        .stdin
        .as_deref()
        .or(planned.prompt.as_deref())
        .unwrap_or("");
    let mut messages = vec![ConversationMessage::new(
        Role::User,
        vec![Part::text(prompt)],
    )];

    if let Some(events) = &parsed.events {
        for event in events {
            let event = Some(event);
            let kind = as_str(get(event, &["type"]));
            if kind != Some("assistant") && kind != Some("user") {
                continue;
            }
            // Sub-agent events stay in `raw`. The conversation is the main thread only.
            if js::defined(get(event, &["parent_tool_use_id"])).is_some() {
                continue;
            }
            let parts = anthropic_content_parts(get(event, &["message", "content"]));
            if !parts.is_empty() {
                let role = if kind == Some("assistant") {
                    Role::Assistant
                } else {
                    Role::Tool
                };
                messages.push(ConversationMessage::new(role, parts));
            }
        }
    } else if !parsed.text.is_empty() {
        messages.push(ConversationMessage::new(
            Role::Assistant,
            vec![Part::text(parsed.text.clone())],
        ));
    }

    let data = match parsed.events {
        Some(events) => Value::Array(events),
        None => try_parse_json(&raw.stdout)
            .filter(|v| !v.is_null())
            .unwrap_or_else(|| Value::String(raw.stdout.clone())),
    };
    let mut conversation = Conversation::new(
        agent,
        messages,
        RawTranscript {
            format: format!("{agent}/{}", planned.output_format.as_str()),
            data,
        },
    );
    conversation.model = parsed.model;
    conversation.session_id = parsed.session_id;
    conversation.usage = parsed.usage;
    conversation.cost_usd = parsed.cost_usd;
    conversation.stop_reason = parsed.stop_reason;
    conversation
}

/// Converts Anthropic message content blocks to normalized parts.
pub(crate) fn anthropic_content_parts(content: Option<&Value>) -> Vec<Part> {
    let mut parts = Vec::new();
    for block in items(content) {
        let block = Some(block);
        match as_str(get(block, &["type"])) {
            Some("text") => {
                if let Some(text) = as_str(get(block, &["text"]))
                    && !text.is_empty()
                {
                    parts.push(Part::text(text));
                }
            }
            Some("thinking") => {
                if let Some(text) = as_str(get(block, &["thinking"])) {
                    parts.push(Part::reasoning(text));
                }
            }
            Some("tool_use") => parts.push(Part::ToolCall {
                call_id: as_str(get(block, &["id"])).map(str::to_string),
                name: as_str(get(block, &["name"]))
                    .unwrap_or("unknown")
                    .to_string(),
                input: get(block, &["input"]).cloned(),
            }),
            Some("tool_result") => parts.push(Part::ToolResult {
                call_id: as_str(get(block, &["tool_use_id"])).map(str::to_string),
                name: None,
                output: get(block, &["content"]).cloned(),
                is_error: Some(js::is_true(get(block, &["is_error"]))),
            }),
            _ => {}
        }
    }
    parts
}

/// The last `result` event, the run's final envelope.
fn last_result(events: &[Value]) -> Option<&Value> {
    events
        .iter()
        .rev()
        .find(|e| js::is_str(get(Some(e), &["type"]), "result"))
}

/// The model the first event names, at `message.model` or `model` (an init
/// event).
fn first_model(events: &[Value]) -> Option<String> {
    events.iter().find_map(|event| {
        as_str(get(Some(event), &["message", "model"]))
            .or_else(|| as_str(get(Some(event), &["model"])))
            .map(str::to_string)
    })
}
