//! Google Antigravity CLI (`agy`).

use serde_json::Value;

use crate::adapters::shared::{
    CommandOptions, ModeEntry, PromptEmulation, apply_permission_mode, build_effective_prompt,
    command_methods, command_prefix, model_flag, note_dropped_tool_set, with_structured,
};
use crate::adapters::{AgentAdapter, ParseError, ParsedOutput, PlanError, RawProcessOutput};
use crate::conversation::{Conversation, ConversationMessage, Part, RawTranscript, Role, Usage};
use crate::js::{self, as_num, as_str, get, or, parse_json_lines, try_parse_json};
use crate::locked::refuse_locked;
use crate::models::is_below_low;
use crate::plan::{PlannedCall, Support, note};
use crate::spec::{AgentCallSpec, OutputFormat, PermissionMode};

/// Options for [`antigravity_adapter`].
pub type AntigravityAdapterOptions = CommandOptions;

/// The Antigravity adapter. Build one with [`antigravity_adapter`].
#[derive(Debug, Clone)]
pub struct AntigravityAdapter {
    command: Vec<String>,
}

/// Google Antigravity CLI (`agy`). Runs headless with `-p <prompt>` and
/// `--output-format text|json|stream-json`. Effort, the output schema,
/// session continuation and the full-auto posture have flags. The CLI
/// documents no system-prompt flag, so system prompts are emulated. Model
/// slugs are not documented (`agy models` lists them), so `model` passes
/// through as given.
pub fn antigravity_adapter(options: AntigravityAdapterOptions) -> AntigravityAdapter {
    AntigravityAdapter {
        command: command_prefix(&options, "agy"),
    }
}

fn antigravity_mode(mode: PermissionMode) -> Option<ModeEntry> {
    Some(match mode {
        PermissionMode::Edits => ModeEntry {
            argv: &["--mode", "accept-edits"],
            support: Support::Native,
            detail: "--mode accept-edits (edits inside the workspace; terminal commands still need approval)",
        },
        PermissionMode::ReadOnly => ModeEntry {
            argv: &["--sandbox"],
            support: Support::Approximated,
            detail: "read-only mapped to --sandbox (agy documents no read-only approval mode)",
        },
        PermissionMode::FullAuto => ModeEntry {
            argv: &["--dangerously-skip-permissions"],
            support: Support::Approximated,
            detail: "full-auto mapped to --dangerously-skip-permissions (agy approves everything; no workspace scoping)",
        },
        PermissionMode::Bypass => ModeEntry {
            argv: &["--dangerously-skip-permissions"],
            support: Support::Native,
            detail: "--dangerously-skip-permissions",
        },
        PermissionMode::Default => return None,
    })
}

fn plan_antigravity(command: &[String], spec: &AgentCallSpec) -> PlannedCall {
    let format = spec.format().unwrap_or(OutputFormat::Json);
    let mut planned = PlannedCall::new("antigravity", spec, format);
    let notes = &mut planned.notes;
    let mut argv = command.to_vec();

    if format != OutputFormat::Text {
        argv.extend(["--output-format".into(), format.as_str().into()]);
    }

    if let Some(model) = &spec.model {
        argv.extend(model_flag(model));
    }

    if let Some(effort) = spec.effort {
        let requested = effort.as_str();
        let (sent, why) = if is_below_low(requested) {
            ("low", "agy has no level below low")
        } else if requested == "xhigh" || requested == "max" {
            ("high", "agy tops out at high")
        } else {
            (requested, "")
        };
        argv.extend(["--effort".into(), sent.into()]);
        if sent == requested {
            note(notes, "effort", Support::Native, "--effort");
        } else {
            note(
                notes,
                "effort",
                Support::Approximated,
                format!("--effort {sent} ({why})"),
            );
        }
    }
    if spec.servers().is_some() {
        note(
            notes,
            "mcp.servers",
            Support::Dropped,
            "antigravity takes MCP servers from mcp_config.json, not a flag",
        );
    }

    note_dropped_tool_set(
        notes,
        spec.tool_set(),
        "agy has no flag to limit the built-in tools",
    );
    apply_permission_mode(&mut argv, notes, spec.mode(), antigravity_mode);
    if !spec.allow_tools().is_empty() {
        note(
            notes,
            "permissions.allowTools",
            Support::Dropped,
            "no CLI flag; configure permissions.allow in antigravity-cli/settings.json",
        );
    }
    if !spec.deny_tools().is_empty() {
        note(
            notes,
            "permissions.denyTools",
            Support::Dropped,
            "no CLI flag; configure permission rules in antigravity-cli/settings.json",
        );
    }

    if !spec.dirs().is_empty() {
        for dir in spec.dirs() {
            argv.extend(["--add-dir".into(), dir.clone()]);
        }
        note(
            notes,
            "context.dirs",
            Support::Native,
            "--add-dir (adds the directory to the workspace)",
        );
    }

    if let Some(schema) = spec.schema() {
        argv.extend(["--json-schema".into(), js::stringify_ser(schema)]);
        note(notes, "output.schema", Support::Native, "--json-schema");
    }

    if let Some(resume) = spec.resume() {
        argv.extend(["--conversation".into(), resume.into()]);
        note(notes, "session.resume", Support::Native, "--conversation");
    } else if spec.continue_last() {
        argv.push("--continue".into());
        note(notes, "session.continueLast", Support::Native, "--continue");
    }
    if spec.session_id().is_some() {
        note(
            notes,
            "session.id",
            Support::Dropped,
            "antigravity assigns conversation ids itself",
        );
    }
    if spec.no_persist() {
        note(
            notes,
            "session.persist",
            Support::Dropped,
            "antigravity always persists conversations",
        );
    }
    if spec.plugins.is_some() {
        note(
            notes,
            "plugins",
            Support::Dropped,
            "antigravity has no session-only plugin flag",
        );
    }
    if spec.budget_usd.is_some() {
        note(
            notes,
            "budgetUsd",
            Support::Dropped,
            "antigravity has no budget cap flag",
        );
    }
    if spec.max_turns().is_some() {
        note(
            notes,
            "limits.maxTurns",
            Support::Dropped,
            "antigravity has no turn limit flag",
        );
    }

    argv.extend(spec.extra_args().iter().cloned());

    // The prompt is the value of -p, so it travels in argv, not stdin. The
    // schema has a flag (--json-schema). Both system prompts have none and
    // are emulated.
    let prompt = build_effective_prompt(
        spec,
        PromptEmulation {
            files_at_syntax: true,
            schema_native: true,
            ..PromptEmulation::default()
        },
        notes,
    );
    argv.extend(["-p".into(), prompt.clone()]);

    planned.argv = argv;
    planned.prompt = Some(prompt);
    planned
}

fn parse_antigravity(planned: &PlannedCall, raw: &RawProcessOutput) -> ParsedOutput {
    match planned.output_format {
        OutputFormat::Text => with_structured(planned, ParsedOutput::text(js::trim(&raw.stdout))),
        OutputFormat::StreamJson => parse_antigravity_stream(planned, raw),
        OutputFormat::Json => match try_parse_json(&raw.stdout) {
            None => ParsedOutput {
                text: js::trim(&raw.stdout).to_string(),
                is_error: Some(true),
                error_detail: Some(
                    "agy --output-format json produced no parseable envelope".into(),
                ),
                ..ParsedOutput::default()
            },
            Some(envelope) => from_result_envelope(planned, Some(&envelope)),
        },
    }
}

/// Reads the json envelope and the stream's final `result` event, which have
/// the same shape.
fn from_result_envelope(planned: &PlannedCall, envelope: Option<&Value>) -> ParsedOutput {
    let text = as_str(get(envelope, &["response"]))
        .unwrap_or("")
        .to_string();
    let status = as_str(get(envelope, &["status"]));
    let error = get(envelope, &["error"]);
    let has_error = js::defined(error).is_some() && !js::is_str(error, "");
    let is_error = has_error || status.is_some_and(|s| s != "SUCCESS");
    let mut parsed = ParsedOutput {
        session_id: as_str(get(envelope, &["conversation_id"])).map(str::to_string),
        usage: antigravity_usage(get(envelope, &["usage"])),
        is_error: Some(is_error),
        text,
        ..ParsedOutput::default()
    };
    if is_error {
        parsed.error_detail = Some(
            as_str(error)
                .or_else(|| as_str(get(error, &["message"])))
                .map_or_else(
                    || format!("agy finished with status {}", status.unwrap_or("undefined")),
                    str::to_string,
                ),
        );
    }
    if planned.spec.schema().is_some() {
        parsed.structured = js::defined(get(envelope, &["structured_output"]))
            .cloned()
            .or_else(|| try_parse_json(&parsed.text));
    }
    parsed
}

fn parse_antigravity_stream(planned: &PlannedCall, raw: &RawProcessOutput) -> ParsedOutput {
    let events = parse_json_lines(&raw.stdout);
    let mut chunks = String::new();
    let mut model = None;
    let mut result: Option<ParsedOutput> = None;

    for event in &events {
        let event = Some(event);
        match as_str(get(event, &["event"])) {
            Some("init") => model = as_str(get(event, &["model"])).map(str::to_string),
            Some("step_update") => {
                if let Some(delta) = as_str(get(event, &["text_delta"]))
                    && js::is_str(get(event, &["step_type"]), "agent_response")
                {
                    chunks.push_str(delta);
                }
            }
            Some("result") => result = Some(from_result_envelope(planned, event)),
            _ => {}
        }
    }

    let streamed = js::trim(&chunks).to_string();
    let missing = result.is_none();
    let mut parsed = result.unwrap_or_default();
    if parsed.text.is_empty() {
        parsed.text = streamed;
    }
    parsed.model = model;
    parsed.events = Some(events);
    if missing {
        parsed.is_error = Some(true);
        parsed.error_detail = Some("agy stream-json ended without a result event".into());
    }
    if planned.spec.schema().is_some() && parsed.structured.is_none() {
        parsed.structured = try_parse_json(&parsed.text);
    }
    parsed
}

/// agy reports `thinking_tokens` beside `output_tokens` (its `total_tokens`
/// is input + output + thinking + cache reads). claude's and codex's output
/// counts already include reasoning, so thinking is added to `output_tokens`
/// here, and the sum of the parts matches `total_tokens`.
fn antigravity_usage(usage: Option<&Value>) -> Option<Usage> {
    if !js::is_object(usage) {
        return None;
    }
    let output = as_num(get(usage, &["output_tokens"]));
    let thinking = as_num(get(usage, &["thinking_tokens"]));
    Some(Usage {
        input_tokens: as_num(get(usage, &["input_tokens"])),
        output_tokens: if output.is_none() && thinking.is_none() {
            None
        } else {
            Some(output.unwrap_or(0.0) + thinking.unwrap_or(0.0))
        },
        cache_read_tokens: as_num(get(usage, &["cache_read_tokens"])),
        cache_write_tokens: None,
        total_tokens: as_num(get(usage, &["total_tokens"])),
    })
}

fn antigravity_conversation(planned: &PlannedCall, raw: &RawProcessOutput) -> Conversation {
    let parsed = parse_antigravity(planned, raw);
    let mut messages = vec![ConversationMessage::new(
        Role::User,
        vec![Part::text(planned.prompt.clone().unwrap_or_default())],
    )];

    if planned.output_format == OutputFormat::StreamJson {
        // Tool steps are reported as step_update events. The CLI documents no
        // tool-result payload, so only the call is recorded (once, when DONE).
        for event in parsed.events.as_deref().unwrap_or_default() {
            let event = Some(event);
            if js::is_str(get(event, &["event"]), "step_update")
                && js::is_str(get(event, &["step_type"]), "tool")
                && js::is_str(get(event, &["state"]), "DONE")
            {
                let index = js::defined(get(event, &["step_index"]));
                messages.push(ConversationMessage::new(
                    Role::Assistant,
                    vec![Part::ToolCall {
                        call_id: Some(index.map_or_else(String::new, |v| js::js_string(Some(v)))),
                        name: as_str(get(event, &["tool_name"]))
                            .unwrap_or("unknown")
                            .to_string(),
                        input: get(event, &["tool_info"]).cloned(),
                    }],
                ));
            }
        }
    }
    if !parsed.text.is_empty() {
        messages.push(ConversationMessage::new(
            Role::Assistant,
            vec![Part::text(parsed.text.clone())],
        ));
    }

    let data = if planned.output_format == OutputFormat::StreamJson {
        Value::Array(parsed.events.clone().unwrap_or_default())
    } else {
        or(try_parse_json(&raw.stdout).as_ref(), None)
            .cloned()
            .unwrap_or_else(|| Value::String(raw.stdout.clone()))
    };
    let mut conversation = Conversation::new(
        "antigravity",
        messages,
        RawTranscript {
            format: format!("antigravity/{}", planned.output_format.as_str()),
            data,
        },
    );
    conversation.model = parsed.model;
    conversation.session_id = parsed.session_id;
    conversation.usage = parsed.usage;
    conversation.stop_reason = (parsed.is_error == Some(true)).then(|| "error".into());
    conversation
}

impl AgentAdapter for AntigravityAdapter {
    command_methods!("antigravity");

    fn plan(&self, spec: &AgentCallSpec) -> Result<PlannedCall, PlanError> {
        refuse_locked("antigravity", spec)?;
        Ok(plan_antigravity(&self.command, spec))
    }

    fn parse_result(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<ParsedOutput, ParseError> {
        Ok(parse_antigravity(planned, raw))
    }

    fn to_conversation(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<Option<Conversation>, ParseError> {
        Ok(Some(antigravity_conversation(planned, raw)))
    }
}
