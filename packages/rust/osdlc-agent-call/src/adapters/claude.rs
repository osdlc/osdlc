//! Claude Code (`claude -p`).

use serde_json::{Map, Value};

use crate::adapters::claude_style::{claude_style_conversation, parse_claude_style};
use crate::adapters::failure::classify_claude;
use crate::adapters::shared::{
    CommandOptions, ModeEntry, PromptEmulation, apply_permission_mode, build_effective_prompt,
    command_methods, command_prefix, model_flag,
};
use crate::adapters::{AgentAdapter, ParseError, ParsedOutput, PlanError, RawProcessOutput};
use crate::conversation::Conversation;
use crate::failure::{ClassifyOptions, FailureCause, FailureOutput};
use crate::js;
use crate::locked::{FIELD as LOCKED, LOCKED_ENV, LOCKED_TOOLS, check_locked};
use crate::models::is_below_low;
use crate::plan::{PlannedCall, Support, TMP_TOKEN, TempFile, note};
use crate::spec::{AgentCallSpec, OutputFormat, PermissionMode, PluginSpec};

const MCP_CONFIG_FILE: &str = "mcp.json";

/// The settings of a locked call, its only ones besides the machine's managed
/// policy. `--restricted` keeps the file tools in the working directories. The
/// first key states the same rule as a permission. The other two turn off auto
/// memory and hooks, which the setting sources do not cover.
const LOCKED_SETTINGS: &str = concat!(
    r#"{"permissions":{"blockReadsOutsideWorkingDirectories":true},"#,
    r#""autoMemoryEnabled":false,"disableAllHooks":true}"#,
);

/// Options for [`claude_adapter`].
pub type ClaudeAdapterOptions = CommandOptions;

/// The Claude Code adapter. Build one with [`claude_adapter`].
#[derive(Debug, Clone)]
pub struct ClaudeAdapter {
    command: Vec<String>,
}

/// Claude Code (`claude -p`). It has flags for tool rules, system prompts,
/// structured output, sessions and budget. `read-only` and `full-auto` are
/// approximated, unless `permissions.locked` is set, which it holds to
/// exactly.
pub fn claude_adapter(options: ClaudeAdapterOptions) -> ClaudeAdapter {
    ClaudeAdapter {
        command: command_prefix(&options, "claude"),
    }
}

/// `--resume=<id>`. `--resume` takes an optional value, so the `=` form
/// keeps an id that starts with `-` attached to the flag.
///
/// Experimental: part of the launch-argv helpers, which may change in a minor
/// release.
pub fn claude_resume_flag(id: &str) -> String {
    format!("--resume={id}")
}

/// `--effort <level>`. Levels below `low` become `low`. Any other level
/// passes through, so a new CLI level needs no change here.
pub(crate) fn claude_effort_argv(effort: &str) -> Vec<String> {
    vec![
        "--effort".into(),
        if is_below_low(effort) { "low" } else { effort }.into(),
    ]
}

/// Claude argv for session-only plugins: `--plugin-dir` per dir, then a
/// `--settings` disable map. For callers that build claude's command line
/// themselves.
///
/// Experimental: part of the launch-argv helpers, which may change in a minor
/// release.
pub fn claude_plugin_argv(plugins: &PluginSpec) -> Vec<String> {
    let mut argv: Vec<String> = plugins
        .dirs
        .iter()
        .flat_map(|dir| ["--plugin-dir".to_string(), dir.clone()])
        .collect();
    if !plugins.disable.is_empty() {
        let enabled: Map<String, Value> = plugins
            .disable
            .iter()
            .map(|id| (id.clone(), Value::Bool(false)))
            .collect();
        let mut settings = Map::new();
        settings.insert("enabledPlugins".into(), Value::Object(enabled));
        argv.push("--settings".into());
        argv.push(js::stringify(&Value::Object(settings)));
    }
    argv
}

fn claude_mode(mode: PermissionMode) -> Option<ModeEntry> {
    Some(match mode {
        PermissionMode::ReadOnly => ModeEntry {
            argv: &["--permission-mode", "plan"],
            support: Support::Approximated,
            detail: "read-only mapped to --permission-mode plan (analysis only, no mutations)",
        },
        PermissionMode::Edits => ModeEntry {
            argv: &["--permission-mode", "acceptEdits"],
            support: Support::Native,
            detail: "--permission-mode acceptEdits",
        },
        PermissionMode::FullAuto => ModeEntry {
            argv: &[
                "--permission-mode",
                "acceptEdits",
                "--allowedTools",
                "Bash WebFetch WebSearch",
            ],
            support: Support::Approximated,
            detail: "full-auto mapped to acceptEdits plus pre-approved Bash/WebFetch/WebSearch (claude has no workspace sandbox)",
        },
        PermissionMode::Bypass => ModeEntry {
            argv: &["--dangerously-skip-permissions"],
            support: Support::Native,
            detail: "--dangerously-skip-permissions",
        },
        PermissionMode::Default => return None,
    })
}

fn plan_claude(command: &[String], spec: &AgentCallSpec) -> PlannedCall {
    // Default to the JSON envelope when the caller asks for no format. It has
    // the same answer, plus usage, cost and session metadata.
    let mut format = spec.format().unwrap_or(OutputFormat::Json);
    let mut planned = PlannedCall::new("claude", spec, format);
    let notes = &mut planned.notes;
    let mut argv = command.to_vec();
    argv.push("-p".into());

    if spec.schema().is_some() && format == OutputFormat::Text {
        format = OutputFormat::Json;
        note(
            notes,
            "output.format",
            Support::Approximated,
            "structured output requires the json envelope; text was upgraded to json",
        );
    }
    argv.extend(["--output-format".into(), format.as_str().into()]);
    if format == OutputFormat::StreamJson {
        argv.push("--verbose".into());
    }

    if let Some(model) = &spec.model {
        argv.extend(model_flag(model));
    }

    if let Some(effort) = spec.effort {
        argv.extend(claude_effort_argv(effort.as_str()));
        if is_below_low(effort.as_str()) {
            note(
                notes,
                "effort",
                Support::Approximated,
                "--effort low (claude has no level below low)",
            );
        } else {
            note(notes, "effort", Support::Native, "--effort");
        }
    }

    if let Some(servers) = spec.servers() {
        // A file, not inline JSON: server `env` holds tokens, and argv is
        // readable by any local user.
        planned.temp_files.push(TempFile {
            name: MCP_CONFIG_FILE.into(),
            content: mcp_config(servers),
            read_back: false,
        });
        argv.extend([
            "--mcp-config".into(),
            format!("{TMP_TOKEN}/{MCP_CONFIG_FILE}"),
        ]);
        note(notes, "mcp.servers", Support::Native, "--mcp-config");
        if spec.mcp_strict() && !spec.locked() {
            argv.push("--strict-mcp-config".into());
        }
    }

    if let Some(plugins) = &spec.plugins {
        argv.extend(claude_plugin_argv(plugins));
        note(
            notes,
            "plugins",
            Support::Native,
            "--plugin-dir / --settings enabledPlugins",
        );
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

    let locked = spec.locked();
    if locked {
        argv.extend(
            [
                "--restricted",
                "--setting-sources",
                "",
                "--settings",
                LOCKED_SETTINGS,
                "--strict-mcp-config",
                "--disable-slash-commands",
                "--permission-mode",
                "dontAsk",
            ]
            .map(String::from),
        );
        note(
            notes,
            LOCKED,
            Support::Native,
            "--restricted, with no setting sources, hooks, MCP servers or skills",
        );
        note(
            notes,
            "permissions.mode",
            Support::Native,
            "read-only: only the tools that read files, under --permission-mode dontAsk",
        );
    }
    let mode = spec.mode().filter(|_| !locked);
    apply_permission_mode(&mut argv, notes, mode, claude_mode);
    let tools = match spec.tool_set() {
        Some(tools) => Some(tools.join(",")),
        None => locked.then(|| LOCKED_TOOLS.join(",")),
    };
    if let Some(tools) = tools {
        // One comma list; `--tools` also takes `""` for no tools at all.
        argv.extend(["--tools".into(), tools]);
        note(notes, "permissions.tools", Support::Native, "--tools");
    }
    if !spec.allow_tools().is_empty() {
        argv.extend(["--allowedTools".into(), spec.allow_tools().join(",")]);
        note(
            notes,
            "permissions.allowTools",
            Support::Native,
            "--allowedTools",
        );
    }
    if !spec.deny_tools().is_empty() {
        argv.extend(["--disallowedTools".into(), spec.deny_tools().join(",")]);
        note(
            notes,
            "permissions.denyTools",
            Support::Native,
            "--disallowedTools",
        );
    }

    for dir in spec.dirs() {
        argv.extend(["--add-dir".into(), dir.clone()]);
    }
    if !spec.dirs().is_empty() {
        note(notes, "context.dirs", Support::Native, "--add-dir");
    }

    if let Some(schema) = spec.schema() {
        argv.extend(["--json-schema".into(), js::stringify_ser(schema)]);
        note(notes, "output.schema", Support::Native, "--json-schema");
    }

    if let Some(id) = spec.session_id() {
        argv.extend(["--session-id".into(), id.into()]);
    }
    if let Some(resume) = spec.resume() {
        argv.push(claude_resume_flag(resume));
    }
    if spec.continue_last() {
        argv.push("--continue".into());
    }
    if spec.no_persist() {
        argv.push("--no-session-persistence".into());
        note(
            notes,
            "session.persist",
            Support::Native,
            "--no-session-persistence",
        );
    }

    if let Some(budget) = spec.budget_usd {
        argv.extend(["--max-budget-usd".into(), js::js_number(budget)]);
        note(notes, "budgetUsd", Support::Native, "--max-budget-usd");
    }

    if let Some(turns) = spec.max_turns() {
        argv.extend(["--max-turns".into(), turns.to_string()]);
        note(notes, "limits.maxTurns", Support::Native, "--max-turns");
    }

    argv.extend(spec.extra_args().iter().cloned());

    let stdin = build_effective_prompt(
        spec,
        PromptEmulation {
            system_native: true,
            append_system_native: true,
            schema_native: true,
            ..PromptEmulation::default()
        },
        notes,
    );

    planned.argv = argv;
    planned.stdin = Some(stdin);
    planned.output_format = format;
    planned
}

/// `JSON.stringify({ mcpServers: servers })`.
pub(crate) fn mcp_config(servers: &indexmap::IndexMap<String, Map<String, Value>>) -> String {
    let mut config = Map::new();
    config.insert(
        "mcpServers".into(),
        serde_json::to_value(servers).unwrap_or(Value::Null),
    );
    js::stringify(&Value::Object(config))
}

fn parse_claude(planned: &PlannedCall, raw: &RawProcessOutput) -> ParsedOutput {
    parse_claude_style(planned, raw, "claude --output-format")
}

impl AgentAdapter for ClaudeAdapter {
    command_methods!("claude");

    fn plan(&self, spec: &AgentCallSpec) -> Result<PlannedCall, PlanError> {
        check_locked("claude", spec)?;
        let mut planned = plan_claude(&self.command, spec);
        if spec.locked() {
            for (name, value) in LOCKED_ENV {
                planned.env.insert(name.into(), value.into());
            }
        }
        Ok(planned)
    }

    fn parse_result(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<ParsedOutput, ParseError> {
        Ok(parse_claude(planned, raw))
    }

    fn to_conversation(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<Option<Conversation>, ParseError> {
        Ok(Some(claude_style_conversation(
            "claude",
            planned,
            raw,
            parse_claude(planned, raw),
        )))
    }

    fn classify_failure(
        &self,
        output: &FailureOutput<'_>,
        options: &ClassifyOptions,
    ) -> Option<FailureCause> {
        classify_claude(output, options)
    }
}
