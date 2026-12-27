//! Cursor Agent CLI (`agent -p`).

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::adapters::claude::mcp_config;
use crate::adapters::claude_style::parse_claude_style;
use crate::adapters::cursor_permissions::cursor_permissions;
use crate::adapters::failure::classify_cursor;
use crate::adapters::shared::{
    CommandOptions, ModeEntry, PromptEmulation, apply_permission_mode, build_effective_prompt,
    command_methods, command_prefix, model_flag, note_dropped_tool_set,
};
use crate::adapters::{AgentAdapter, ParseError, ParsedOutput, PlanError, RawProcessOutput};
use crate::conversation::{Conversation, ConversationMessage, Part, RawTranscript, Role, Usage};
use crate::failure::{ClassifyOptions, FailureCause, FailureOutput};
use crate::js::{self, as_num, as_str, get, items, try_parse_json};
use crate::locked::refuse_locked;
use crate::plan::{PlannedCall, ProjectFileEdit, Support, TMP_TOKEN, TempFile, note};
use crate::spec::{AgentCallSpec, OutputFormat, PermissionMode};

/// Plugin manifest and MCP config written to the per-call temp dir, loaded
/// with `--plugin-dir`.
const PLUGIN_MANIFEST_FILE: &str = "plugin.json";
const MCP_CONFIG_FILE: &str = "mcp.json";
const PLUGIN_NAME: &str = "agent-call";
/// Project permission file, relative to the working directory.
const CLI_JSON: &str = ".cursor/cli.json";

/// Options for [`cursor_adapter`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CursorAdapterOptions {
    /// Binary to spawn. Default: `agent`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub binary: Option<String>,
    /// The command to run, as on [`CommandOptions::command`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<Vec<String>>,
    /// Pass `--trust`, which permanently marks the working directory (and
    /// each `context.dirs` entry) trusted under `~/.cursor/projects/`, for
    /// later interactive sessions too. Default: false, so a headless call in
    /// a workspace Cursor does not trust yet fails with the CLI's own error.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub trust_workspace: bool,
}

impl From<CommandOptions> for CursorAdapterOptions {
    fn from(options: CommandOptions) -> Self {
        Self {
            binary: options.binary,
            command: options.command,
            trust_workspace: false,
        }
    }
}

/// The Cursor adapter. Build one with [`cursor_adapter`].
#[derive(Debug, Clone)]
pub struct CursorAdapter {
    command: Vec<String>,
    trust: bool,
}

/// Cursor Agent CLI (`agent -p`). The install script links both `agent` and
/// the older `cursor-agent`; `--help` and the CLI's own errors name `agent`,
/// so that is the default. The prompt travels on stdin.
/// `--output-format text|json|stream-json` prints a claude-style result
/// envelope or event stream. A headless run in a workspace Cursor does not
/// trust exits 1 instead of asking; set `trust_workspace` to trust it, for
/// good, with `--trust`. Tool rules go in `.cursor/cli.json`, held for the
/// length of the call. The CLI has no effort, system-prompt or schema flag,
/// so system prompts and the schema are emulated.
pub fn cursor_adapter(options: CursorAdapterOptions) -> CursorAdapter {
    CursorAdapter {
        command: command_prefix(
            &CommandOptions {
                binary: options.binary,
                command: options.command,
            },
            "agent",
        ),
        trust: options.trust_workspace,
    }
}

/// Keeps the file's `permissions.deny` and adds the call's; the call's
/// `allow` replaces the file's.
fn merge_permissions(existing: Option<&Value>, value: &Value) -> Value {
    let Some(Value::Object(existing)) = existing else {
        return value.clone();
    };
    let old_deny = js::items(existing.get("deny"));
    let mine = match value {
        Value::Object(map) => map.clone(),
        _ => Map::new(),
    };
    let mut merged = existing.clone();
    for (key, item) in &mine {
        merged.insert(key.clone(), item.clone());
    }
    let mut deny: Vec<Value> = Vec::new();
    for item in old_deny.iter().chain(js::items(mine.get("deny"))) {
        // A `Set` keeps one of each primitive; objects are each their own.
        let seen = !matches!(item, Value::Object(_) | Value::Array(_)) && deny.contains(item);
        if !seen {
            deny.push(item.clone());
        }
    }
    merged.insert("deny".into(), Value::Array(deny));
    Value::Object(merged)
}

fn cursor_mode(mode: PermissionMode) -> Option<ModeEntry> {
    Some(match mode {
        PermissionMode::ReadOnly => ModeEntry {
            argv: &["--mode", "ask"],
            support: Support::Approximated,
            detail: "read-only mapped to --mode ask (Q&A mode; the backend withholds edit tools, the CLI itself does not block writes)",
        },
        PermissionMode::Edits => ModeEntry {
            argv: &[],
            support: Support::Native,
            detail: "no flag: print mode applies file writes and rejects shell commands",
        },
        PermissionMode::FullAuto => ModeEntry {
            argv: &["--sandbox", "enabled"],
            support: Support::Native,
            detail: "--sandbox enabled (commands auto-run in a workspace-write sandbox, no network)",
        },
        PermissionMode::Bypass => ModeEntry {
            argv: &["--force", "--sandbox", "disabled"],
            support: Support::Native,
            detail: "--force --sandbox disabled",
        },
        PermissionMode::Default => return None,
    })
}

#[allow(
    clippy::too_many_lines,
    reason = "one flag after another, as the TypeScript twin"
)]
fn plan_cursor(command: &[String], trust: bool, spec: &AgentCallSpec) -> PlannedCall {
    // Passed even for text, because the documented default has changed
    // between releases.
    let format = spec.format().unwrap_or(OutputFormat::Json);
    let mut planned = PlannedCall::new("cursor", spec, format);
    let notes = &mut planned.notes;
    let temp_files = &mut planned.temp_files;
    let mut project_files: Vec<ProjectFileEdit> = Vec::new();
    // --trust marks the workspace trusted (a lasting marker under
    // ~/.cursor/projects/) instead of exiting with "Workspace Trust
    // Required". It approves nothing else. Off by default, since the trust
    // outlives the call.
    let mut argv = command.to_vec();
    argv.push("-p".into());
    if trust {
        argv.push("--trust".into());
    }
    argv.extend(["--output-format".into(), format.as_str().into()]);

    if let Some(model) = &spec.model {
        argv.extend(model_flag(model));
    }

    if spec.effort.is_some() {
        note(
            notes,
            "effort",
            Support::Dropped,
            "cursor has no effort flag; parameterized models take it in the slug (--model 'name[effort=high]')",
        );
    }

    if let Some(servers) = spec.servers() {
        // MCP servers come from mcp.json files only. A plugin directory may
        // carry one, so the servers go in a session-only plugin in the temp
        // dir. Their `env` stays off argv, and plugin servers start without
        // --approve-mcps (which would also approve every project server).
        temp_files.push(TempFile {
            name: PLUGIN_MANIFEST_FILE.into(),
            content: js::stringify(&serde_json::json!({ "name": PLUGIN_NAME })),
            read_back: false,
        });
        temp_files.push(TempFile {
            name: MCP_CONFIG_FILE.into(),
            content: mcp_config(servers),
            read_back: false,
        });
        argv.extend(["--plugin-dir".into(), TMP_TOKEN.into()]);
        note(
            notes,
            "mcp.servers",
            Support::Approximated,
            "--plugin-dir with a temp plugin holding mcp.json; user and project mcp.json servers still load",
        );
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
                "--plugin-dir loads the dirs; cursor has no flag to disable an installed plugin",
            );
        }
    }

    note_dropped_tool_set(
        notes,
        spec.tool_set(),
        "cursor has no flag to limit the built-in tools",
    );
    // Observed headless postures: with no flag, file writes apply and shell
    // commands come back `rejected`. --sandbox enabled runs commands without
    // asking, in a workspace-write sandbox with no network. --force runs them
    // with no sandbox.
    apply_permission_mode(&mut argv, notes, spec.mode(), cursor_mode);
    // cursor has no tool-rule flag. Rules come from .cursor/cli.json in the
    // working directory, which the runner holds for the length of the call.
    if let Some(rules) = cursor_permissions(notes, spec.allow_tools(), spec.deny_tools()) {
        let value = serde_json::to_value(&rules).unwrap_or(Value::Null);
        let preview = js::stringify_pretty(&serde_json::json!({ "permissions": value })) + "\n";
        project_files.push(ProjectFileEdit {
            path: CLI_JSON.into(),
            key: "permissions".into(),
            value,
            merge: Some(merge_permissions),
            preview,
        });
    }

    for dir in spec.dirs() {
        argv.extend(["--add-dir".into(), dir.clone()]);
    }
    if !spec.dirs().is_empty() {
        note(notes, "context.dirs", Support::Native, "--add-dir");
    }

    if let Some(resume) = spec.resume() {
        // `--resume` takes an optional value. The `=` form keeps the id
        // attached to it. An unknown id is not an error: the CLI starts a new
        // chat under that id.
        argv.push(format!("--resume={resume}"));
        note(notes, "session.resume", Support::Native, "--resume=<id>");
    } else if spec.continue_last() {
        argv.push("--continue".into());
        note(notes, "session.continueLast", Support::Native, "--continue");
    }
    if let Some(id) = spec.session_id() {
        argv.extend(["--new-session-id".into(), id.into()]);
        note(
            notes,
            "session.id",
            Support::Approximated,
            "--new-session-id (hidden from --help; the CLI rejects an id that is not a UUIDv4)",
        );
    }
    if spec.no_persist() {
        note(
            notes,
            "session.persist",
            Support::Dropped,
            "cursor always writes chats under ~/.cursor",
        );
    }
    if spec.budget_usd.is_some() {
        note(
            notes,
            "budgetUsd",
            Support::Dropped,
            "cursor has no budget cap flag",
        );
    }
    if spec.max_turns().is_some() {
        note(
            notes,
            "limits.maxTurns",
            Support::Dropped,
            "cursor has no turn limit flag",
        );
    }

    argv.extend(spec.extra_args().iter().cloned());

    // No prompt argument, so the CLI reads the prompt from stdin (it trims
    // it). The CLI's --system-prompt is internal-only, so both system prompts
    // are emulated, as is the schema.
    let stdin = build_effective_prompt(spec, PromptEmulation::default(), notes);

    planned.argv = argv;
    planned.stdin = Some(stdin);
    if !project_files.is_empty() {
        planned.project_files = Some(project_files);
    }
    planned
}

fn parse_cursor(planned: &PlannedCall, raw: &RawProcessOutput) -> ParsedOutput {
    let mut parsed = parse_claude_style(planned, raw, "agent --output-format");
    if planned.output_format != OutputFormat::Text {
        let parsed_json;
        let envelope = if planned.output_format == OutputFormat::Json {
            parsed_json = try_parse_json(&raw.stdout);
            parsed_json.as_ref()
        } else {
            parsed
                .events
                .as_deref()
                .unwrap_or_default()
                .iter()
                .rev()
                .find(|e| js::is_str(get(Some(e), &["type"]), "result"))
        };
        parsed.usage = cursor_usage(get(envelope, &["usage"]));
    }
    // A failed run prints no result. The reason is on stderr (exit 1).
    if parsed.is_error == Some(true)
        && parsed.text.is_empty()
        && let Some(reason) = last_line(&raw.stderr)
    {
        parsed.error_detail = Some(reason.to_string());
    }
    parsed
}

fn last_line(text: &str) -> Option<&str> {
    text.split('\n').map(js::trim).rfind(|l| !l.is_empty())
}

/// cursor's usage is camelCase. Its `inputTokens` already has cache reads and
/// writes taken out, as claude's `input_tokens` does.
fn cursor_usage(usage: Option<&Value>) -> Option<Usage> {
    if !js::is_object(usage) {
        return None;
    }
    Some(Usage {
        input_tokens: as_num(get(usage, &["inputTokens"])),
        output_tokens: as_num(get(usage, &["outputTokens"])),
        cache_read_tokens: as_num(get(usage, &["cacheReadTokens"])),
        cache_write_tokens: as_num(get(usage, &["cacheWriteTokens"])),
        total_tokens: None,
    })
}

/// The stream's tool events carry the CLI's protobuf ToolCall as JSON: one
/// key such as `shellToolCall` or `editToolCall` holding `args` and, once
/// completed, `result` (`success`, or `rejected`, `spawnError`, ...).
pub(crate) fn tool_payload(event: Option<&Value>) -> (String, Option<&Value>) {
    let call = get(event, &["tool_call"]);
    let pairs: Vec<(String, &Value)> = match call {
        Some(Value::Object(map)) => js::entries(map)
            .into_iter()
            .map(|(k, v)| (k.clone(), v))
            .collect(),
        Some(Value::Array(items)) => items
            .iter()
            .enumerate()
            .map(|(i, v)| (i.to_string(), v))
            .collect(),
        _ => Vec::new(),
    };
    for (key, body) in pairs {
        if let Some(name) = key.strip_suffix("ToolCall") {
            return (name.to_string(), Some(body));
        }
    }
    ("unknown".into(), None)
}

fn cursor_conversation(planned: &PlannedCall, raw: &RawProcessOutput) -> Conversation {
    let parsed = parse_cursor(planned, raw);
    let mut messages = vec![ConversationMessage::new(
        Role::User,
        vec![Part::text(planned.stdin.clone().unwrap_or_default())],
    )];

    if planned.output_format == OutputFormat::StreamJson {
        let mut thinking = String::new();
        for event in parsed.events.as_deref().unwrap_or_default() {
            let e = Some(event);
            let kind = as_str(get(e, &["type"]));
            let subtype = as_str(get(e, &["subtype"]));
            match kind {
                Some("thinking") => {
                    // Deltas, then a `completed` marker that carries no text.
                    if subtype == Some("delta") {
                        thinking.push_str(as_str(get(e, &["text"])).unwrap_or(""));
                    } else if subtype == Some("completed") && !thinking.is_empty() {
                        messages.push(ConversationMessage::new(
                            Role::Assistant,
                            vec![Part::reasoning(std::mem::take(&mut thinking))],
                        ));
                    }
                }
                Some("assistant") => {
                    let parts: Vec<Part> = items(get(e, &["message", "content"]))
                        .iter()
                        .filter_map(|block| {
                            let block = Some(block);
                            let text = as_str(get(block, &["text"]))?;
                            (js::is_str(get(block, &["type"]), "text") && !text.is_empty())
                                .then(|| Part::text(text))
                        })
                        .collect();
                    if !parts.is_empty() {
                        messages.push(ConversationMessage::new(Role::Assistant, parts));
                    }
                }
                Some("tool_call") => {
                    let call_id = as_str(get(e, &["call_id"])).map(str::to_string);
                    let (name, body) = tool_payload(e);
                    if subtype == Some("started") {
                        messages.push(ConversationMessage::new(
                            Role::Assistant,
                            vec![Part::ToolCall {
                                call_id,
                                name,
                                input: get(body, &["args"]).cloned(),
                            }],
                        ));
                    } else if subtype == Some("completed") {
                        let output = get(body, &["result"]);
                        messages.push(ConversationMessage::new(
                            Role::Tool,
                            vec![Part::ToolResult {
                                call_id,
                                name: Some(name),
                                output: output.cloned(),
                                is_error: Some(
                                    output.is_some() && get(output, &["success"]).is_none(),
                                ),
                            }],
                        ));
                    }
                }
                // `user` repeats the prompt. System, retry and connection
                // events carry no message.
                _ => {}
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
        "cursor",
        messages,
        RawTranscript {
            format: format!("cursor/{}", planned.output_format.as_str()),
            data,
        },
    );
    conversation.model = parsed.model;
    conversation.session_id = parsed.session_id;
    conversation.usage = parsed.usage;
    conversation.stop_reason = if parsed.is_error == Some(true) {
        Some("error".into())
    } else {
        parsed.stop_reason
    };
    conversation
}

impl AgentAdapter for CursorAdapter {
    command_methods!("cursor");

    fn plan(&self, spec: &AgentCallSpec) -> Result<PlannedCall, PlanError> {
        refuse_locked("cursor", spec)?;
        Ok(plan_cursor(&self.command, self.trust, spec))
    }

    fn parse_result(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<ParsedOutput, ParseError> {
        Ok(parse_cursor(planned, raw))
    }

    fn to_conversation(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<Option<Conversation>, ParseError> {
        Ok(Some(cursor_conversation(planned, raw)))
    }

    fn classify_failure(
        &self,
        output: &FailureOutput<'_>,
        options: &ClassifyOptions,
    ) -> Option<FailureCause> {
        classify_cursor(output, options)
    }
}
