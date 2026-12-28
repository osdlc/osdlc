//! OpenAI Codex CLI (`codex exec`).

use serde_json::{Map, Value};

use crate::adapters::failure::classify_codex;
use crate::adapters::shared::{
    CommandOptions, ModeEntry, PromptEmulation, apply_permission_mode, build_effective_prompt,
    command_methods, command_prefix, model_flag, note_dropped_tool_set, with_structured,
};
use crate::adapters::{AgentAdapter, ParseError, ParsedOutput, PlanError, RawProcessOutput};
use crate::conversation::{Conversation, ConversationMessage, Part, RawTranscript, Role, Usage};
use crate::failure::{ClassifyOptions, FailureCause, FailureOutput};
use crate::js::{self, as_num, as_str, get, or, parse_json_lines};
use crate::locked::refuse_locked;
use crate::plan::{PlannedCall, Support, TMP_TOKEN, TempFile, note};
use crate::spec::{AgentCallSpec, OutputFormat, PermissionMode};

const LAST_MESSAGE_FILE: &str = "last-message.txt";
const SCHEMA_FILE: &str = "output-schema.json";

/// Options for [`codex_adapter`].
pub type CodexAdapterOptions = CommandOptions;

/// The Codex adapter. Build one with [`codex_adapter`].
#[derive(Debug, Clone)]
pub struct CodexAdapter {
    command: Vec<String>,
}

/// OpenAI Codex CLI (`codex exec`). Its sandbox modes map onto the
/// permission modes. Structured output uses `--output-schema`. Per-tool rules
/// cannot be expressed.
pub fn codex_adapter(options: CodexAdapterOptions) -> CodexAdapter {
    CodexAdapter {
        command: command_prefix(&options, "codex"),
    }
}

/// `-c model_reasoning_effort="<level>"`, quoted as codex's TOML override
/// expects. The level passes through as given.
pub(crate) fn codex_effort_argv(effort: &str) -> Vec<String> {
    vec!["-c".into(), format!("model_reasoning_effort=\"{effort}\"")]
}

fn codex_mode(mode: PermissionMode) -> Option<ModeEntry> {
    Some(match mode {
        PermissionMode::ReadOnly => ModeEntry {
            argv: &["--sandbox", "read-only"],
            support: Support::Native,
            detail: "--sandbox read-only",
        },
        PermissionMode::Edits => ModeEntry {
            argv: &["--sandbox", "workspace-write"],
            support: Support::Approximated,
            detail: "edits mapped to --sandbox workspace-write (also permits workspace commands)",
        },
        PermissionMode::FullAuto => ModeEntry {
            argv: &["--sandbox", "workspace-write"],
            support: Support::Native,
            detail: "--sandbox workspace-write",
        },
        PermissionMode::Bypass => ModeEntry {
            argv: &["--dangerously-bypass-approvals-and-sandbox"],
            support: Support::Native,
            detail: "--dangerously-bypass-approvals-and-sandbox",
        },
        PermissionMode::Default => return None,
    })
}

/// The servers as JSON, read in JavaScript's key order.
pub(crate) fn servers_value(
    servers: &indexmap::IndexMap<String, Map<String, Value>>,
) -> Map<String, Value> {
    match serde_json::to_value(servers) {
        Ok(Value::Object(map)) => map,
        _ => Map::new(),
    }
}

fn plan_codex(command: &[String], spec: &AgentCallSpec) -> PlannedCall {
    // `--json` prints a JSONL event stream. It is used for both "json" (the
    // events are combined into one result) and "stream-json" (the events are
    // returned).
    let format = spec.format().unwrap_or(OutputFormat::Json);
    let mut planned = PlannedCall::new("codex", spec, format);
    let notes = &mut planned.notes;
    let temp_files = &mut planned.temp_files;
    let mut argv = command.to_vec();
    argv.push("exec".into());

    let resuming = spec.resume().is_some() || spec.continue_last();
    if resuming {
        argv.push("resume".into());
        match spec.resume() {
            Some(id) => argv.push(id.into()),
            None => argv.push("--last".into()),
        }
        note(
            notes,
            if spec.resume().is_some() {
                "session.resume"
            } else {
                "session.continueLast"
            },
            Support::Native,
            "codex exec resume",
        );
    }
    if spec.session_id().is_some() {
        note(
            notes,
            "session.id",
            Support::Dropped,
            "codex assigns thread ids itself",
        );
    }
    if spec.no_persist() {
        argv.push("--ephemeral".into());
        note(notes, "session.persist", Support::Native, "--ephemeral");
    }

    if format == OutputFormat::Text {
        note(
            notes,
            "output.format",
            Support::Approximated,
            "codex text output interleaves progress logs; final answer read from --output-last-message",
        );
    } else {
        argv.push("--json".into());
        if format == OutputFormat::Json {
            note(
                notes,
                "output.format",
                Support::Approximated,
                "codex emits JSONL events; aggregated into a single result",
            );
        }
    }
    // Read the final answer from a file, whatever the format.
    argv.extend([
        "--output-last-message".into(),
        format!("{TMP_TOKEN}/{LAST_MESSAGE_FILE}"),
    ]);
    temp_files.push(TempFile {
        name: LAST_MESSAGE_FILE.into(),
        content: String::new(),
        read_back: true,
    });
    argv.extend(["--color".into(), "never".into()]);
    // A spec names a directory, not a git repository. Run outside a
    // repository too.
    argv.push("--skip-git-repo-check".into());

    if let Some(model) = &spec.model {
        argv.extend(model_flag(model));
    }

    if let Some(effort) = spec.effort {
        argv.extend(codex_effort_argv(effort.as_str()));
        note(
            notes,
            "effort",
            Support::Native,
            format!("model_reasoning_effort=\"{effort}\""),
        );
    }

    if let Some(servers) = spec.servers() {
        let servers = servers_value(servers);
        // codex splits an override's key at every `.`, quoted or not, and starts
        // only a server whose name is ASCII letters, digits, `-` and `_`, so any
        // other name cannot be passed.
        let (named, skipped): (Vec<_>, Vec<_>) = js::entries(&servers)
            .into_iter()
            .partition(|(name, _)| is_bare_key(name));
        for (name, server) in &named {
            let Value::Object(server) = server else {
                continue;
            };
            for (key, value) in js::entries(server) {
                if value.is_null() {
                    continue;
                }
                argv.extend([
                    "-c".into(),
                    format!("mcp_servers.{name}.{key}={}", to_toml(value)),
                ]);
            }
        }
        let mut detail: Vec<String> = Vec::new();
        if !named.is_empty() || skipped.is_empty() {
            detail.push("rendered as -c mcp_servers.* config overrides".into());
        }
        if !skipped.is_empty() {
            let names: Vec<&str> = skipped.iter().map(|(name, _)| name.as_str()).collect();
            detail.push(format!(
                "skipped (codex takes only ASCII letters, digits, - and _ in a server name): {}",
                names.join(", ")
            ));
        }
        note(
            notes,
            "mcp.servers",
            if named.is_empty() && !skipped.is_empty() {
                Support::Dropped
            } else {
                Support::Approximated
            },
            detail.join("; "),
        );
        if spec.mcp_strict() {
            note(
                notes,
                "mcp.strict",
                Support::Dropped,
                "codex has no ignore-other-servers flag; overrides merge with config.toml",
            );
        }
    }

    note_dropped_tool_set(
        notes,
        spec.tool_set(),
        "codex has no flag to limit the built-in tools; use permissions.mode",
    );
    apply_permission_mode(&mut argv, notes, spec.mode(), codex_mode);
    if !spec.allow_tools().is_empty() {
        note(
            notes,
            "permissions.allowTools",
            Support::Dropped,
            "codex has no per-tool allow rules; use permissions.mode",
        );
    }
    if !spec.deny_tools().is_empty() {
        note(
            notes,
            "permissions.denyTools",
            Support::Dropped,
            "codex has no per-tool deny rules; use permissions.mode",
        );
    }

    for dir in spec.dirs() {
        argv.extend(["--add-dir".into(), dir.clone()]);
    }
    if !spec.dirs().is_empty() {
        note(notes, "context.dirs", Support::Native, "--add-dir");
    }

    if let Some(schema) = spec.schema() {
        temp_files.push(TempFile {
            name: SCHEMA_FILE.into(),
            content: js::stringify_ser(schema),
            read_back: false,
        });
        argv.extend([
            "--output-schema".into(),
            format!("{TMP_TOKEN}/{SCHEMA_FILE}"),
        ]);
        note(notes, "output.schema", Support::Native, "--output-schema");
    }

    if spec.plugins.is_some() {
        note(
            notes,
            "plugins",
            Support::Dropped,
            "codex has no session-only plugin flag",
        );
    }
    if spec.budget_usd.is_some() {
        note(
            notes,
            "budgetUsd",
            Support::Dropped,
            "codex has no budget cap flag",
        );
    }
    if spec.max_turns().is_some() {
        note(
            notes,
            "limits.maxTurns",
            Support::Dropped,
            "codex has no turn limit flag",
        );
    }

    argv.extend(spec.extra_args().iter().cloned());

    let prompt = build_effective_prompt(
        spec,
        PromptEmulation {
            schema_native: true,
            ..PromptEmulation::default()
        },
        notes,
    );
    // `-` reads the prompt from stdin, which avoids argv length limits.
    argv.push("-".into());

    planned.argv = argv;
    planned.stdin = Some(prompt);
    planned
}

/// Whether `key` is a TOML bare key: ASCII letters, digits, `-` and `_`. codex
/// takes the same characters in an MCP server's name.
fn is_bare_key(key: &str) -> bool {
    !key.is_empty()
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

/// A key of a TOML inline table, quoted unless it is a bare key.
fn toml_key(key: &str) -> String {
    if is_bare_key(key) {
        key.to_string()
    } else {
        js::stringify(&Value::from(key))
    }
}

/// Renders a JSON value as a TOML literal for `-c key=value` overrides.
fn to_toml(value: &Value) -> String {
    match value {
        Value::String(_) | Value::Null => js::stringify(value),
        Value::Number(_) | Value::Bool(_) => js::js_string(Some(value)),
        Value::Array(items) => format!(
            "[{}]",
            items.iter().map(to_toml).collect::<Vec<_>>().join(", ")
        ),
        Value::Object(map) => format!(
            "{{{}}}",
            js::entries(map)
                .into_iter()
                .map(|(k, v)| format!("{} = {}", toml_key(k), to_toml(v)))
                .collect::<Vec<_>>()
                .join(", ")
        ),
    }
}

fn last_message(raw: &RawProcessOutput) -> Option<&str> {
    raw.files
        .as_ref()
        .and_then(|files| files.get(LAST_MESSAGE_FILE))
        .map(|text| js::trim(text))
}

fn item_type(item: Option<&Value>) -> Option<&str> {
    as_str(or(get(item, &["item_type"]), get(item, &["type"])))
}

fn parse_codex(planned: &PlannedCall, raw: &RawProcessOutput) -> ParsedOutput {
    let last = last_message(raw);

    if planned.output_format == OutputFormat::Text {
        let text = match last {
            Some(text) if !text.is_empty() => text,
            _ => js::trim(&raw.stdout),
        };
        return with_structured(planned, ParsedOutput::text(text));
    }

    let events = parse_json_lines(&raw.stdout);
    let mut text = last.unwrap_or("").to_string();
    let mut answered = last.is_some_and(|t| !t.is_empty());
    let mut session_id = None;
    let mut usage = None;
    let mut error_detail: Option<String> = None;
    let mut turn_failed = false;

    for event in &events {
        let event = Some(event);
        match as_str(get(event, &["type"])) {
            Some("thread.started") => {
                session_id = as_str(get(event, &["thread_id"])).map(str::to_string);
            }
            Some("turn.completed") => usage = codex_usage(get(event, &["usage"])),
            Some("turn.failed") => {
                turn_failed = true;
                error_detail = Some(
                    as_str(get(event, &["error", "message"]))
                        .map(str::to_string)
                        .or(error_detail)
                        .unwrap_or_else(|| "turn failed".into()),
                );
            }
            Some("item.completed") => {
                let item = get(event, &["item"]);
                match item_type(item) {
                    Some("agent_message") => {
                        if let Some(item_text) = as_str(get(item, &["text"])) {
                            text = item_text.to_string();
                            answered = true;
                        }
                    }
                    Some("error") => {
                        error_detail = as_str(get(item, &["message"])).map(str::to_string);
                    }
                    _ => {}
                }
            }
            Some("error") => {
                error_detail = Some(
                    as_str(get(event, &["message"]))
                        .unwrap_or("codex reported an error")
                        .to_string(),
                );
            }
            _ => {
                // Older event shape: {"id": ..., "msg": {"type": "agent_message", ...}}
                match as_str(get(event, &["msg", "type"])) {
                    Some("agent_message") => {
                        if let Some(legacy) = as_str(get(event, &["msg", "message"])) {
                            text = legacy.to_string();
                            answered = true;
                        }
                    }
                    Some("token_count") => {
                        usage = codex_usage(get(event, &["msg", "info", "total_token_usage"]))
                            .or(usage);
                    }
                    Some("error") => {
                        error_detail = as_str(get(event, &["msg", "message"])).map(str::to_string);
                    }
                    _ => {}
                }
            }
        }
    }

    // codex prints warning-level `error` items (such as config deprecations)
    // on runs that still answer. Fail only when the turn failed or no answer
    // came.
    let is_error = turn_failed || (error_detail.is_some() && !answered);
    with_structured(
        planned,
        ParsedOutput {
            text,
            session_id,
            usage,
            events: Some(events),
            is_error: Some(is_error),
            error_detail,
            ..ParsedOutput::default()
        },
    )
}

fn codex_usage(usage: Option<&Value>) -> Option<Usage> {
    if !js::is_object(usage) {
        return None;
    }
    Some(Usage {
        input_tokens: as_num(get(usage, &["input_tokens"])),
        output_tokens: as_num(get(usage, &["output_tokens"])),
        cache_read_tokens: as_num(get(usage, &["cached_input_tokens"])),
        ..Usage::default()
    })
}

/// An object of the defined values, as a JavaScript object literal whose
/// `undefined` members `JSON.stringify` leaves out.
pub(crate) fn object(fields: &[(&str, Option<&Value>)]) -> Value {
    Value::Object(
        fields
            .iter()
            .filter_map(|(k, v)| v.map(|v| ((*k).to_string(), v.clone())))
            .collect(),
    )
}

fn tool_call(call_id: Option<&str>, name: &str, input: Option<Value>) -> ConversationMessage {
    ConversationMessage::new(
        Role::Assistant,
        vec![Part::ToolCall {
            call_id: call_id.map(str::to_string),
            name: name.to_string(),
            input,
        }],
    )
}

fn codex_conversation(planned: &PlannedCall, raw: &RawProcessOutput) -> Conversation {
    let parsed = parse_codex(planned, raw);
    let mut messages = vec![ConversationMessage::new(
        Role::User,
        vec![Part::text(planned.stdin.clone().unwrap_or_default())],
    )];

    for event in parsed.events.as_deref().unwrap_or_default() {
        let event = Some(event);
        if !js::is_str(get(event, &["type"]), "item.completed") {
            continue;
        }
        let item = get(event, &["item"]);
        let id = as_str(get(item, &["id"]));
        match item_type(item) {
            Some("agent_message") => {
                if let Some(text) = as_str(get(item, &["text"])) {
                    messages.push(ConversationMessage::new(
                        Role::Assistant,
                        vec![Part::text(text)],
                    ));
                }
            }
            Some("reasoning") => {
                if let Some(text) = as_str(get(item, &["text"])) {
                    messages.push(ConversationMessage::new(
                        Role::Assistant,
                        vec![Part::reasoning(text)],
                    ));
                }
            }
            Some("command_execution") => {
                messages.push(tool_call(
                    id,
                    "shell",
                    Some(object(&[("command", get(item, &["command"]))])),
                ));
                messages.push(ConversationMessage::new(
                    Role::Tool,
                    vec![Part::ToolResult {
                        call_id: id.map(str::to_string),
                        name: Some("shell".into()),
                        output: Some(object(&[
                            ("output", get(item, &["aggregated_output"])),
                            ("exitCode", get(item, &["exit_code"])),
                        ])),
                        is_error: Some(as_num(get(item, &["exit_code"])) != Some(0.0)),
                    }],
                ));
            }
            Some("file_change") => messages.push(tool_call(
                id,
                "apply_patch",
                Some(object(&[("changes", get(item, &["changes"]))])),
            )),
            Some("mcp_tool_call") => messages.push(tool_call(
                id,
                as_str(get(item, &["tool"])).unwrap_or("mcp"),
                get(item, &["arguments"]).cloned(),
            )),
            Some("web_search") => messages.push(tool_call(
                id,
                "web_search",
                Some(object(&[("query", get(item, &["query"]))])),
            )),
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
        "codex",
        messages,
        RawTranscript {
            format: "codex/jsonl".into(),
            data,
        },
    );
    conversation.session_id = parsed.session_id;
    conversation.usage = parsed.usage;
    conversation.stop_reason = (parsed.is_error == Some(true)).then(|| "error".into());
    conversation
}

impl AgentAdapter for CodexAdapter {
    command_methods!("codex");

    fn plan(&self, spec: &AgentCallSpec) -> Result<PlannedCall, PlanError> {
        refuse_locked("codex", spec)?;
        Ok(plan_codex(&self.command, spec))
    }

    fn parse_result(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<ParsedOutput, ParseError> {
        Ok(parse_codex(planned, raw))
    }

    fn to_conversation(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<Option<Conversation>, ParseError> {
        Ok(Some(codex_conversation(planned, raw)))
    }

    fn classify_failure(
        &self,
        output: &FailureOutput<'_>,
        options: &ClassifyOptions,
    ) -> Option<FailureCause> {
        classify_codex(output, options)
    }
}
