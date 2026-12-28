//! Qwen Code (`qwen`).

use crate::adapters::claude::mcp_config;
use crate::adapters::claude_style::{claude_style_conversation, parse_claude_style};
use crate::adapters::codex::servers_value;
use crate::adapters::shared::{
    CommandOptions, ModeEntry, PromptEmulation, apply_permission_mode, build_effective_prompt,
    command_methods, command_prefix, model_flag, note_dropped_tool_set,
};
use crate::adapters::{AgentAdapter, ParseError, ParsedOutput, PlanError, RawProcessOutput};
use crate::conversation::Conversation;
use crate::js;
use crate::locked::refuse_locked;
use crate::models::is_below_low;
use crate::plan::{PlannedCall, Support, TMP_TOKEN, TempFile, note};
use crate::spec::{AgentCallSpec, OutputFormat, PermissionMode};

const MCP_CONFIG_FILE: &str = "mcp.json";
const SETTINGS_DEFAULTS_FILE: &str = "qwen-system-defaults.json";

/// Options for [`qwen_adapter`].
pub type QwenAdapterOptions = CommandOptions;

/// The Qwen Code adapter. Build one with [`qwen_adapter`].
#[derive(Debug, Clone)]
pub struct QwenAdapter {
    command: Vec<String>,
}

/// Qwen Code (`qwen`). Runs headless whenever a prompt arrives, here on
/// stdin, with `--output-format text|json|stream-json` in Claude Code's
/// result shape (its `json` is the whole run as an array of events). System
/// prompts, approval modes, tool rules, extra directories, the output schema,
/// sessions and MCP config have flags. Effort has no flag and goes as
/// `model.reasoningEffort` in a temp settings file.
pub fn qwen_adapter(options: QwenAdapterOptions) -> QwenAdapter {
    QwenAdapter {
        command: command_prefix(&options, "qwen"),
    }
}

fn qwen_mode(mode: PermissionMode) -> Option<ModeEntry> {
    Some(match mode {
        PermissionMode::ReadOnly => ModeEntry {
            argv: &["--approval-mode", "plan"],
            support: Support::Approximated,
            detail: "read-only mapped to --approval-mode plan (analysis only, no edits or commands)",
        },
        PermissionMode::Edits => ModeEntry {
            argv: &["--approval-mode", "auto-edit"],
            support: Support::Native,
            detail: "--approval-mode auto-edit",
        },
        PermissionMode::FullAuto => ModeEntry {
            argv: &[
                "--approval-mode",
                "auto-edit",
                "--allowed-tools",
                "run_shell_command",
                "--allowed-tools",
                "web_fetch",
            ],
            support: Support::Approximated,
            detail: "full-auto mapped to auto-edit plus pre-approved run_shell_command/web_fetch (qwen sandboxes only through docker/podman, so commands are not workspace-scoped)",
        },
        PermissionMode::Bypass => ModeEntry {
            argv: &["--approval-mode", "yolo"],
            support: Support::Native,
            detail: "--approval-mode yolo",
        },
        PermissionMode::Default => return None,
    })
}

#[allow(
    clippy::too_many_lines,
    reason = "one flag after another, as the TypeScript twin"
)]
fn plan_qwen(command: &[String], spec: &AgentCallSpec) -> PlannedCall {
    // `json` is the run's event array, so it carries usage and the session id.
    let format = spec.format().unwrap_or(OutputFormat::Json);
    let mut planned = PlannedCall::new("qwen", spec, format);
    let notes = &mut planned.notes;
    let temp_files = &mut planned.temp_files;
    let env = &mut planned.env;
    let mut argv = command.to_vec();
    argv.extend(["--output-format".into(), format.as_str().into()]);

    if let Some(model) = &spec.model {
        argv.extend(model_flag(model));
    }

    if let Some(effort) = spec.effort {
        // No effort flag. model.reasoningEffort (low..max, the same levels) is
        // a setting, and the system-defaults file is the only settings file an
        // env var can point at. It sits below user and project settings.
        let below = is_below_low(effort.as_str());
        let level = if below { "low" } else { effort.as_str() };
        temp_files.push(TempFile {
            name: SETTINGS_DEFAULTS_FILE.into(),
            content: js::stringify(&serde_json::json!({ "model": { "reasoningEffort": level } })),
            read_back: false,
        });
        env.insert(
            "QWEN_CODE_SYSTEM_DEFAULTS_PATH".into(),
            format!("{TMP_TOKEN}/{SETTINGS_DEFAULTS_FILE}"),
        );
        note(
            notes,
            "effort",
            Support::Approximated,
            format!(
                "model.reasoningEffort via QWEN_CODE_SYSTEM_DEFAULTS_PATH (no flag; a reasoningEffort in user or project settings wins, and any system-defaults file is replaced for this run){}",
                if below {
                    "; none and minimal become low, the lowest level qwen has"
                } else {
                    ""
                }
            ),
        );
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
            "--mcp-config".into(),
            format!("{TMP_TOKEN}/{MCP_CONFIG_FILE}"),
        ]);
        note(notes, "mcp.servers", Support::Native, "--mcp-config");
        if spec.mcp_strict() {
            let servers = servers_value(servers);
            for (name, _) in js::entries(&servers) {
                argv.extend(["--allowed-mcp-server-names".into(), name.clone()]);
            }
        }
    }

    if let Some(system) = &spec.system_prompt {
        argv.extend(["--system-prompt".into(), system.clone()]);
        note(notes, "systemPrompt", Support::Native, "--system-prompt");
    }
    if let Some(append) = &spec.append_system_prompt {
        argv.extend(["--append-system-prompt".into(), append.clone()]);
        note(
            notes,
            "appendSystemPrompt",
            Support::Native,
            "--append-system-prompt",
        );
    }

    // Headless, a tool that needs approval is declined, never prompted for,
    // so every posture below is safe to run unattended.
    note_dropped_tool_set(
        notes,
        spec.tool_set(),
        "qwen has no exact tool set; allowTools and denyTools are the closest",
    );
    apply_permission_mode(&mut argv, notes, spec.mode(), qwen_mode);
    // Array flags, repeated per value. One flag with several values would
    // also consume a positional argument that follows it.
    for tool in spec.allow_tools() {
        argv.extend(["--allowed-tools".into(), tool.clone()]);
    }
    if !spec.allow_tools().is_empty() {
        note(
            notes,
            "permissions.allowTools",
            Support::Native,
            "--allowed-tools",
        );
    }
    for tool in spec.deny_tools() {
        argv.extend(["--exclude-tools".into(), tool.clone()]);
    }
    if !spec.deny_tools().is_empty() {
        note(
            notes,
            "permissions.denyTools",
            Support::Native,
            "--exclude-tools",
        );
    }

    for dir in spec.dirs() {
        argv.extend(["--include-directories".into(), dir.clone()]);
    }
    if !spec.dirs().is_empty() {
        note(
            notes,
            "context.dirs",
            Support::Native,
            "--include-directories",
        );
    }

    if let Some(schema) = spec.schema() {
        argv.extend(["--json-schema".into(), js::stringify_ser(schema)]);
        note(notes, "output.schema", Support::Native, "--json-schema");
    }

    if let Some(id) = spec.session_id() {
        argv.extend(["--session-id".into(), id.into()]);
        note(
            notes,
            "session.id",
            Support::Native,
            "--session-id (qwen rejects an id that is not a UUID)",
        );
    }
    // `--resume` alone opens a session picker, so the `=` form keeps an id
    // that starts with `-` attached to it.
    if let Some(resume) = spec.resume() {
        argv.push(format!("--resume={resume}"));
        note(notes, "session.resume", Support::Native, "--resume=<id>");
    } else if spec.continue_last() {
        argv.push("--continue".into());
        note(notes, "session.continueLast", Support::Native, "--continue");
    }
    if spec.no_persist() {
        argv.extend(["--chat-recording".into(), "false".into()]);
        note(
            notes,
            "session.persist",
            Support::Approximated,
            "--chat-recording false (no transcript; qwen may still write managed memory under ~/.qwen)",
        );
    }

    if spec.plugins.is_some() {
        note(
            notes,
            "plugins",
            Support::Dropped,
            "qwen has no session-only plugin flag",
        );
    }
    if spec.budget_usd.is_some() {
        note(
            notes,
            "budgetUsd",
            Support::Dropped,
            "qwen has no dollar cap (only --max-session-turns / --max-tool-calls)",
        );
    }

    if let Some(turns) = spec.max_turns() {
        argv.extend(["--max-session-turns".into(), turns.to_string()]);
        note(
            notes,
            "limits.maxTurns",
            Support::Native,
            "--max-session-turns",
        );
    }

    argv.extend(spec.extra_args().iter().cloned());

    // qwen reads the prompt from stdin when no positional is given, and
    // expands @path references in it.
    let stdin = build_effective_prompt(
        spec,
        PromptEmulation {
            files_at_syntax: true,
            system_native: true,
            append_system_native: true,
            schema_native: true,
            ..PromptEmulation::default()
        },
        notes,
    );

    planned.argv = argv;
    planned.stdin = Some(stdin);
    planned
}

fn parse_qwen(planned: &PlannedCall, raw: &RawProcessOutput) -> ParsedOutput {
    parse_claude_style(planned, raw, "qwen --output-format")
}

impl AgentAdapter for QwenAdapter {
    command_methods!("qwen");

    fn plan(&self, spec: &AgentCallSpec) -> Result<PlannedCall, PlanError> {
        refuse_locked("qwen", spec)?;
        Ok(plan_qwen(&self.command, spec))
    }

    fn parse_result(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<ParsedOutput, ParseError> {
        Ok(parse_qwen(planned, raw))
    }

    fn to_conversation(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<Option<Conversation>, ParseError> {
        Ok(Some(claude_style_conversation(
            "qwen",
            planned,
            raw,
            parse_qwen(planned, raw),
        )))
    }
}
