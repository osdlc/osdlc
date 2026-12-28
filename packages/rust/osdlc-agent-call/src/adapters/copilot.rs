//! GitHub Copilot CLI (`copilot`).

use std::collections::HashMap;

use serde_json::Value;

use crate::adapters::claude::mcp_config;
use crate::adapters::shared::{
    CommandOptions, ModeEntry, PromptEmulation, apply_permission_mode, build_effective_prompt,
    command_methods, command_prefix, model_flag, note_dropped_tool_set, with_structured,
};
use crate::adapters::{AgentAdapter, ParseError, ParsedOutput, PlanError, RawProcessOutput};
use crate::conversation::{Conversation, ConversationMessage, Part, RawTranscript, Role, Usage};
use crate::js::{self, as_num, as_str, get, or, parse_json_lines, try_parse_json};
use crate::locked::refuse_locked;
use crate::plan::{PlannedCall, Support, TMP_TOKEN, TempFile, note};
use crate::spec::{AgentCallSpec, OutputFormat, PermissionMode};

const USAGE_FILE: &str = "usage.json";
const MCP_CONFIG_FILE: &str = "mcp.json";
const INSTRUCTIONS_FILE: &str = "agent-call.instructions.md";
const INSTRUCTIONS_ENV: &str = "COPILOT_CUSTOM_INSTRUCTIONS_DIRS";

/// Options for [`copilot_adapter`].
pub type CopilotAdapterOptions = CommandOptions;

/// The Copilot adapter. Build one with [`copilot_adapter`].
#[derive(Debug, Clone)]
pub struct CopilotAdapter {
    command: Vec<String>,
}

/// GitHub Copilot CLI (`copilot`). Runs headless when the prompt arrives on
/// piped stdin. `--output-format json` prints a JSONL event stream, used for
/// both json and stream-json requests. Its stream carries no token counts, so
/// usage is read back from `--usage-output-file`. Tool rules, effort, extra
/// directories, MCP servers and sessions have flags. `append_system_prompt`
/// goes in a custom-instructions file. The system prompt and output schema
/// are emulated.
pub fn copilot_adapter(options: CopilotAdapterOptions) -> CopilotAdapter {
    CopilotAdapter {
        command: command_prefix(&options, "copilot"),
    }
}

fn copilot_mode(mode: PermissionMode) -> Option<ModeEntry> {
    Some(match mode {
        PermissionMode::ReadOnly => ModeEntry {
            argv: &["--deny-tool=write"],
            support: Support::Approximated,
            detail: "read-only mapped to --deny-tool=write (shell commands copilot judges read-only still run; others are denied headless)",
        },
        PermissionMode::Edits => ModeEntry {
            argv: &["--allow-tool=write"],
            support: Support::Native,
            detail: "--allow-tool=write",
        },
        PermissionMode::FullAuto => ModeEntry {
            argv: &["--allow-all-tools"],
            support: Support::Approximated,
            detail: "full-auto mapped to --allow-all-tools (path checks keep files to the workspace; no OS sandbox)",
        },
        PermissionMode::Bypass => ModeEntry {
            argv: &["--allow-all"],
            support: Support::Native,
            detail: "--allow-all",
        },
        PermissionMode::Default => return None,
    })
}

#[allow(
    clippy::too_many_lines,
    reason = "one flag after another, as the TypeScript twin"
)]
fn plan_copilot(command: &[String], spec: &AgentCallSpec) -> PlannedCall {
    // `--output-format json` prints a JSONL event stream. It is used for both
    // "json" (the events are combined into one result) and "stream-json" (the
    // events are returned). Text needs `-s`, or the CLI appends a stats
    // footer to the answer.
    let format = spec.format().unwrap_or(OutputFormat::Json);
    let mut planned = PlannedCall::new("copilot", spec, format);
    let notes = &mut planned.notes;
    let temp_files = &mut planned.temp_files;
    let env = &mut planned.env;
    let mut argv = command.to_vec();

    if format == OutputFormat::Text {
        argv.push("-s".into());
    } else {
        argv.extend(["--output-format".into(), "json".into()]);
        if format == OutputFormat::Json {
            note(
                notes,
                "output.format",
                Support::Approximated,
                "copilot emits JSONL events; aggregated into a single result",
            );
        }
    }
    // The event stream drops assistant.usage, so token counts come from this
    // file in every format.
    argv.extend([
        "--usage-output-file".into(),
        format!("{TMP_TOKEN}/{USAGE_FILE}"),
    ]);
    temp_files.push(TempFile {
        name: USAGE_FILE.into(),
        content: String::new(),
        read_back: true,
    });

    if let Some(model) = &spec.model {
        argv.extend(model_flag(model));
    }

    if let Some(effort) = spec.effort {
        // copilot takes none, minimal and low..max, so every level passes through.
        argv.extend(["--reasoning-effort".into(), effort.as_str().into()]);
        note(notes, "effort", Support::Native, "--reasoning-effort");
    }

    if let Some(servers) = spec.servers() {
        // A file, not inline JSON: server `env` holds tokens, and argv is
        // readable by any local user.
        temp_files.push(TempFile {
            name: MCP_CONFIG_FILE.into(),
            content: mcp_config(servers),
            read_back: false,
        });
        argv.extend([
            "--additional-mcp-config".into(),
            format!("@{TMP_TOKEN}/{MCP_CONFIG_FILE}"),
        ]);
        note(
            notes,
            "mcp.servers",
            Support::Native,
            "--additional-mcp-config",
        );
        if spec.mcp_strict() {
            argv.push("--disable-builtin-mcps".into());
            note(
                notes,
                "mcp.strict",
                Support::Approximated,
                "--disable-builtin-mcps (servers in ~/.copilot/mcp-config.json still load)",
            );
        }
    }

    if let Some(plugins) = &spec.plugins {
        for dir in &plugins.dirs {
            argv.extend(["--plugin-dir".into(), dir.clone()]);
        }
        if plugins.disable.is_empty() {
            note(notes, "plugins", Support::Native, "--plugin-dir");
        } else {
            note(
                notes,
                "plugins",
                Support::Approximated,
                "--plugin-dir; copilot has no flag to disable an installed plugin",
            );
        }
    }

    if let Some(append) = &spec.append_system_prompt {
        // copilot loads `*.instructions.md` from each directory in this env
        // var into the system prompt, after its own sections.
        temp_files.push(TempFile {
            name: INSTRUCTIONS_FILE.into(),
            content: format!("{append}\n"),
            read_back: false,
        });
        let value = match env.get(INSTRUCTIONS_ENV) {
            None => TMP_TOKEN.to_string(),
            Some(extra) => format!("{TMP_TOKEN},{extra}"),
        };
        env.insert(INSTRUCTIONS_ENV.into(), value);
        note(
            notes,
            "appendSystemPrompt",
            Support::Approximated,
            format!(
                "written to a custom-instructions file loaded via {INSTRUCTIONS_ENV} (appended to the system prompt; replaces a {INSTRUCTIONS_ENV} from the parent environment, so pass that in spec.env to keep it)"
            ),
        );
    }

    note_dropped_tool_set(
        notes,
        spec.tool_set(),
        "copilot has no flag for an exact tool set; allowTools and denyTools are the closest",
    );
    apply_permission_mode(&mut argv, notes, spec.mode(), copilot_mode);
    // One `--flag=pattern` per pattern. Both flags take several values, so a
    // bare value list would also consume the arguments after it.
    for tool in spec.allow_tools() {
        argv.push(format!("--allow-tool={tool}"));
    }
    if !spec.allow_tools().is_empty() {
        note(
            notes,
            "permissions.allowTools",
            Support::Native,
            "--allow-tool",
        );
    }
    for tool in spec.deny_tools() {
        argv.push(format!("--deny-tool={tool}"));
    }
    if !spec.deny_tools().is_empty() {
        note(
            notes,
            "permissions.denyTools",
            Support::Native,
            "--deny-tool",
        );
    }

    for dir in spec.dirs() {
        argv.extend(["--add-dir".into(), dir.clone()]);
    }
    if !spec.dirs().is_empty() {
        note(notes, "context.dirs", Support::Native, "--add-dir");
    }

    if let Some(resume) = spec.resume() {
        // `--resume` takes an optional value. The `=` form keeps the id attached to it.
        argv.push(format!("--resume={resume}"));
        note(notes, "session.resume", Support::Native, "--resume=<id>");
    } else if spec.continue_last() {
        argv.push("--continue".into());
        note(notes, "session.continueLast", Support::Native, "--continue");
    }
    if let Some(id) = spec.session_id() {
        argv.push(format!("--session-id={id}"));
        note(
            notes,
            "session.id",
            Support::Native,
            "--session-id (a UUID; an id that already exists resumes that session)",
        );
    }
    if spec.no_persist() {
        note(
            notes,
            "session.persist",
            Support::Dropped,
            "copilot always records sessions under ~/.copilot/session-state",
        );
    }
    if spec.budget_usd.is_some() {
        note(
            notes,
            "budgetUsd",
            Support::Dropped,
            "copilot caps AI credits (--max-ai-credits), not dollars",
        );
    }
    if spec.max_turns().is_some() {
        note(
            notes,
            "limits.maxTurns",
            Support::Dropped,
            "copilot has no turn limit flag",
        );
    }

    argv.extend(spec.extra_args().iter().cloned());

    // `@path` is not expanded in prompt mode, and --attachment takes only
    // images and documents, so files are listed in the preamble.
    let stdin = build_effective_prompt(
        spec,
        PromptEmulation {
            append_system_native: true,
            ..PromptEmulation::default()
        },
        notes,
    );

    planned.argv = argv;
    planned.stdin = Some(stdin);
    planned
}

fn parse_copilot(planned: &PlannedCall, raw: &RawProcessOutput) -> ParsedOutput {
    let usage_text = raw
        .files
        .as_ref()
        .and_then(|f| f.get(USAGE_FILE))
        .map_or("", String::as_str);
    let usage_file = try_parse_json(usage_text);
    let usage = copilot_usage(usage_file.as_ref());
    let file_model = as_str(get(usage_file.as_ref(), &["currentModel"])).map(str::to_string);

    if planned.output_format == OutputFormat::Text {
        return with_structured(
            planned,
            ParsedOutput {
                text: js::trim(&raw.stdout).to_string(),
                usage,
                model: file_model,
                ..ParsedOutput::default()
            },
        );
    }

    let events = parse_json_lines(&raw.stdout);
    let mut text = String::new();
    let mut model: Option<String> = None;
    let mut session_id: Option<String> = None;
    let mut error_detail: Option<String> = None;
    let mut result: Option<&Value> = None;

    for event in &events {
        let e = Some(event);
        match as_str(get(e, &["type"])) {
            Some("session.start") => {
                session_id = as_str(get(e, &["data", "sessionId"]))
                    .map(str::to_string)
                    .or(session_id);
            }
            Some("assistant.message") => {
                // Sub-agent messages carry parentToolCallId. The answer is the main agent's.
                if get(e, &["data", "parentToolCallId"]).is_some() {
                    continue;
                }
                model = as_str(get(e, &["data", "model"]))
                    .map(str::to_string)
                    .or(model);
                if let Some(content) = as_str(get(e, &["data", "content"]))
                    && !content.is_empty()
                {
                    text = content.to_string();
                }
            }
            Some("session.error") => {
                error_detail = Some(
                    as_str(get(e, &["data", "message"]))
                        .unwrap_or("copilot reported an error")
                        .to_string(),
                );
            }
            Some("result") => result = Some(event),
            _ => {}
        }
    }

    let exit_code = as_num(get(result, &["exitCode"]));
    let blocker = if js::is_str(get(result, &["outcome"]), "blocked") {
        get(result, &["blocker"])
    } else {
        None
    };
    let mut parsed = ParsedOutput {
        text: js::trim(&text).to_string(),
        session_id: as_str(get(result, &["sessionId"]))
            .map(str::to_string)
            .or(session_id),
        model: model.or(file_model),
        usage,
        ..ParsedOutput::default()
    };
    if result.is_none() {
        parsed.is_error = Some(true);
        parsed.error_detail = Some(
            error_detail
                .unwrap_or_else(|| "copilot --output-format json produced no result event".into()),
        );
    } else if error_detail.is_some() || exit_code.is_some_and(|c| c != 0.0) || blocker.is_some() {
        parsed.is_error = Some(true);
        parsed.error_detail = Some(error_detail.unwrap_or_else(|| match blocker {
            Some(blocker) => format!(
                "copilot was blocked: {}",
                as_str(Some(blocker)).map_or_else(|| js::stringify(blocker), str::to_string)
            ),
            None => format!(
                "copilot finished with exit code {}",
                exit_code.map_or_else(|| "undefined".into(), js::js_number)
            ),
        }));
    } else {
        parsed.is_error = Some(false);
    }
    parsed.events = Some(events);
    with_structured(planned, parsed)
}

/// The `--usage-output-file` report: per-model counts under `modelMetrics`,
/// summed here. Its `cost` and `totalNanoAiu` are request multipliers and AI
/// credits, not dollars, so no `cost_usd` is derived.
fn copilot_usage(report: Option<&Value>) -> Option<Usage> {
    let metrics = get(report, &["modelMetrics"]);
    let entries: Vec<&Value> = match metrics {
        Some(Value::Object(map)) => js::entries(map).into_iter().map(|(_, v)| v).collect(),
        Some(Value::Array(items)) => items.iter().collect(),
        _ => return None,
    };
    let mut totals = Usage::default();
    let mut any = false;
    let mut add = |slot: &mut Option<f64>, value: Option<&Value>| {
        if let Some(n) = as_num(value) {
            *slot = Some(slot.unwrap_or(0.0) + n);
            any = true;
        }
    };
    for entry in entries {
        let entry = Some(entry);
        add(
            &mut totals.input_tokens,
            get(entry, &["usage", "inputTokens"]),
        );
        add(
            &mut totals.output_tokens,
            get(entry, &["usage", "outputTokens"]),
        );
        add(
            &mut totals.cache_read_tokens,
            get(entry, &["usage", "cacheReadTokens"]),
        );
        add(
            &mut totals.cache_write_tokens,
            get(entry, &["usage", "cacheWriteTokens"]),
        );
    }
    any.then_some(totals)
}

fn copilot_conversation(planned: &PlannedCall, raw: &RawProcessOutput) -> Conversation {
    let parsed = parse_copilot(planned, raw);
    let mut messages = vec![ConversationMessage::new(
        Role::User,
        vec![Part::text(planned.stdin.clone().unwrap_or_default())],
    )];
    let mut tool_names: HashMap<String, String> = HashMap::new();

    for event in parsed.events.as_deref().unwrap_or_default() {
        let e = Some(event);
        let kind = as_str(get(e, &["type"]));
        let data = get(e, &["data"]);
        // Sub-agent events (parentToolCallId) stay in raw. Only the main
        // thread is converted.
        if get(data, &["parentToolCallId"]).is_some() {
            continue;
        }
        let timestamp = as_str(get(e, &["timestamp"])).map(str::to_string);

        match kind {
            Some("assistant.reasoning") => {
                if let Some(text) = as_str(get(data, &["content"]))
                    && !text.is_empty()
                {
                    let mut message =
                        ConversationMessage::new(Role::Assistant, vec![Part::reasoning(text)]);
                    message.timestamp = timestamp;
                    messages.push(message);
                }
            }
            Some("assistant.message") => {
                let mut parts = Vec::new();
                if let Some(content) = as_str(get(data, &["content"]))
                    && !content.is_empty()
                {
                    parts.push(Part::text(content));
                }
                for request in js::items(get(data, &["toolRequests"])) {
                    let request = Some(request);
                    let call_id = as_str(get(request, &["toolCallId"]));
                    let name = as_str(get(request, &["name"])).unwrap_or("unknown");
                    if let Some(id) = call_id {
                        tool_names.insert(id.to_string(), name.to_string());
                    }
                    parts.push(Part::ToolCall {
                        call_id: call_id.map(str::to_string),
                        name: name.to_string(),
                        input: get(request, &["arguments"]).cloned(),
                    });
                }
                if !parts.is_empty() {
                    let mut message = ConversationMessage::new(Role::Assistant, parts);
                    message.timestamp = timestamp;
                    messages.push(message);
                }
            }
            Some("tool.execution_complete") => {
                let call_id = as_str(get(data, &["toolCallId"]));
                let success = js::is_true(get(data, &["success"]));
                let output = if success {
                    or(get(data, &["result", "content"]), get(data, &["result"]))
                } else {
                    or(get(data, &["error", "message"]), get(data, &["error"]))
                };
                let mut message = ConversationMessage::new(
                    Role::Tool,
                    vec![Part::ToolResult {
                        call_id: call_id.map(str::to_string),
                        name: call_id.and_then(|id| tool_names.get(id).cloned()),
                        output: output.cloned(),
                        is_error: Some(!success),
                    }],
                );
                message.timestamp = timestamp;
                messages.push(message);
            }
            _ => {}
        }
    }

    // No events (text format): still record the final answer.
    if messages.len() == 1 && !parsed.text.is_empty() {
        messages.push(ConversationMessage::new(
            Role::Assistant,
            vec![Part::text(parsed.text.clone())],
        ));
    }

    let data = match parsed.events {
        Some(events) if !events.is_empty() => Value::Array(events),
        _ => Value::String(raw.stdout.clone()),
    };
    let mut conversation = Conversation::new(
        "copilot",
        messages,
        RawTranscript {
            format: "copilot/jsonl".into(),
            data,
        },
    );
    conversation.model = parsed.model;
    conversation.session_id = parsed.session_id;
    conversation.usage = parsed.usage;
    conversation.stop_reason = (parsed.is_error == Some(true)).then(|| "error".into());
    conversation
}

impl AgentAdapter for CopilotAdapter {
    command_methods!("copilot");

    fn plan(&self, spec: &AgentCallSpec) -> Result<PlannedCall, PlanError> {
        refuse_locked("copilot", spec)?;
        Ok(plan_copilot(&self.command, spec))
    }

    fn parse_result(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<ParsedOutput, ParseError> {
        Ok(parse_copilot(planned, raw))
    }

    fn to_conversation(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<Option<Conversation>, ParseError> {
        Ok(Some(copilot_conversation(planned, raw)))
    }
}
