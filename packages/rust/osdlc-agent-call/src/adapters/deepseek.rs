//! DeepSeek Harness (`dsh --profile headless`).

use std::path::Path;

use serde_json::{Map, Value, json};

use crate::adapters::codex::servers_value;
use crate::adapters::shared::{
    CommandOptions, PromptEmulation, build_effective_prompt, command_methods, command_prefix,
    note_dropped_tool_set, with_structured,
};
use crate::adapters::{AgentAdapter, ParseError, ParsedOutput, PlanError, RawProcessOutput};
use crate::conversation::{Conversation, ConversationMessage, Part, RawTranscript, Role, Usage};
use crate::js::{self, as_num, as_str, get, parse_json_lines};
use crate::locked::refuse_locked;
use crate::plan::{PlannedCall, Support, TMP_TOKEN, TempFile, note};
use crate::spec::{AgentCallSpec, OutputFormat, PermissionMode};

const PATCH_FILE: &str = "dsh-patch.yml";

/// The shipped default model, restated when only the effort changes (a
/// patch replaces the whole row).
const DEFAULT_PROVIDER: &str = "deepseek-official";
const DEFAULT_MODEL: &str = "deepseek-flash";
/// The headless bundle's persona prefix, restated when a patch replaces the
/// row. The suffix is not: its "Your working directory is {{cwd}}." clause
/// fails prompt assembly, because the loop registers no `{{cwd}}`, so the row
/// carries only appended text.
const HEADLESS_PERSONA_PREFIX: &str = "You are a coding agent powered by the {{model}} model.";

/// Options for [`deepseek_adapter`].
pub type DeepseekAdapterOptions = CommandOptions;

/// The DeepSeek Harness adapter. Build one with [`deepseek_adapter`].
#[derive(Debug, Clone)]
pub struct DeepseekAdapter {
    command: Vec<String>,
}

/// DeepSeek Harness (`dsh --profile headless`). The prompt travels on stdin
/// (`-`). `--json` prints an NDJSON event stream, used for both json and
/// stream-json requests. The CLI has no model, effort or system-prompt flags,
/// so those (and MCP servers) are rows of a `--patch` overlay file that the
/// launcher applies over the profile. Permission postures go in the
/// `DSH_PERMISSION_MODE` env var.
pub fn deepseek_adapter(options: DeepseekAdapterOptions) -> DeepseekAdapter {
    DeepseekAdapter {
        command: command_prefix(&options, "dsh"),
    }
}

/// dsh's reasoning efforts are `off | low | high | max`. `none` is dsh's
/// `off`, `minimal` rounds up to `low`, `medium` rounds up to dsh's own
/// default `high`, and `xhigh` to `max`. The flag says whether it changed.
fn dsh_effort(effort: &str) -> (&str, bool) {
    match effort {
        "none" => ("off", true),
        "minimal" => ("low", true),
        "medium" => ("high", true),
        "xhigh" => ("max", true),
        other => (other, false),
    }
}

/// `path.resolve(base, dir)` on POSIX: `dir` against `base` (itself against
/// the process's working directory when relative), with `.` and `..`
/// segments and repeated or trailing separators removed.
pub(crate) fn resolve_path(base: &Path, dir: &str) -> String {
    let base = if base.is_absolute() {
        base.to_path_buf()
    } else {
        std::env::current_dir().unwrap_or_default().join(base)
    };
    let joined = if Path::new(dir).is_absolute() {
        dir.to_string()
    } else {
        format!("{}/{dir}", base.to_string_lossy())
    };
    let mut segments: Vec<&str> = Vec::new();
    for segment in joined.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                segments.pop();
            }
            other => segments.push(other),
        }
    }
    format!("/{}", segments.join("/"))
}

#[allow(
    clippy::too_many_lines,
    reason = "one flag after another, as the TypeScript twin"
)]
fn plan_deepseek(command: &[String], spec: &AgentCallSpec) -> PlannedCall {
    let format = spec.format().unwrap_or(OutputFormat::Json);
    let mut planned = PlannedCall::new("deepseek", spec, format);
    let notes = &mut planned.notes;
    let temp_files = &mut planned.temp_files;
    let env = &mut planned.env;
    // Launcher flags (`--patch`) must precede the app's own flags.
    let mut argv = command.to_vec();
    argv.extend(["--profile".into(), "headless".into()]);
    // Rows of the --patch overlay. A row's `config` replaces the profile's
    // whole config for that row id, so each row restates every field it
    // keeps.
    let mut patch: Vec<Value> = Vec::new();

    if spec.model.is_some() || spec.effort.is_some() {
        let mut config = Map::new();
        config.insert("provider".into(), DEFAULT_PROVIDER.into());
        config.insert(
            "model".into(),
            spec.model.as_deref().unwrap_or(DEFAULT_MODEL).into(),
        );
        if let Some(effort) = spec.effort {
            let (value, clamped) = dsh_effort(effort.as_str());
            config.insert("reasoningEffort".into(), value.into());
            let base = if clamped {
                format!(
                    "reasoningEffort: {value} in a --patch overlay (dsh takes off|low|high|max)"
                )
            } else {
                "reasoningEffort in a --patch overlay of the agent-default-model row".into()
            };
            let pinned = if spec.model.is_none() {
                format!(
                    "; the row also pins {DEFAULT_PROVIDER}/{DEFAULT_MODEL}, replacing any default model configured in $DSH_HOME"
                )
            } else {
                String::new()
            };
            note(notes, "effort", Support::Approximated, base + &pinned);
        }
        patch.push(json!({ "id": "agent-default-model", "config": config }));
        if spec.model.is_some() {
            note(
                notes,
                "model",
                Support::Approximated,
                format!(
                    "no model flag; set on the agent-default-model row of a --patch overlay (provider {DEFAULT_PROVIDER}, replacing any configured provider)"
                ),
            );
        }
    }

    // The system-prompt row holds the persona text around dsh's own tool
    // guidance. personaPrefix comes first in the prompt, personaSuffix last.
    if spec.system_prompt.is_some() || spec.append_system_prompt.is_some() {
        let mut config = Map::new();
        if let Some(system) = &spec.system_prompt {
            config.insert("includeHarnessIdentity".into(), false.into());
            config.insert("personaPrefix".into(), system.clone().into());
            note(
                notes,
                "systemPrompt",
                Support::Approximated,
                "personaPrefix (harness identity off) in a --patch overlay; dsh tool guidance still follows it, and {{name}} groups interpolate",
            );
        } else {
            config.insert("personaPrefix".into(), HEADLESS_PERSONA_PREFIX.into());
        }
        if let Some(append) = &spec.append_system_prompt {
            config.insert("personaSuffix".into(), append.clone().into());
            note(
                notes,
                "appendSystemPrompt",
                Support::Native,
                "personaSuffix in a --patch overlay",
            );
        }
        patch.push(json!({ "id": "system-prompt", "config": config }));
    }

    if let Some(servers) = spec.servers() {
        let servers = servers_value(servers);
        let mut rows: Vec<Value> = Vec::new();
        let mut skipped: Vec<&str> = Vec::new();
        for (name, server) in js::entries(&servers) {
            match mcp_client_config(name, server) {
                None => skipped.push(name),
                Some(config) => rows.push(json!({
                    "id": format!("agent-call-mcp-{name}"),
                    "name": "@deepseek-ai/dsh-mcp-client",
                    "config": config,
                })),
            }
        }
        if !rows.is_empty() {
            patch.push(json!({ "insert": rows }));
        }
        let skipped_text = if skipped.is_empty() {
            String::new()
        } else {
            format!("; skipped (no command or url): {}", skipped.join(", "))
        };
        note(
            notes,
            "mcp.servers",
            Support::Approximated,
            format!(
                "rendered as dsh-mcp-client rows in a --patch overlay file (env stays off argv){skipped_text}"
            ),
        );
        if spec.mcp_strict() {
            note(
                notes,
                "mcp.strict",
                Support::Dropped,
                "dsh has no ignore-other-servers switch; profile mcp-client rows still load",
            );
        }
    }

    if !patch.is_empty() {
        // JSON is YAML, so the patch list needs no YAML serializer.
        temp_files.push(TempFile {
            name: PATCH_FILE.into(),
            content: js::stringify_pretty(&Value::Array(patch)),
            read_back: false,
        });
        argv.extend(["--patch".into(), format!("{TMP_TOKEN}/{PATCH_FILE}")]);
    }

    // `--json` prints an NDJSON event stream. It is used for both "json" (the
    // events are combined into one result) and "stream-json" (the events are
    // returned).
    if format != OutputFormat::Text {
        argv.push("--json".into());
        if format == OutputFormat::Json {
            note(
                notes,
                "output.format",
                Support::Approximated,
                "dsh --json emits NDJSON events; aggregated into a single result",
            );
        }
    }

    note_dropped_tool_set(
        notes,
        spec.tool_set(),
        "dsh has no exact tool set; use permissions.mode",
    );
    let mode = spec.mode().filter(|m| *m != PermissionMode::Default);
    if mode.is_some() && spec.resume().is_some() {
        // DSH_PERMISSION_MODE applies to new sessions only. A resumed session
        // keeps the permission it recorded, so setting it would claim a
        // posture dsh ignores.
        note(
            notes,
            "permissions.mode",
            Support::Dropped,
            "a resumed dsh session keeps the permission it was created with; DSH_PERMISSION_MODE applies to new sessions only",
        );
    } else if let Some(mode) = mode {
        let value = match mode {
            PermissionMode::ReadOnly => "read-only",
            PermissionMode::Bypass => "danger-full-access",
            _ => "workspace-write",
        };
        env.insert("DSH_PERMISSION_MODE".into(), value.into());
        match mode {
            PermissionMode::Edits => note(
                notes,
                "permissions.mode",
                Support::Approximated,
                "edits mapped to DSH_PERMISSION_MODE=workspace-write (also permits workspace commands)",
            ),
            PermissionMode::ReadOnly => note(
                notes,
                "permissions.mode",
                Support::Native,
                "DSH_PERMISSION_MODE=read-only (dsh ships no read-only preset: it must be configured, or the run fails)",
            ),
            _ => note(
                notes,
                "permissions.mode",
                Support::Native,
                format!("DSH_PERMISSION_MODE={value}"),
            ),
        }
    }
    if !spec.allow_tools().is_empty() {
        note(
            notes,
            "permissions.allowTools",
            Support::Dropped,
            "dsh has no per-tool allow rules; use permissions.mode",
        );
    }
    if !spec.deny_tools().is_empty() {
        note(
            notes,
            "permissions.denyTools",
            Support::Dropped,
            "dsh has no per-tool deny rules; use permissions.mode",
        );
    }

    if !spec.dirs().is_empty() {
        let cwd = spec
            .cwd
            .clone()
            .unwrap_or_else(|| std::env::current_dir().unwrap_or_default());
        for dir in spec.dirs() {
            argv.extend(["--add-dir".into(), resolve_path(&cwd, dir)]);
        }
        note(
            notes,
            "context.dirs",
            Support::Native,
            "--add-dir (relative dirs resolved against cwd; applies under workspace-write)",
        );
    }

    if let Some(resume) = spec.resume() {
        // The `=` form keeps an id that starts with `-` attached to the option.
        argv.push(format!("--session-id={resume}"));
        note(
            notes,
            "session.resume",
            Support::Native,
            "--session-id (adopts the persisted session; it must exist and share the cwd)",
        );
    } else if spec.continue_last() {
        note(
            notes,
            "session.continueLast",
            Support::Dropped,
            "dsh headless resumes only a named session (--session-id)",
        );
    }
    if spec.session_id().is_some() {
        note(
            notes,
            "session.id",
            Support::Dropped,
            "dsh assigns session ids itself; --session-id only adopts an existing one",
        );
    }
    if spec.no_persist() {
        note(
            notes,
            "session.persist",
            Support::Dropped,
            "dsh always persists sessions under $DSH_HOME",
        );
    }
    if spec.plugins.is_some() {
        note(
            notes,
            "plugins",
            Support::Dropped,
            "dsh has no session-only plugin flag",
        );
    }
    if spec.budget_usd.is_some() {
        note(
            notes,
            "budgetUsd",
            Support::Dropped,
            "dsh has no budget cap",
        );
    }
    if spec.max_turns().is_some() {
        note(
            notes,
            "limits.maxTurns",
            Support::Dropped,
            "dsh has no turn limit flag",
        );
    }

    argv.extend(spec.extra_args().iter().cloned());

    // The system prompts go in the system-prompt row, so neither is folded
    // into the prompt.
    let prompt = build_effective_prompt(
        spec,
        PromptEmulation {
            system_native: true,
            append_system_native: true,
            ..PromptEmulation::default()
        },
        notes,
    );
    // A lone `-` reads the task from stdin, keeping it out of argv.
    argv.push("-".into());

    planned.argv = argv;
    planned.stdin = Some(prompt);
    planned
}

/// Converts a common `mcpServers` entry to a dsh-mcp-client config.
/// `command` runs over stdio, `url` over Streamable HTTP (dsh has no SSE
/// transport).
fn mcp_client_config(name: &str, server: &Value) -> Option<Value> {
    let s = Some(server);
    if let Some(command) = as_str(get(s, &["command"])) {
        let mut config = Map::new();
        config.insert("serverName".into(), name.into());
        config.insert("transport".into(), "stdio".into());
        config.insert("command".into(), command.into());
        for key in ["args", "env", "cwd"] {
            if let Some(value) = get(s, &[key]) {
                config.insert(key.into(), value.clone());
            }
        }
        return Some(Value::Object(config));
    }
    if let Some(url) = as_str(get(s, &["url"])) {
        let mut config = Map::new();
        config.insert("serverName".into(), name.into());
        config.insert("transport".into(), "streamable-http".into());
        config.insert("url".into(), url.into());
        if let Some(headers) = get(s, &["headers"]) {
            config.insert("headers".into(), headers.clone());
        }
        return Some(Value::Object(config));
    }
    None
}

fn parse_deepseek(planned: &PlannedCall, raw: &RawProcessOutput) -> ParsedOutput {
    if planned.output_format == OutputFormat::Text {
        // Default mode: the final answer on stdout, `dsh: <code>: <message>`
        // on stderr when the run fails (exit 1).
        let mut parsed = ParsedOutput::text(js::trim(&raw.stdout));
        if let Some(code) = raw.exit_code.filter(|c| *c != 0) {
            parsed.is_error = Some(true);
            parsed.error_detail =
                Some(last_diagnostic(&raw.stderr).unwrap_or_else(|| format!("dsh exited {code}")));
        }
        return with_structured(planned, parsed);
    }

    let events = parse_json_lines(&raw.stdout);
    let mut text: Option<String> = None;
    let mut last_text: Option<String> = None;
    let mut session_id: Option<String> = None;
    let mut usage: Option<Usage> = None;
    let mut reason: Option<Value> = None;
    let mut error_detail: Option<String> = None;

    for event in &events {
        let e = Some(event);
        match as_str(get(e, &["type"])) {
            Some("session") => session_id = as_str(get(e, &["sessionId"])).map(str::to_string),
            Some("text") => {
                last_text = as_str(get(e, &["text"])).map(str::to_string).or(last_text);
            }
            Some("final") => text = as_str(get(e, &["text"])).map(str::to_string),
            Some("status") => match as_str(get(e, &["phase"])) {
                Some("step_end") => usage = add_usage(usage, get(e, &["usage"])),
                Some("turn_end") => reason = get(e, &["reason"]).cloned(),
                _ => {}
            },
            Some("error") => {
                // Raised outside a turn (bad --session-id, usage error): no
                // final follows.
                error_detail = Some(
                    as_str(get(e, &["message"]))
                        .unwrap_or("dsh reported an error")
                        .to_string(),
                );
            }
            _ => {}
        }
    }

    // A failure inside a turn still ends with `final` (often empty) and no
    // `error` event. The turn_end reason shows the failure.
    let reason = reason.as_ref();
    let kind = as_str(get(reason, &["kind"])).map(str::to_string);
    if error_detail.is_none()
        && let Some(kind) = kind.as_deref()
        && kind != "completed"
    {
        let code = as_str(get(reason, &["error", "code"]));
        let message = as_str(get(reason, &["error", "message"]));
        error_detail = Some(match (message, code) {
            (None, _) => format!("dsh turn ended: {kind}"),
            (Some(message), None) => message.to_string(),
            (Some(message), Some(code)) => format!("{code}: {message}"),
        });
    }
    if error_detail.is_none() && kind.is_none() {
        error_detail = Some("dsh --json ended without a turn_end event".into());
    }

    with_structured(
        planned,
        ParsedOutput {
            // `final` holds the whole answer. `text` events are capped at 8 KiB.
            text: js::trim(text.or(last_text).as_deref().unwrap_or("")).to_string(),
            session_id,
            usage,
            stop_reason: kind,
            is_error: Some(error_detail.is_some()),
            error_detail,
            events: Some(events),
            ..ParsedOutput::default()
        },
    )
}

/// The last `dsh: ...` diagnostic on stderr, without its prefix.
fn last_diagnostic(stderr: &str) -> Option<String> {
    let mut found = None;
    for line in stderr.split('\n') {
        if let Some(rest) = line.strip_prefix("dsh: ")
            && !line.starts_with("dsh: reasoning:")
        {
            found = Some(js::trim(rest).to_string());
        }
    }
    found
}

/// Usage arrives per step (`status` step_end), already summed over a step's
/// retried attempts. The run total is the sum over steps.
fn add_usage(total: Option<Usage>, step: Option<&Value>) -> Option<Usage> {
    if !js::is_object(step) {
        return total;
    }
    let sum = |a: Option<f64>, b: Option<f64>| match (a, b) {
        (None, None) => None,
        (a, b) => Some(a.unwrap_or(0.0) + b.unwrap_or(0.0)),
    };
    let total = total.unwrap_or_default();
    Some(Usage {
        input_tokens: sum(total.input_tokens, as_num(get(step, &["inputTokens"]))),
        output_tokens: sum(total.output_tokens, as_num(get(step, &["outputTokens"]))),
        cache_read_tokens: sum(
            total.cache_read_tokens,
            as_num(get(step, &["cacheReadTokens"])),
        ),
        cache_write_tokens: sum(
            total.cache_write_tokens,
            as_num(get(step, &["cacheWriteTokens"])),
        ),
        total_tokens: sum(total.total_tokens, as_num(get(step, &["totalTokens"]))),
    })
}

/// Default-mode reasoning: each `dsh: reasoning:` heading opens a section on
/// stderr.
fn stderr_reasoning(stderr: &str) -> Vec<String> {
    let mut sections: Vec<String> = Vec::new();
    let mut current: Option<Vec<&str>> = None;
    for line in stderr.split('\n') {
        if line == "dsh: reasoning:" {
            if let Some(done) = current.take() {
                sections.push(done.join("\n"));
            }
            current = Some(Vec::new());
        } else if line.starts_with("dsh: ") {
            if let Some(done) = current.take() {
                sections.push(done.join("\n"));
            }
        } else if let Some(lines) = current.as_mut() {
            lines.push(line);
        }
    }
    if let Some(done) = current {
        sections.push(done.join("\n"));
    }
    sections
        .iter()
        .map(|s| js::trim(s).to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn deepseek_conversation(planned: &PlannedCall, raw: &RawProcessOutput) -> Conversation {
    let parsed = parse_deepseek(planned, raw);
    let mut messages = vec![ConversationMessage::new(
        Role::User,
        vec![Part::text(planned.stdin.clone().unwrap_or_default())],
    )];

    if planned.output_format == OutputFormat::Text {
        let mut parts: Vec<Part> = stderr_reasoning(&raw.stderr)
            .into_iter()
            .map(Part::reasoning)
            .collect();
        if !parsed.text.is_empty() {
            parts.push(Part::text(parsed.text.clone()));
        }
        if !parts.is_empty() {
            messages.push(ConversationMessage::new(Role::Assistant, parts));
        }
    } else {
        // One assistant message per step (reasoning, text, tool calls), with
        // the step's tool results in a following tool message.
        let mut assistant: Vec<Part> = Vec::new();
        let mut results: Vec<Part> = Vec::new();
        let mut saw_text = false;
        let flush = |messages: &mut Vec<ConversationMessage>,
                     assistant: &mut Vec<Part>,
                     results: &mut Vec<Part>| {
            if !assistant.is_empty() {
                messages.push(ConversationMessage::new(
                    Role::Assistant,
                    std::mem::take(assistant),
                ));
            }
            if !results.is_empty() {
                messages.push(ConversationMessage::new(
                    Role::Tool,
                    std::mem::take(results),
                ));
            }
        };
        for event in parsed.events.as_deref().unwrap_or_default() {
            let e = Some(event);
            match as_str(get(e, &["type"])) {
                Some(kind @ ("thinking" | "text")) => {
                    let Some(text) = as_str(get(e, &["text"])) else {
                        continue;
                    };
                    if !results.is_empty() {
                        flush(&mut messages, &mut assistant, &mut results);
                    }
                    if kind == "thinking" {
                        assistant.push(Part::reasoning(text));
                    } else {
                        assistant.push(Part::text(text));
                        saw_text = true;
                    }
                }
                Some("tool_call") => {
                    if !results.is_empty() {
                        flush(&mut messages, &mut assistant, &mut results);
                    }
                    assistant.push(Part::ToolCall {
                        call_id: as_str(get(e, &["callId"])).map(str::to_string),
                        name: as_str(get(e, &["tool"])).unwrap_or("unknown").to_string(),
                        input: get(e, &["input"]).cloned(),
                    });
                }
                Some("tool_result") => results.push(Part::ToolResult {
                    call_id: as_str(get(e, &["callId"])).map(str::to_string),
                    name: None,
                    output: get(e, &["result"]).cloned(),
                    is_error: Some(js::is_str(get(e, &["status"]), "error")),
                }),
                Some("status") if js::is_str(get(e, &["phase"]), "step_end") => {
                    flush(&mut messages, &mut assistant, &mut results);
                }
                _ => {}
            }
        }
        flush(&mut messages, &mut assistant, &mut results);
        // No text event was committed: still record the final answer.
        if !saw_text && !parsed.text.is_empty() {
            messages.push(ConversationMessage::new(
                Role::Assistant,
                vec![Part::text(parsed.text.clone())],
            ));
        }
    }

    let format = if planned.output_format == OutputFormat::Text {
        "deepseek/text"
    } else {
        "deepseek/json-events"
    };
    let data = match parsed.events {
        Some(events) if !events.is_empty() => Value::Array(events),
        _ => Value::String(raw.stdout.clone()),
    };
    let mut conversation = Conversation::new(
        "deepseek",
        messages,
        RawTranscript {
            format: format.into(),
            data,
        },
    );
    conversation.session_id = parsed.session_id;
    conversation.usage = parsed.usage;
    conversation.stop_reason = if parsed.is_error == Some(true) {
        Some("error".into())
    } else {
        parsed.stop_reason
    };
    conversation
}

impl AgentAdapter for DeepseekAdapter {
    command_methods!("deepseek");

    fn plan(&self, spec: &AgentCallSpec) -> Result<PlannedCall, PlanError> {
        refuse_locked("deepseek", spec)?;
        Ok(plan_deepseek(&self.command, spec))
    }

    fn parse_result(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<ParsedOutput, ParseError> {
        Ok(parse_deepseek(planned, raw))
    }

    fn to_conversation(
        &self,
        planned: &PlannedCall,
        raw: &RawProcessOutput,
    ) -> Result<Option<Conversation>, ParseError> {
        Ok(Some(deepseek_conversation(planned, raw)))
    }
}
