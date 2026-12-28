//! pi coding agent (`pi`).

use serde_json::Value;

use crate::adapters::shared::{
    CommandOptions, PromptEmulation, build_effective_prompt, command_methods, command_prefix,
    model_flag, note_dropped_tool_set, with_structured,
};
use crate::adapters::{AgentAdapter, ParseError, ParsedOutput, PlanError, RawProcessOutput};
use crate::conversation::{Conversation, ConversationMessage, Part, RawTranscript, Role, Usage};
use crate::js::{self, as_num, as_str, get, items, parse_json_lines};
use crate::locked::refuse_locked;
use crate::plan::{CapabilityNote, PlannedCall, Support, TMP_TOKEN, TempFile, note};
use crate::reset::iso_from_ms;
use crate::spec::{AgentCallSpec, OutputFormat, PermissionMode};

const SYSTEM_PROMPT_FILE: &str = "system-prompt.md";
const APPEND_SYSTEM_PROMPT_FILE: &str = "append-system-prompt.md";

/// pi's read-only built-in tools (`grep`, `find` and `ls` are off by default).
const READ_ONLY_TOOLS: [&str; 4] = ["read", "grep", "find", "ls"];
const EDIT_TOOLS: [&str; 6] = ["read", "grep", "find", "ls", "edit", "write"];
/// Every built-in but `powershell` (Windows only), as `+name` entries that
/// add to the default selection.
const ALL_TOOLS: [&str; 7] = ["+read", "+bash", "+edit", "+write", "+grep", "+find", "+ls"];

/// Options for [`pi_adapter`].
pub type PiAdapterOptions = CommandOptions;

/// The pi adapter. Build one with [`pi_adapter`].
#[derive(Debug, Clone)]
pub struct PiAdapter {
    command: Vec<String>,
}

/// pi coding agent (`pi`). Runs headless with `--mode json` (a JSONL event
/// stream, used for both json and stream-json) or `-p` for text. The prompt
/// travels on stdin. Effort (`--thinking`), both system prompts (read from
/// temp files), context files (`@path`), sessions and tool deny rules have
/// flags. pi never asks for approval: the permission posture is the set of
/// enabled tools.
pub fn pi_adapter(options: PiAdapterOptions) -> PiAdapter {
    PiAdapter {
        command: command_prefix(&options, "pi"),
    }
}

/// `--thinking <level>`: pi takes `off` through `max`. `none` is pi's `off`;
/// the rest pass through.
pub(crate) fn pi_thinking_argv(effort: &str) -> Vec<String> {
    vec![
        "--thinking".into(),
        if effort == "none" { "off" } else { effort }.into(),
    ]
}

fn plus(tools: &[String]) -> Vec<String> {
    tools
        .iter()
        .map(|t| {
            if t.starts_with('+') {
                t.clone()
            } else {
                format!("+{t}")
            }
        })
        .collect()
}

fn plain(tools: &[String]) -> Vec<String> {
    tools
        .iter()
        .map(|t| t.strip_prefix('+').unwrap_or(t).to_string())
        .collect()
}

fn tools_list(base: &[&str], extra: Vec<String>) -> String {
    base.iter()
        .map(|s| (*s).to_string())
        .chain(extra)
        .collect::<Vec<_>>()
        .join(",")
}

/// The `--tools` posture of a mode. pi's `--tools` takes one list, so
/// `allow_tools` merge into it: plain names form an allowlist, and `+name`
/// entries add to the default selection. pi rejects a list that mixes the
/// two, so each side is normalized.
fn apply_pi_mode(
    argv: &mut Vec<String>,
    notes: &mut Vec<CapabilityNote>,
    mode: Option<PermissionMode>,
    allow: &[String],
) {
    let Some(mode) = mode.filter(|m| *m != PermissionMode::Default) else {
        return;
    };
    let (list, support, detail) = match mode {
        PermissionMode::ReadOnly => (
            tools_list(&READ_ONLY_TOOLS, plain(allow)),
            Support::Approximated,
            format!(
                "read-only mapped to --tools {} (no bash, edit or write; MCP tools stay enabled)",
                READ_ONLY_TOOLS.join(",")
            ),
        ),
        PermissionMode::Edits => (
            tools_list(&EDIT_TOOLS, plain(allow)),
            Support::Approximated,
            format!(
                "edits mapped to --tools {} (no bash; MCP tools stay enabled)",
                EDIT_TOOLS.join(",")
            ),
        ),
        PermissionMode::FullAuto => (
            tools_list(&ALL_TOOLS, plus(allow)),
            Support::Approximated,
            format!(
                "full-auto mapped to --tools {} (pi never prompts and has no sandbox; commands are not scoped to the workspace)",
                ALL_TOOLS.join(",")
            ),
        ),
        _ => (
            tools_list(&ALL_TOOLS, plus(allow)),
            Support::Native,
            format!(
                "--tools {} (pi never prompts and has no sandbox)",
                ALL_TOOLS.join(",")
            ),
        ),
    };
    argv.extend(["--tools".into(), list]);
    note(notes, "permissions.mode", support, detail);
}

#[allow(
    clippy::too_many_lines,
    reason = "one flag after another, as the TypeScript twin"
)]
fn plan_pi(command: &[String], spec: &AgentCallSpec) -> PlannedCall {
    // `--mode json` runs once and exits. `-p` prints the final answer as text.
    let format = spec.format().unwrap_or(OutputFormat::Json);
    let mut planned = PlannedCall::new("pi", spec, format);
    let notes = &mut planned.notes;
    let temp_files = &mut planned.temp_files;
    let mut argv = command.to_vec();

    if format == OutputFormat::Text {
        argv.push("-p".into());
    } else {
        argv.extend(["--mode".into(), "json".into()]);
        if format == OutputFormat::Json {
            note(
                notes,
                "output.format",
                Support::Approximated,
                "pi emits JSONL events; aggregated into a single result",
            );
        }
    }

    if let Some(model) = &spec.model {
        argv.extend(model_flag(model));
    }

    if let Some(effort) = spec.effort {
        // pi takes off|minimal|low|medium|high|xhigh|max. `none` is its
        // `off`, and the rest pass through.
        argv.extend(pi_thinking_argv(effort.as_str()));
        note(
            notes,
            "effort",
            Support::Native,
            "--thinking (pi clamps it to what the model supports)",
        );
    }

    // Both flags take a file path or literal text, and read the file when it
    // exists. A temp file keeps the prompt out of argv and avoids that guess.
    if let Some(system) = &spec.system_prompt {
        temp_files.push(TempFile {
            name: SYSTEM_PROMPT_FILE.into(),
            content: system.clone(),
            read_back: false,
        });
        argv.extend([
            "--system-prompt".into(),
            format!("{TMP_TOKEN}/{SYSTEM_PROMPT_FILE}"),
        ]);
        note(
            notes,
            "systemPrompt",
            Support::Native,
            "--system-prompt <temp file>",
        );
    }
    if let Some(append) = &spec.append_system_prompt {
        temp_files.push(TempFile {
            name: APPEND_SYSTEM_PROMPT_FILE.into(),
            content: append.clone(),
            read_back: false,
        });
        argv.extend([
            "--append-system-prompt".into(),
            format!("{TMP_TOKEN}/{APPEND_SYSTEM_PROMPT_FILE}"),
        ]);
        note(
            notes,
            "appendSystemPrompt",
            Support::Native,
            "--append-system-prompt <temp file>",
        );
    }

    if spec.servers().is_some() {
        note(
            notes,
            "mcp.servers",
            Support::Dropped,
            "pi takes MCP servers from mcp.json (agent dir, or a trusted project .pi/), not a flag",
        );
    }

    // pi has no approval prompt, so a posture is a tool selection.
    note_dropped_tool_set(
        notes,
        spec.tool_set(),
        "pi sets --tools from permissions.mode and allowTools; there is no separate exact-set field yet",
    );
    let allow = spec.allow_tools();
    apply_pi_mode(&mut argv, notes, spec.mode(), allow);
    if !allow.is_empty() {
        if spec.mode().is_none_or(|m| m == PermissionMode::Default) {
            argv.extend(["--tools".into(), plus(allow).join(",")]);
        }
        note(
            notes,
            "permissions.allowTools",
            Support::Approximated,
            "--tools: the named pi tools are enabled, and pi runs every enabled tool without asking",
        );
    }
    if !spec.deny_tools().is_empty() {
        argv.extend(["--exclude-tools".into(), spec.deny_tools().join(",")]);
        note(
            notes,
            "permissions.denyTools",
            Support::Native,
            "--exclude-tools (pi tool names or * patterns)",
        );
    }

    if !spec.dirs().is_empty() {
        note(
            notes,
            "context.dirs",
            Support::Dropped,
            "pi has no add-dir flag; its tools are not scoped to the working directory",
        );
    }

    let resuming = spec.resume().is_some() || spec.continue_last();
    if let Some(resume) = spec.resume() {
        argv.extend(["--session".into(), resume.into()]);
        note(notes, "session.resume", Support::Native, "--session");
    } else if spec.continue_last() {
        argv.push("--continue".into());
        note(notes, "session.continueLast", Support::Native, "--continue");
    }
    if let Some(id) = spec.session_id() {
        if resuming {
            note(
                notes,
                "session.id",
                Support::Dropped,
                "pi rejects --session-id with --session or --continue",
            );
        } else {
            argv.extend(["--session-id".into(), id.into()]);
            note(
                notes,
                "session.id",
                Support::Native,
                "--session-id (opens the session if that id exists)",
            );
        }
    }
    if spec.no_persist() {
        if resuming {
            note(
                notes,
                "session.persist",
                Support::Dropped,
                "--no-session would start a fresh session instead of resuming",
            );
        } else {
            argv.push("--no-session".into());
            note(notes, "session.persist", Support::Native, "--no-session");
        }
    }
    if spec.plugins.is_some() {
        note(
            notes,
            "plugins",
            Support::Dropped,
            "pi has no session-only plugin flag",
        );
    }
    if spec.budget_usd.is_some() {
        note(
            notes,
            "budgetUsd",
            Support::Dropped,
            "pi has no budget cap flag",
        );
    }

    // pi appends each `@path` file's text to the first prompt in a <file>
    // block (images attach). A missing file fails the run before the model
    // is called.
    for file in spec.files() {
        argv.push(format!("@{file}"));
    }
    if !spec.files().is_empty() {
        note(notes, "context.files", Support::Native, "@path arguments");
    }

    if spec.max_turns().is_some() {
        note(
            notes,
            "limits.maxTurns",
            Support::Dropped,
            "pi has no turn limit flag",
        );
    }

    argv.extend(spec.extra_args().iter().cloned());

    // Piped stdin becomes the first prompt (trimmed), so the prompt stays out
    // of argv. The schema has no flag and is emulated.
    let prompt = build_effective_prompt(
        spec,
        PromptEmulation {
            files_native: true,
            system_native: true,
            append_system_native: true,
            ..PromptEmulation::default()
        },
        notes,
    );

    planned.argv = argv;
    planned.stdin = Some(prompt);
    planned
}

fn parse_pi(planned: &PlannedCall, raw: &RawProcessOutput) -> ParsedOutput {
    if planned.output_format == OutputFormat::Text {
        return with_structured(planned, ParsedOutput::text(js::trim(&raw.stdout)));
    }

    let events = parse_json_lines(&raw.stdout);
    let mut session_id: Option<String> = None;
    let mut last: Option<&Value> = None;
    let mut text = String::new();
    let mut retry_error: Option<String> = None;
    let mut aborted = false;
    let mut cost_usd: Option<f64> = None;
    let mut usage = Usage::default();
    let mut saw_usage = false;

    for event in &events {
        let e = Some(event);
        let kind = as_str(get(e, &["type"]));
        if kind == Some("session") {
            session_id = as_str(get(e, &["id"])).map(str::to_string);
        } else if kind == Some("message_end")
            && js::is_str(get(e, &["message", "role"]), "assistant")
        {
            // Each assistant message carries the usage of its own model call,
            // so the run's usage is the sum over messages.
            let message = get(e, &["message"]);
            last = message;
            let message_text = assistant_text(message);
            if !message_text.is_empty() {
                text = message_text;
            }
            let message_usage = get(message, &["usage"]);
            if js::is_object(message_usage) {
                saw_usage = true;
                add_usage(&mut usage, message_usage);
                if let Some(cost) = as_num(get(message_usage, &["cost", "total"])) {
                    cost_usd = Some(cost_usd.unwrap_or(0.0) + cost);
                }
            }
        } else if kind == Some("auto_retry_end")
            && matches!(get(e, &["success"]), Some(Value::Bool(false)))
        {
            retry_error = Some(
                as_str(get(e, &["finalError"]))
                    .unwrap_or("pi gave up retrying")
                    .to_string(),
            );
        } else if kind == Some("agent_settled") && js::is_true(get(e, &["aborted"])) {
            aborted = true;
        }
    }

    // `--mode json` exits 0 when the provider fails. The error is the stop
    // reason of the last assistant message. Startup failures (unknown model,
    // missing @file) exit 1 with no events and the reason on stderr.
    let stop_reason = as_str(get(last, &["stopReason"])).map(str::to_string);
    let mut parsed = ParsedOutput {
        text,
        session_id,
        usage: saw_usage.then_some(usage),
        cost_usd,
        model: as_str(get(last, &["responseModel"]))
            .or_else(|| as_str(get(last, &["model"])))
            .map(str::to_string),
        stop_reason: stop_reason.clone(),
        is_error: Some(false),
        ..ParsedOutput::default()
    };
    let retry_failed = retry_error.as_deref().is_some_and(|e| !e.is_empty());
    if last.is_none() {
        parsed.is_error = Some(true);
        let stderr = js::trim(&raw.stderr);
        parsed.error_detail = Some(if stderr.is_empty() {
            "pi --mode json ended without an assistant message".into()
        } else {
            stderr.to_string()
        });
    } else if matches!(stop_reason.as_deref(), Some("error" | "aborted")) || aborted || retry_failed
    {
        parsed.is_error = Some(true);
        parsed.error_detail = Some(
            retry_error
                .or_else(|| as_str(get(last, &["errorMessage"])).map(str::to_string))
                .unwrap_or_else(|| {
                    format!(
                        "pi stopped with {}",
                        stop_reason.as_deref().unwrap_or("undefined")
                    )
                }),
        );
    }
    parsed.events = Some(events);
    with_structured(planned, parsed)
}

fn assistant_text(message: Option<&Value>) -> String {
    let content = get(message, &["content"]);
    if !matches!(content, Some(Value::Array(_))) {
        return String::new();
    }
    let joined: String = items(content)
        .iter()
        .filter(|block| js::is_str(get(Some(block), &["type"]), "text"))
        .map(|block| as_str(get(Some(block), &["text"])).unwrap_or(""))
        .collect();
    js::trim(&joined).to_string()
}

/// pi's `input` excludes cache reads, as claude's does. `reasoning` is
/// already counted in `output`.
fn add_usage(total: &mut Usage, usage: Option<&Value>) {
    let add = |slot: &mut Option<f64>, value: Option<&Value>| {
        if let Some(n) = as_num(value) {
            *slot = Some(slot.unwrap_or(0.0) + n);
        }
    };
    add(&mut total.input_tokens, get(usage, &["input"]));
    add(&mut total.output_tokens, get(usage, &["output"]));
    add(&mut total.cache_read_tokens, get(usage, &["cacheRead"]));
    add(&mut total.cache_write_tokens, get(usage, &["cacheWrite"]));
    add(&mut total.total_tokens, get(usage, &["totalTokens"]));
}

fn pi_conversation(
    planned: &PlannedCall,
    raw: &RawProcessOutput,
) -> Result<Conversation, ParseError> {
    let parsed = parse_pi(planned, raw);
    let mut messages: Vec<ConversationMessage> = Vec::new();

    // message_end holds the final copy of each message. The leading system
    // message (prompt sections and tool declarations) stays in `raw` only.
    for event in parsed.events.as_deref().unwrap_or_default() {
        let e = Some(event);
        if !js::is_str(get(e, &["type"]), "message_end") {
            continue;
        }
        let message = get(e, &["message"]);
        let role = as_str(get(message, &["role"]));
        let timestamp = match as_num(get(message, &["timestamp"])) {
            Some(ms) => Some(iso_from_ms(ms)?),
            None => None,
        };
        let content = get(message, &["content"]);
        let blocks = items(content);
        match role {
            Some("user") => {
                let text = match content {
                    Some(Value::String(s)) => s.clone(),
                    _ => blocks
                        .iter()
                        .map(|b| as_str(get(Some(b), &["text"])).unwrap_or(""))
                        .collect(),
                };
                let mut m = ConversationMessage::new(Role::User, vec![Part::text(text)]);
                m.timestamp = timestamp;
                messages.push(m);
            }
            Some("assistant") => {
                let mut parts = Vec::new();
                for block in blocks {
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
                            if let Some(text) = as_str(get(block, &["thinking"]))
                                && !text.is_empty()
                            {
                                parts.push(Part::reasoning(text));
                            }
                        }
                        Some("toolCall") => parts.push(Part::ToolCall {
                            call_id: as_str(get(block, &["id"])).map(str::to_string),
                            name: as_str(get(block, &["name"]))
                                .unwrap_or("unknown")
                                .to_string(),
                            input: get(block, &["arguments"]).cloned(),
                        }),
                        _ => {}
                    }
                }
                if !parts.is_empty() {
                    let mut m = ConversationMessage::new(Role::Assistant, parts);
                    m.timestamp = timestamp;
                    messages.push(m);
                }
            }
            Some("toolResult") => {
                let all_text = blocks
                    .iter()
                    .all(|b| js::is_str(get(Some(b), &["type"]), "text"));
                let output = if all_text {
                    Some(Value::String(
                        blocks
                            .iter()
                            .map(|b| as_str(get(Some(b), &["text"])).unwrap_or(""))
                            .collect(),
                    ))
                } else {
                    content.cloned()
                };
                let mut m = ConversationMessage::new(
                    Role::Tool,
                    vec![Part::ToolResult {
                        call_id: as_str(get(message, &["toolCallId"])).map(str::to_string),
                        name: as_str(get(message, &["toolName"])).map(str::to_string),
                        output,
                        is_error: Some(js::is_true(get(message, &["isError"]))),
                    }],
                );
                m.timestamp = timestamp;
                messages.push(m);
            }
            _ => {}
        }
    }

    // No events (text format, or a startup failure): still record the exchange.
    if messages.is_empty() {
        messages.push(ConversationMessage::new(
            Role::User,
            vec![Part::text(planned.stdin.clone().unwrap_or_default())],
        ));
        if !parsed.text.is_empty() {
            messages.push(ConversationMessage::new(
                Role::Assistant,
                vec![Part::text(parsed.text.clone())],
            ));
        }
    }

    let format = if planned.output_format == OutputFormat::Text {
        "pi/text"
    } else {
        "pi/jsonl"
    };
    let data = match parsed.events {
        Some(events) if !events.is_empty() => Value::Array(events),
        _ => Value::String(raw.stdout.clone()),
    };
    let mut conversation = Conversation::new(
        "pi",
        messages,
        RawTranscript {
            format: format.into(),
            data,
        },
    );
    conversation.model = parsed.model;
    conversation.session_id = parsed.session_id;
    conversation.usage = parsed.usage;
    conversation.cost_usd = parsed.cost_usd;
    conversation.stop_reason = if parsed.is_error == Some(true) {
        Some("error".into())
    } else {
        parsed.stop_reason
    };
    Ok(conversation)
}

impl AgentAdapter for PiAdapter {
    command_methods!("pi");

    fn plan(&self, spec: &AgentCallSpec) -> Result<PlannedCall, PlanError> {
        refuse_locked("pi", spec)?;
        Ok(plan_pi(&self.command, spec))
    }

    fn parse_result(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<ParsedOutput, ParseError> {
        Ok(parse_pi(planned, raw))
    }

    fn to_conversation(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<Option<Conversation>, ParseError> {
        pi_conversation(planned, raw).map(Some)
    }
}
