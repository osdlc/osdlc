//! Factory Droid (`droid exec`).

use serde_json::Value;

use crate::adapters::claude_style::{
    claude_style_conversation, claude_style_usage, parse_claude_style,
};
use crate::adapters::shared::{
    CommandOptions, ModeEntry, PromptEmulation, apply_permission_mode, build_effective_prompt,
    command_methods, command_prefix, model_flag, note_dropped_tool_set, with_structured,
};
use crate::adapters::{AgentAdapter, ParseError, ParsedOutput, PlanError, RawProcessOutput};
use crate::conversation::{Conversation, ConversationMessage, Part, RawTranscript, Role};
use crate::js::{self, as_num, as_str, get, parse_json_lines};
use crate::locked::refuse_locked;
use crate::models::is_below_low;
use crate::plan::{PlannedCall, Support, TMP_TOKEN, TempFile, note};
use crate::reset::iso_from_ms;
use crate::spec::{AgentCallSpec, OutputFormat, PermissionMode};

const APPEND_SYSTEM_PROMPT_FILE: &str = "append-system-prompt.md";

/// Options for [`droid_adapter`].
pub type DroidAdapterOptions = CommandOptions;

/// The Droid adapter. Build one with [`droid_adapter`].
#[derive(Debug, Clone)]
pub struct DroidAdapter {
    command: Vec<String>,
}

/// Factory Droid (`droid exec`). The prompt travels on stdin. Runs are
/// read-only unless `--auto low|medium|high` or `--skip-permissions-unsafe`
/// is given, so the permission modes map onto those flags. Effort, appended
/// system prompts, session continuation (`-s`) and tool removal have flags.
/// The system prompt, context files and the output schema are emulated.
/// `--output-format json` prints a claude-style result envelope;
/// `stream-json` is droid's own event stream, ending with a `completion`
/// event.
pub fn droid_adapter(options: DroidAdapterOptions) -> DroidAdapter {
    DroidAdapter {
        command: command_prefix(&options, "droid"),
    }
}

fn droid_mode(mode: PermissionMode) -> Option<ModeEntry> {
    Some(match mode {
        PermissionMode::Edits => ModeEntry {
            argv: &["--auto", "low"],
            support: Support::Approximated,
            detail: "edits mapped to --auto low (file edits plus low-risk commands such as mkdir, mv, cp)",
        },
        PermissionMode::FullAuto => ModeEntry {
            argv: &["--auto", "medium"],
            support: Support::Approximated,
            detail: "full-auto mapped to --auto medium (builds, package installs, local git; no push or sudo; droid has no workspace sandbox)",
        },
        PermissionMode::Bypass => ModeEntry {
            argv: &["--skip-permissions-unsafe"],
            support: Support::Native,
            detail: "--skip-permissions-unsafe",
        },
        PermissionMode::ReadOnly | PermissionMode::Default => return None,
    })
}

#[allow(
    clippy::too_many_lines,
    reason = "one flag after another, as the TypeScript twin"
)]
fn plan_droid(command: &[String], spec: &AgentCallSpec) -> PlannedCall {
    // Default to json, whose envelope carries usage and the session id. The
    // CLI's own default is text, so `--output-format` is always passed.
    let format = spec.format().unwrap_or(OutputFormat::Json);
    let mut planned = PlannedCall::new("droid", spec, format);
    let notes = &mut planned.notes;
    let temp_files = &mut planned.temp_files;
    let mut argv = command.to_vec();
    argv.push("exec".into());
    argv.extend(["--output-format".into(), format.as_str().into()]);

    if let Some(model) = &spec.model {
        argv.extend(model_flag(model));
    }

    if let Some(effort) = spec.effort {
        // droid takes low..max. Each model accepts its own levels.
        if is_below_low(effort.as_str()) {
            argv.extend(["--reasoning-effort".into(), "low".into()]);
            note(
                notes,
                "effort",
                Support::Approximated,
                "--reasoning-effort low (droid has no level below low)",
            );
        } else {
            argv.extend(["--reasoning-effort".into(), effort.as_str().into()]);
            note(notes, "effort", Support::Native, "--reasoning-effort");
        }
    }

    if spec.servers().is_some() {
        // `--settings` overlays do not load mcpServers (checked on 0.244.0).
        note(
            notes,
            "mcp.servers",
            Support::Dropped,
            "droid takes MCP servers from ~/.factory/mcp.json or .factory/mcp.json, not a flag",
        );
    }

    if let Some(append) = &spec.append_system_prompt {
        // A file keeps the text out of the process list.
        temp_files.push(TempFile {
            name: APPEND_SYSTEM_PROMPT_FILE.into(),
            content: append.clone(),
            read_back: false,
        });
        argv.extend([
            "--append-system-prompt-file".into(),
            format!("{TMP_TOKEN}/{APPEND_SYSTEM_PROMPT_FILE}"),
        ]);
        note(
            notes,
            "appendSystemPrompt",
            Support::Native,
            "--append-system-prompt-file <temp file>",
        );
    }

    // Exec ignores the autonomy level in settings.json, so a run with no flag
    // is read-only. A command above the granted level ends the run with an
    // error instead of prompting. --auto and --skip-permissions-unsafe cannot
    // be combined, so only one is ever planned.
    note_dropped_tool_set(
        notes,
        spec.tool_set(),
        "droid has no exact tool set; --add-tools and --remove-tools only adjust the default set",
    );
    if spec.mode() == Some(PermissionMode::ReadOnly) {
        note(
            notes,
            "permissions.mode",
            Support::Native,
            "droid exec is read-only without --auto (file-mutating tools are withheld)",
        );
    }
    apply_permission_mode(&mut argv, notes, spec.mode(), droid_mode);
    if !spec.allow_tools().is_empty() {
        argv.extend(["--add-tools".into(), spec.allow_tools().join(",")]);
        note(
            notes,
            "permissions.allowTools",
            Support::Approximated,
            "--add-tools (droid tool ids such as Create or MCP:<server>, not patterns; enables the tool, shell commands stay gated by --auto)",
        );
    }
    if !spec.deny_tools().is_empty() {
        argv.extend(["--remove-tools".into(), spec.deny_tools().join(",")]);
        note(
            notes,
            "permissions.denyTools",
            Support::Approximated,
            "--remove-tools (droid tool ids, not patterns; an unknown id fails the run)",
        );
    }

    if !spec.dirs().is_empty() {
        note(
            notes,
            "context.dirs",
            Support::Dropped,
            "droid documents no extra-directory flag",
        );
    }

    if let Some(resume) = spec.resume() {
        argv.extend(["--session-id".into(), resume.into()]);
        note(notes, "session.resume", Support::Native, "--session-id");
    } else if let Some(id) = spec.session_id() {
        // `-s` with an unknown id starts a new session under that id.
        argv.extend(["--session-id".into(), id.into()]);
        note(
            notes,
            "session.id",
            Support::Approximated,
            "--session-id (starts a session under this id, or continues it if it already exists)",
        );
    }
    if spec.resume().is_some() && spec.session_id().is_some() {
        note(
            notes,
            "session.id",
            Support::Dropped,
            "droid takes one --session-id; session.resume wins",
        );
    }
    if spec.continue_last() && spec.resume().is_none() {
        note(
            notes,
            "session.continueLast",
            Support::Dropped,
            "droid exec has no continue-last flag; resume by id instead",
        );
    }
    if spec.no_persist() {
        note(
            notes,
            "session.persist",
            Support::Dropped,
            "droid always writes sessions to ~/.factory/sessions",
        );
    }
    if spec.plugins.is_some() {
        note(
            notes,
            "plugins",
            Support::Dropped,
            "droid has no session-only plugin flag",
        );
    }
    if spec.budget_usd.is_some() {
        note(
            notes,
            "budgetUsd",
            Support::Dropped,
            "droid has no budget cap flag",
        );
    }
    if spec.max_turns().is_some() {
        note(
            notes,
            "limits.maxTurns",
            Support::Dropped,
            "droid has no turn limit flag",
        );
    }

    argv.extend(spec.extra_args().iter().cloned());

    // droid exec reads the prompt from stdin when no positional prompt is
    // given, which keeps it out of the process list.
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

fn parse_droid(planned: &PlannedCall, raw: &RawProcessOutput) -> ParsedOutput {
    if planned.output_format == OutputFormat::StreamJson {
        return parse_droid_stream(planned, raw);
    }
    parse_claude_style(planned, raw, "droid --output-format")
}

/// droid's stream: `system`/`init` (model, tools), `message` (user and
/// assistant text), `reasoning`, `tool_call`, `tool_result`, `error`, and a
/// final `completion` with the final text, session id and usage. A failed
/// run ends with an `error` event (`source: "cli"`) and no `completion`.
fn parse_droid_stream(planned: &PlannedCall, raw: &RawProcessOutput) -> ParsedOutput {
    let events = parse_json_lines(&raw.stdout);
    let mut model: Option<String> = None;
    let mut session_id: Option<String> = None;
    let mut completion: Option<&Value> = None;
    let mut last_error: Option<String> = None;
    let mut assistant_text: Vec<&str> = Vec::new();

    for event in &events {
        let e = Some(event);
        let kind = as_str(get(e, &["type"]));
        session_id = as_str(get(e, &["session_id"]))
            .map(str::to_string)
            .or(session_id);
        match kind {
            Some("system") if js::is_str(get(e, &["subtype"]), "init") => {
                model = as_str(get(e, &["model"])).map(str::to_string);
            }
            Some("message") if js::is_str(get(e, &["role"]), "assistant") => {
                if let Some(text) = as_str(get(e, &["text"])) {
                    assistant_text.push(text);
                }
            }
            Some("error") => {
                last_error = Some(
                    as_str(get(e, &["message"]))
                        .unwrap_or("droid reported an error")
                        .to_string(),
                );
            }
            Some("completion") => completion = Some(event),
            _ => {}
        }
    }

    let joined = js::trim(&assistant_text.join("\n")).to_string();
    let Some(completion) = completion else {
        return ParsedOutput {
            text: joined,
            session_id,
            model,
            is_error: Some(true),
            error_detail: Some(
                last_error
                    .unwrap_or_else(|| "droid stream-json ended without a completion event".into()),
            ),
            events: Some(events),
            ..ParsedOutput::default()
        };
    };
    let c = Some(completion);
    let parsed = ParsedOutput {
        text: as_str(get(c, &["finalText"])).map_or(joined, str::to_string),
        session_id: as_str(get(c, &["session_id"]))
            .map(str::to_string)
            .or(session_id),
        usage: claude_style_usage(get(c, &["usage"])),
        model,
        is_error: Some(false),
        events: Some(events.clone()),
        ..ParsedOutput::default()
    };
    with_structured(planned, parsed)
}

fn droid_conversation(
    planned: &PlannedCall,
    raw: &RawProcessOutput,
) -> Result<Conversation, ParseError> {
    let parsed = parse_droid(planned, raw);
    if planned.output_format != OutputFormat::StreamJson {
        return Ok(claude_style_conversation("droid", planned, raw, parsed));
    }

    let mut messages = vec![ConversationMessage::new(
        Role::User,
        vec![Part::text(planned.stdin.clone().unwrap_or_default())],
    )];
    let mut completion: Option<&Value> = None;
    for event in parsed.events.as_deref().unwrap_or_default() {
        let e = Some(event);
        let kind = as_str(get(e, &["type"]));
        let timestamp = match as_num(get(e, &["timestamp"])) {
            Some(ms) => Some(iso_from_ms(ms)?),
            None => None,
        };
        let message = match kind {
            Some("message") if js::is_str(get(e, &["role"]), "assistant") => {
                as_str(get(e, &["text"]))
                    .map(|text| ConversationMessage::new(Role::Assistant, vec![Part::text(text)]))
            }
            Some("reasoning") => as_str(get(e, &["text"]))
                .map(|text| ConversationMessage::new(Role::Assistant, vec![Part::reasoning(text)])),
            Some("tool_call") => Some(ConversationMessage::new(
                Role::Assistant,
                vec![Part::ToolCall {
                    call_id: as_str(get(e, &["id"])).map(str::to_string),
                    name: as_str(get(e, &["toolName"]))
                        .or_else(|| as_str(get(e, &["toolId"])))
                        .unwrap_or("unknown")
                        .to_string(),
                    input: get(e, &["parameters"]).cloned(),
                }],
            )),
            Some("tool_result") => {
                let is_error = js::is_true(get(e, &["isError"]));
                Some(ConversationMessage::new(
                    Role::Tool,
                    vec![Part::ToolResult {
                        call_id: as_str(get(e, &["id"])).map(str::to_string),
                        name: as_str(get(e, &["toolId"])).map(str::to_string),
                        output: if is_error {
                            get(e, &["error", "message"]).cloned()
                        } else {
                            get(e, &["value"]).cloned()
                        },
                        is_error: Some(is_error),
                    }],
                ))
            }
            Some("completion") => {
                completion = Some(event);
                None
            }
            _ => None,
        };
        if let Some(mut message) = message {
            message.timestamp = timestamp;
            messages.push(message);
        }
    }

    let mut conversation = Conversation::new(
        "droid",
        messages,
        RawTranscript {
            format: "droid/stream-json".into(),
            data: Value::Array(parsed.events.clone().unwrap_or_default()),
        },
    );
    conversation.model = parsed.model;
    conversation.session_id = parsed.session_id;
    conversation.usage = parsed.usage;
    conversation.duration_ms = as_num(get(completion, &["durationMs"]));
    conversation.stop_reason = (parsed.is_error == Some(true)).then(|| "error".into());
    Ok(conversation)
}

impl AgentAdapter for DroidAdapter {
    command_methods!("droid");

    fn plan(&self, spec: &AgentCallSpec) -> Result<PlannedCall, PlanError> {
        refuse_locked("droid", spec)?;
        Ok(plan_droid(&self.command, spec))
    }

    fn parse_result(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<ParsedOutput, ParseError> {
        Ok(parse_droid(planned, raw))
    }

    fn to_conversation(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<Option<Conversation>, ParseError> {
        droid_conversation(planned, raw).map(Some)
    }
}
