//! opencode (`opencode run`).

use std::sync::LazyLock;

use indexmap::IndexMap;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::adapters::failure::re;
use crate::adapters::shared::{
    CommandOptions, PromptEmulation, build_effective_prompt, command_methods, command_prefix,
    note_dropped_tool_set, with_structured,
};
use crate::adapters::{AgentAdapter, ParseError, ParsedOutput, PlanError, RawProcessOutput};
use crate::conversation::{Conversation, ConversationMessage, Part, RawTranscript, Role};
use crate::js::{self, as_str, get, or, parse_json_lines};
use crate::locked::refuse_locked;
use crate::plan::{PlannedCall, Support, note};
use crate::spec::{AgentCallSpec, OutputFormat, PermissionMode};

/// Options for [`opencode_adapter`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpencodeAdapterOptions {
    /// Binary to spawn. Default: `opencode`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub binary: Option<String>,
    /// The command to run, as on [`CommandOptions::command`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<Vec<String>>,
    /// The installed opencode version. From 2.0.0 `opencode run` has no
    /// `--variant` flag and the effort goes in the model string as
    /// `provider/model#variant`. A bare semver such as `2.2.6` (a leading `v`
    /// is accepted). Without a version, or with one that does not parse, the
    /// 1.x `--variant` flag is used.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

impl From<CommandOptions> for OpencodeAdapterOptions {
    fn from(options: CommandOptions) -> Self {
        Self {
            binary: options.binary,
            command: options.command,
            version: None,
        }
    }
}

/// The opencode adapter. Build one with [`opencode_adapter`].
#[derive(Debug, Clone)]
pub struct OpencodeAdapter {
    command: Vec<String>,
    variant_in_model: bool,
}

static MAJOR: LazyLock<Regex> = LazyLock::new(|| re(r"^v?([0-9]+)(?:\.|$)"));

/// Whether `version` is opencode 2.0.0 or later.
fn variant_in_model_string(version: Option<&str>) -> bool {
    version
        .and_then(|v| MAJOR.captures(v))
        .and_then(|m| m[1].parse::<f64>().ok())
        .is_some_and(|major| major >= 2.0)
}

/// opencode (`opencode run`). Context files attach with `-f`. Permissions go
/// in the `OPENCODE_PERMISSION` env var as JSON. `--format json` prints a raw
/// event stream, used for both json and stream-json requests.
pub fn opencode_adapter(options: OpencodeAdapterOptions) -> OpencodeAdapter {
    let command = command_prefix(
        &CommandOptions {
            binary: options.binary,
            command: options.command,
        },
        "opencode",
    );
    OpencodeAdapter {
        command,
        variant_in_model: variant_in_model_string(options.version.as_deref()),
    }
}

fn permission_env(mode: PermissionMode) -> &'static str {
    match mode {
        PermissionMode::ReadOnly => r#"{"edit":"deny","bash":"deny","webfetch":"allow"}"#,
        PermissionMode::Edits => r#"{"edit":"allow","bash":"deny","webfetch":"allow"}"#,
        _ => r#"{"edit":"allow","bash":"allow","webfetch":"allow"}"#,
    }
}

fn plan_opencode(command: &[String], spec: &AgentCallSpec, variant_in_model: bool) -> PlannedCall {
    let format = spec.format().unwrap_or(OutputFormat::Json);
    let mut planned = PlannedCall::new("opencode", spec, format);
    let notes = &mut planned.notes;
    let env = &mut planned.env;
    let mut argv = command.to_vec();
    argv.push("run".into());

    if format != OutputFormat::Text {
        argv.extend(["--format".into(), "json".into()]);
        if format == OutputFormat::Json {
            note(
                notes,
                "output.format",
                Support::Approximated,
                "opencode emits raw JSON events; aggregated into a single result",
            );
        }
    }

    let model_has_variant = spec.model.as_deref().is_some_and(|m| m.contains('#'));
    if let Some(model) = &spec.model {
        let sent = match spec.effort {
            Some(effort) if variant_in_model && !model_has_variant => format!("{model}#{effort}"),
            _ => model.clone(),
        };
        argv.extend(["--model".into(), sent]);
        if !model.contains('/') {
            note(
                notes,
                "model",
                Support::Approximated,
                "opencode expects \"provider/model\"; passed through as given",
            );
        }
    }

    if let Some(effort) = spec.effort {
        if variant_in_model {
            let support = if spec.model.is_none() || model_has_variant {
                Support::Dropped
            } else {
                Support::Approximated
            };
            let detail = if spec.model.is_none() {
                "opencode 2.x takes the effort as a #variant suffix on --model; without a model there is nothing to suffix"
            } else if model_has_variant {
                "the model already names a #variant; the effort is not appended"
            } else {
                "opencode 2.x has no --variant flag; sent as the #variant suffix of --model (values depend on the model)"
            };
            note(notes, "effort", support, detail);
        } else {
            argv.extend(["--variant".into(), effort.as_str().into()]);
            note(
                notes,
                "effort",
                Support::Approximated,
                "--variant (provider-specific reasoning effort; values depend on the model)",
            );
        }
    }
    if spec.servers().is_some() {
        note(
            notes,
            "mcp.servers",
            Support::Dropped,
            "opencode takes MCP servers from opencode.json, not a flag",
        );
    }

    note_dropped_tool_set(
        notes,
        spec.tool_set(),
        "opencode has no flag to limit the built-in tools",
    );
    if let Some(mode) = spec.mode().filter(|m| *m != PermissionMode::Default) {
        let value = permission_env(mode);
        env.insert("OPENCODE_PERMISSION".into(), value.into());
        note(
            notes,
            "permissions.mode",
            Support::Approximated,
            format!(
                "mapped to OPENCODE_PERMISSION={value} (\"ask\" would hang a headless run, so gated tools are denied)"
            ),
        );
    }
    if !spec.allow_tools().is_empty() {
        note(
            notes,
            "permissions.allowTools",
            Support::Dropped,
            "no CLI flag; use permission patterns in opencode.json",
        );
    }
    if !spec.deny_tools().is_empty() {
        note(
            notes,
            "permissions.denyTools",
            Support::Dropped,
            "no CLI flag; use permission patterns in opencode.json",
        );
    }

    for file in spec.files() {
        argv.extend(["--file".into(), file.clone()]);
    }
    if !spec.files().is_empty() {
        note(
            notes,
            "context.files",
            Support::Native,
            "--file attachments",
        );
    }
    if !spec.dirs().is_empty() {
        note(
            notes,
            "context.dirs",
            Support::Dropped,
            "opencode scopes to its working directory; no add-dir flag",
        );
    }

    if let Some(resume) = spec.resume() {
        argv.extend(["--session".into(), resume.into()]);
        note(notes, "session.resume", Support::Native, "--session");
    } else if spec.continue_last() {
        argv.push("--continue".into());
        note(notes, "session.continueLast", Support::Native, "--continue");
    }
    if spec.session_id().is_some() {
        note(
            notes,
            "session.id",
            Support::Dropped,
            "opencode assigns session ids itself",
        );
    }
    if spec.no_persist() {
        note(
            notes,
            "session.persist",
            Support::Dropped,
            "opencode always persists sessions",
        );
    }
    if spec.plugins.is_some() {
        note(
            notes,
            "plugins",
            Support::Dropped,
            "opencode has no session-only plugin flag",
        );
    }
    if spec.budget_usd.is_some() {
        note(
            notes,
            "budgetUsd",
            Support::Dropped,
            "opencode has no budget cap flag",
        );
    }
    if spec.max_turns().is_some() {
        note(
            notes,
            "limits.maxTurns",
            Support::Dropped,
            "opencode has no turn limit flag",
        );
    }

    argv.extend(spec.extra_args().iter().cloned());

    let prompt = build_effective_prompt(
        spec,
        PromptEmulation {
            files_native: true,
            ..PromptEmulation::default()
        },
        notes,
    );
    argv.push(prompt.clone());

    planned.argv = argv;
    planned.prompt = Some(prompt);
    planned
}

/// opencode prints both shapes: a bare part object, or an event that holds
/// one at `properties.part` or `part`.
fn part_of(event: &Value) -> Option<&Value> {
    let event = Some(event);
    or(
        or(get(event, &["properties", "part"]), get(event, &["part"])),
        event,
    )
}

fn parse_opencode(planned: &PlannedCall, raw: &RawProcessOutput) -> ParsedOutput {
    if planned.output_format == OutputFormat::Text {
        return with_structured(planned, ParsedOutput::text(js::trim(&raw.stdout)));
    }

    let events = parse_json_lines(&raw.stdout);
    let mut text_by_part: IndexMap<String, String> = IndexMap::new();
    let mut session_id: Option<String> = None;
    let mut error_detail: Option<String> = None;
    let mut order = 0;

    for event in &events {
        let part = part_of(event);
        let part_type = as_str(get(part, &["type"]));
        if part_type == Some("text") {
            let text = as_str(get(part, &["text"]));
            let id = match as_str(get(part, &["id"])) {
                Some(id) => id.to_string(),
                None => {
                    let id = format!("#{order}");
                    order += 1;
                    id
                }
            };
            if let Some(text) = text {
                text_by_part.insert(id, text.to_string());
            }
            session_id = as_str(get(part, &["sessionID"]))
                .or_else(|| as_str(get(part, &["sessionId"])))
                .map(str::to_string)
                .or(session_id);
        } else if part_type == Some("error") || js::is_str(get(Some(event), &["type"]), "error") {
            error_detail = Some(
                as_str(get(part, &["message"]))
                    .or_else(|| as_str(get(Some(event), &["properties", "message"])))
                    .unwrap_or("opencode reported an error")
                    .to_string(),
            );
        }
    }

    let text = js::trim(&text_by_part.into_values().collect::<Vec<_>>().join("\n")).to_string();
    with_structured(
        planned,
        ParsedOutput {
            text,
            session_id,
            events: Some(events),
            is_error: Some(error_detail.is_some()),
            error_detail,
            ..ParsedOutput::default()
        },
    )
}

fn opencode_conversation(planned: &PlannedCall, raw: &RawProcessOutput) -> Conversation {
    let parsed = parse_opencode(planned, raw);
    let prompt = planned.prompt.clone().unwrap_or_default();
    let mut messages = vec![ConversationMessage::new(
        Role::User,
        vec![Part::text(prompt)],
    )];

    let mut assistant: Vec<Part> = Vec::new();
    for event in parsed.events.as_deref().unwrap_or_default() {
        let part = part_of(event);
        match as_str(get(part, &["type"])) {
            Some("tool") => {
                let call_id = as_str(get(part, &["callID"]))
                    .or_else(|| as_str(get(part, &["id"])))
                    .map(str::to_string);
                let tool = as_str(get(part, &["tool"]));
                assistant.push(Part::ToolCall {
                    call_id: call_id.clone(),
                    name: tool.unwrap_or("unknown").to_string(),
                    input: get(part, &["state", "input"]).cloned(),
                });
                if let Some(output) = get(part, &["state", "output"]) {
                    assistant.push(Part::ToolResult {
                        call_id,
                        name: tool.map(str::to_string),
                        output: Some(output.clone()),
                        is_error: Some(js::is_str(get(part, &["state", "status"]), "error")),
                    });
                }
            }
            Some("reasoning") => {
                if let Some(text) = as_str(get(part, &["text"])) {
                    assistant.push(Part::reasoning(text));
                }
            }
            _ => {}
        }
    }
    if !parsed.text.is_empty() {
        assistant.push(Part::text(parsed.text.clone()));
    }
    if !assistant.is_empty() {
        messages.push(ConversationMessage::new(Role::Assistant, assistant));
    }

    let data = match parsed.events {
        Some(events) if !events.is_empty() => Value::Array(events),
        _ => Value::String(raw.stdout.clone()),
    };
    let mut conversation = Conversation::new(
        "opencode",
        messages,
        RawTranscript {
            format: "opencode/json-events".into(),
            data,
        },
    );
    conversation.session_id = parsed.session_id;
    conversation.stop_reason = (parsed.is_error == Some(true)).then(|| "error".into());
    conversation
}

impl AgentAdapter for OpencodeAdapter {
    command_methods!("opencode");

    fn plan(&self, spec: &AgentCallSpec) -> Result<PlannedCall, PlanError> {
        refuse_locked("opencode", spec)?;
        Ok(plan_opencode(&self.command, spec, self.variant_in_model))
    }

    fn parse_result(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<ParsedOutput, ParseError> {
        Ok(parse_opencode(planned, raw))
    }

    fn to_conversation(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<Option<Conversation>, ParseError> {
        Ok(Some(opencode_conversation(planned, raw)))
    }
}
