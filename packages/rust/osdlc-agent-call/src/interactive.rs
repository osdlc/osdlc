//! The interactive command line of each CLI: the bare CLI with a first
//! message, for a session a person sits in. The headless adapters
//! (`claude -p`, `codex exec`) plan a call whose output a program reads; this
//! is the other mode, kept here so one crate knows every flag of each CLI.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::adapters::claude::{claude_plugin_argv, claude_resume_flag};
use crate::js;
use crate::model_args::{ModelArgsRefused, ModelChoice, model_args};
use crate::spec::PluginSpec;

/// Session flags only `claude` takes; a caller can store them to resume with
/// the same flags.
///
/// Experimental: part of the launch-argv helpers, which may change in a
/// minor release.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeSessionFlags {
    /// Text for `claude --append-system-prompt`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub append_system_prompt: Option<String>,
    /// Session-only plugins (`claude --plugin-dir` / `--settings`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugins: Option<PluginSpec>,
    /// The shell command Claude's hooks run; set, it adds the hook settings
    /// of [`claude_hook_settings`] to every launch and resume, since
    /// `--settings` is not persisted with the session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hook_command: Option<String>,
    /// Tools the session may use without asking, in every turn (`claude
    /// --allowedTools`). An empty list adds no flag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed_tools: Option<Vec<String>>,
}

/// [`ClaudeSessionFlags`] plus what only a fresh launch passes: the session
/// id to preset.
///
/// Experimental: part of the launch-argv helpers, which may change in a
/// minor release.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeLaunchFlags {
    /// The session flags.
    #[serde(flatten)]
    pub session: ClaudeSessionFlags,
    /// The session id to preset (`claude --session-id`), so the id and
    /// transcript are known at launch. Never with a resume.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub harness_session_id: Option<String>,
}

/// How one Claude hook event is subscribed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClaudeHookSpec {
    /// The hook runs `async`; false only where it must finish its write
    /// before Claude exits.
    pub is_async: bool,
    /// Claude's tool-name matcher; without one the hook runs for every
    /// occurrence of the event.
    pub matcher: Option<&'static str>,
}

const fn hook(is_async: bool, matcher: Option<&'static str>) -> ClaudeHookSpec {
    ClaudeHookSpec { is_async, matcher }
}

/// The Claude Code hook events a launch subscribes to, in order. Everything
/// is async except `SessionEnd`, which has to finish its write before Claude
/// exits. `PreToolUse` is matched to `AskUserQuestion` alone: that question
/// is what leaves a session waiting on a person.
///
/// Experimental: part of the launch-argv helpers, which may change in a
/// minor release.
pub const CLAUDE_HOOK_EVENTS: [(&str, ClaudeHookSpec); 14] = [
    ("SessionStart", hook(true, None)),
    ("UserPromptSubmit", hook(true, None)),
    ("PreToolUse", hook(true, Some("AskUserQuestion"))),
    ("PermissionRequest", hook(true, None)),
    ("PostToolUse", hook(true, None)),
    ("PostToolUseFailure", hook(true, None)),
    ("Stop", hook(true, None)),
    ("StopFailure", hook(true, None)),
    ("SubagentStart", hook(true, None)),
    ("SubagentStop", hook(true, None)),
    ("Notification", hook(true, None)),
    ("PreCompact", hook(true, None)),
    ("PostModelSwitch", hook(true, None)),
    ("SessionEnd", hook(false, None)),
];

/// Seconds `SessionEnd`'s hook may run; Claude's default budget for it is
/// 1.5 s.
const SESSION_END_HOOK_TIMEOUT_S: u32 = 10;

/// The `{"hooks": ...}` settings object that runs `command` for every
/// [`CLAUDE_HOOK_EVENTS`] event.
///
/// Experimental: part of the launch-argv helpers, which may change in a
/// minor release.
pub fn claude_hook_settings(command: &str) -> Value {
    let mut hooks = Map::new();
    for (name, spec) in CLAUDE_HOOK_EVENTS {
        let inner = if spec.is_async {
            json!({ "type": "command", "command": command, "async": true })
        } else {
            json!({ "type": "command", "command": command, "timeout": SESSION_END_HOOK_TIMEOUT_S })
        };
        let mut entry = Map::new();
        if let Some(matcher) = spec.matcher {
            entry.insert("matcher".into(), matcher.into());
        }
        entry.insert("hooks".into(), Value::Array(vec![inner]));
        hooks.insert(name.into(), Value::Array(vec![Value::Object(entry)]));
    }
    json!({ "hooks": hooks })
}

/// The plugin argv with the hook settings merged into its `--settings`
/// value, or a `--settings` of their own when the plugins brought none.
fn with_hook_settings(mut plugin_argv: Vec<String>, command: Option<&str>) -> Vec<String> {
    let Some(command) = command else {
        return plugin_argv;
    };
    let hooks = claude_hook_settings(command);
    let Some(at) = plugin_argv.iter().position(|a| a == "--settings") else {
        plugin_argv.extend(["--settings".into(), js::stringify(&hooks)]);
        return plugin_argv;
    };
    let mut merged = match plugin_argv
        .get(at + 1)
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
    {
        Some(Value::Object(map)) => map,
        _ => Map::new(),
    };
    if let Value::Object(hooks) = hooks {
        for (key, value) in hooks {
            merged.insert(key, value);
        }
    }
    if let Some(slot) = plugin_argv.get_mut(at + 1) {
        *slot = js::stringify(&Value::Object(merged));
    }
    plugin_argv
}

/// The argv for [`ClaudeLaunchFlags`], shared by the launches and
/// [`claude_resume_argv`]. `--allowedTools` is variadic, so what a caller
/// appends after this argv must start with an option or `--`.
///
/// Experimental: part of the launch-argv helpers, which may change in a
/// minor release.
pub fn claude_session_argv(flags: &ClaudeLaunchFlags) -> Vec<String> {
    let session = &flags.session;
    let plugin_argv = session
        .plugins
        .as_ref()
        .map(claude_plugin_argv)
        .unwrap_or_default();
    let mut argv = Vec::new();
    if let Some(id) = &flags.harness_session_id {
        argv.extend(["--session-id".to_string(), id.clone()]);
    }
    argv.extend(with_hook_settings(
        plugin_argv,
        session.hook_command.as_deref(),
    ));
    // One value, comma-joined: `--allowedTools` takes several, and would take
    // a bare argument after it as one more tool.
    if let Some(tools) = session.allowed_tools.as_ref().filter(|t| !t.is_empty()) {
        argv.extend(["--allowedTools".to_string(), tools.join(",")]);
    }
    if let Some(append) = &session.append_system_prompt {
        argv.extend(["--append-system-prompt".to_string(), append.clone()]);
    }
    argv
}

/// `claude --resume=<id>` plus the launch's session flags, so a resumed
/// session keeps its plugins, hooks, allowed tools and prompt pin. Does not
/// validate `id`; [`claude_resume_flag`] binds it with `=`.
///
/// Experimental: part of the launch-argv helpers, which may change in a
/// minor release.
pub fn claude_resume_argv(id: &str, flags: &ClaudeSessionFlags) -> Vec<String> {
    let mut argv = vec![claude_resume_flag(id)];
    argv.extend(claude_session_argv(&ClaudeLaunchFlags {
        session: flags.clone(),
        harness_session_id: None,
    }));
    argv
}

/// What an interactive launch is handed.
///
/// Experimental: part of the launch-argv helpers, which may change in a
/// minor release.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InteractiveSpec {
    /// The CLI, a name on PATH or an absolute path.
    pub binary: String,
    /// The first message. Placed so a prompt starting with `-` is never read
    /// as a flag.
    pub prompt: String,
    /// The launch mode, model and effort flags ([`model_args`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choice: Option<ModelChoice>,
    /// Flags only `claude` takes; other tools ignore them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claude: Option<ClaudeLaunchFlags>,
    /// Argv a per-launch observation adds; it sits before the prompt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub injected: Option<Vec<String>>,
}

/// Why no interactive argv could be built.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[non_exhaustive]
pub enum InteractiveError {
    /// The tool has no interactive launch here.
    #[error("'{0}' has no interactive launch")]
    NoInteractiveLaunch(String),
    /// The tool has no flags for the spec's model or effort.
    #[error(transparent)]
    ModelArgs(#[from] ModelArgsRefused),
}

const INTERACTIVE_TOOLS: [&str; 5] = ["claude", "codex", "cursor", "pi", "opencode"];

/// Whether an interactive argv can be built for `tool`.
///
/// Experimental: part of the launch-argv helpers, which may change in a
/// minor release.
pub fn has_interactive_argv(tool: &str) -> bool {
    INTERACTIVE_TOOLS.contains(&tool)
}

/// The argv that opens `tool` interactively with `spec.prompt` as its first
/// message, guarded behind a `--` end-of-options marker so a prompt starting
/// with `-` (or naming a subcommand) is never read as one. opencode's bare
/// positional is the project directory, so its first message goes in
/// `--prompt=<message>`. claude's session flags sit before the guard.
///
/// # Errors
/// [`InteractiveError`] for a tool with no interactive launch, or a `choice`
/// the tool has no model or effort flags for (it is never dropped).
///
/// Experimental: part of the launch-argv helpers, which may change in a
/// minor release.
pub fn interactive_argv(
    tool: &str,
    spec: &InteractiveSpec,
) -> Result<Vec<String>, InteractiveError> {
    if !has_interactive_argv(tool) {
        return Err(InteractiveError::NoInteractiveLaunch(tool.to_string()));
    }
    let model = model_args(tool, &spec.choice.clone().unwrap_or_default())?;
    let injected = spec.injected.clone().unwrap_or_default();
    let mut argv = vec![spec.binary.clone()];
    argv.extend(model);
    match tool {
        "claude" => {
            argv.extend(claude_session_argv(
                &spec.claude.clone().unwrap_or_default(),
            ));
            argv.extend(injected);
            argv.extend(["--".to_string(), spec.prompt.clone()]);
        }
        "opencode" => {
            argv.extend(injected);
            argv.push(format!("--prompt={}", spec.prompt));
        }
        _ => {
            argv.extend(injected);
            argv.extend(["--".to_string(), spec.prompt.clone()]);
        }
    }
    Ok(argv)
}
