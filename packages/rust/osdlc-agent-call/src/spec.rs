//! The description of one headless agent call, the same for every agent.
//!
//! A spec says what you want: prompt, permission posture, context, output
//! shape and session behaviour. It does not say how a particular CLI expresses
//! it. Each built-in adapter translates the spec into a command line on a
//! best-effort basis and records every approximation as a
//! [`CapabilityNote`](crate::CapabilityNote). Custom and template adapters
//! note `permissions.mode`, `permissions.tools` and the fields they fold into
//! the prompt, except `context.text`. They do not note other fields that the
//! `args` builder leaves out.
//!
//! Every type here serializes with the TypeScript twin's field names
//! (`allowTools`, `continueLast`, ...), so a spec written as JSON for one
//! reads in the other.

use std::fmt;
use std::path::PathBuf;
use std::str::FromStr;

use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{Map, Value};

use crate::models::EffortLevel;

/// The adapters shipped with this crate. A custom adapter may use any name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentName {
    /// Claude Code (`claude -p`).
    Claude,
    /// OpenAI Codex CLI (`codex exec`).
    Codex,
    /// Google Antigravity CLI (`agy`).
    Antigravity,
    /// opencode (`opencode run`).
    Opencode,
    /// GitHub Copilot CLI (`copilot`).
    Copilot,
    /// pi coding agent (`pi`).
    Pi,
    /// Qwen Code (`qwen`).
    Qwen,
    /// Factory Droid (`droid exec`).
    Droid,
    /// Cursor Agent CLI (`agent -p`).
    Cursor,
    /// DeepSeek Harness (`dsh --profile headless`).
    Deepseek,
}

impl AgentName {
    /// The name as the TypeScript twin and the command line spell it.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Antigravity => "antigravity",
            Self::Opencode => "opencode",
            Self::Copilot => "copilot",
            Self::Pi => "pi",
            Self::Qwen => "qwen",
            Self::Droid => "droid",
            Self::Cursor => "cursor",
            Self::Deepseek => "deepseek",
        }
    }
}

impl fmt::Display for AgentName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// A name that is not one of [`BUILTIN_AGENTS`](crate::BUILTIN_AGENTS).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("unknown agent \"{0}\"")]
pub struct UnknownAgent(pub String);

impl FromStr for AgentName {
    type Err = UnknownAgent;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        crate::registry::BUILTIN_AGENTS
            .iter()
            .copied()
            .find(|name| name.as_str() == s)
            .ok_or_else(|| UnknownAgent(s.to_string()))
    }
}

/// Permission posture, ordered from most to least restricted.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PermissionMode {
    /// The agent may read but not change anything.
    ReadOnly,
    /// The agent's own default posture.
    Default,
    /// File edits are pre-approved. Shell and network still need approval,
    /// which a headless run denies since nothing prompts.
    Edits,
    /// Edits and workspace-scoped commands are pre-approved, inside whatever
    /// sandbox the agent offers.
    FullAuto,
    /// Skip all approvals and sandboxing. Dangerous: use it only in an
    /// environment sandboxed from outside.
    Bypass,
}

impl PermissionMode {
    /// The mode as it is spelled on the wire, such as `read-only`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ReadOnly => "read-only",
            Self::Default => "default",
            Self::Edits => "edits",
            Self::FullAuto => "full-auto",
            Self::Bypass => "bypass",
        }
    }
}

/// Permission posture for a call: a mode, plus per-tool rules where the CLI
/// has them.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionSpec {
    /// The posture.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<PermissionMode>,
    /// Tool patterns to pre-approve. Passed through verbatim where the agent
    /// supports tool rules: claude's `--allowedTools`, copilot's
    /// `--allow-tool` and qwen's `--allowed-tools`. pi and droid take tool
    /// names, and cursor gets claude-style names translated to its own rules in
    /// `.cursor/cli.json`. The other built-in adapters record it as dropped.
    /// Each agent has its own tool names.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_tools: Option<Vec<String>>,
    /// Tool patterns to deny, passed through the same way as `allow_tools`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deny_tools: Option<Vec<String>>,
    /// The exact set of built-in tools the agent has at all, so a tool outside
    /// it is not offered to the model (unlike `allow_tools`, which only
    /// pre-approves). Empty means no tools. Only claude has the flag; the
    /// other adapters note it as dropped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<String>>,
    /// Hold a [`ReadOnly`](PermissionMode::ReadOnly) call to a locked-down
    /// posture, for an agent that judges text or a repository you do not
    /// trust. The agent has only the tools that read files, and reads only the
    /// working directory and `context.dirs`. No user, project or local
    /// settings, hooks, MCP servers, plugins, skills or instruction files are
    /// loaded, and a call that would ask is denied.
    ///
    /// It is a security boundary, so it is never approximated. Planning fails
    /// with [`PlanError::LockedRefused`](crate::PlanError::LockedRefused) for
    /// an agent that cannot express it (only claude can), without mode
    /// `read-only`, and for a field that would loosen it: `allow_tools`, a
    /// `tools` entry other than `Read`, `Grep` and `Glob`, `mcp.servers`,
    /// `plugins`, `session.resume`, `session.continue_last` and `extra_args`.
    /// It also fails for a `context.files` entry outside `cwd` and
    /// `context.dirs`, which the agent could not read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locked: Option<bool>,
}

/// What the agent should know about beyond the prompt.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextSpec {
    /// Files the agent should consider: attached with a flag where the CLI
    /// has one, else listed in a prompt preamble.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<Vec<String>>,
    /// Extra directories the agent may access (`--add-dir` or its equivalent).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dirs: Option<Vec<String>>,
    /// Free text prepended to the prompt on every agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

/// The shape of the CLI's output.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum OutputFormat {
    /// The final answer as plain text.
    Text,
    /// One machine-readable envelope with metadata.
    Json,
    /// Line-delimited JSON events as the run progresses.
    StreamJson,
}

impl OutputFormat {
    /// `text`, `json` or `stream-json`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Json => "json",
            Self::StreamJson => "stream-json",
        }
    }
}

/// The output shape a call asks for.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputSpec {
    /// When `None`, adapters default to their richest aggregate format, so
    /// usage, cost and session metadata can be captured.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<OutputFormat>,
    /// JSON Schema the final answer must satisfy: a flag where the CLI has
    /// one, else an instruction in the prompt. The parsed value goes in
    /// [`ParsedOutput::structured`](crate::ParsedOutput::structured).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schema: Option<Map<String, Value>>,
}

/// Session behaviour: pin an id, resume, continue the last session, or keep
/// the run off disk.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSpec {
    /// Pin the new session's id (claude, copilot, pi, qwen; droid and cursor
    /// approximate it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// Resume an existing session or thread by id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume: Option<String>,
    /// Resume the most recent session instead of naming one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub continue_last: Option<bool>,
    /// `Some(false)` keeps the run off disk where supported.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persist: Option<bool>,
}

/// MCP servers to expose to the agent for this call.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpSpec {
    /// Servers in the common `mcpServers` shape: name to `{command, args?,
    /// env?}` or `{url}`, in the order given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub servers: Option<IndexMap<String, Map<String, Value>>>,
    /// Use only these servers and ignore user and project config (claude and
    /// qwen; copilot approximates it). It has no effect without `servers`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strict: Option<bool>,
}

/// Plugins for this session only (claude; copilot and cursor load `dirs` only).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PluginSpec {
    /// Plugin directories, loaded with `--plugin-dir`.
    pub dirs: Vec<String>,
    /// Installed plugin ids (`name@marketplace`) to turn off through `--settings`.
    pub disable: Vec<String>,
}

/// Caps on how much work the agent may do in one call.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    /// Most agent turns for the call (claude `--max-turns`, qwen
    /// `--max-session-turns`). The other built-in adapters record it as
    /// dropped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_turns: Option<u32>,
}

/// Which of the parent's environment variables the agent process inherits.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum InheritEnv {
    /// Every one (the default). Written `"all"`.
    #[default]
    All,
    /// Only the named ones. It does not add the basics a CLI needs, so put
    /// [`BASELINE_ENV`](crate::BASELINE_ENV) in it and add the agent's own key.
    /// An entry that ends in `*` keeps every name that starts with what comes
    /// before it: `LC_*` keeps `LC_ALL` and `LC_TIME`.
    Only(Vec<String>),
}

impl InheritEnv {
    /// Only these names.
    pub fn only<I, S>(names: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        Self::Only(names.into_iter().map(Into::into).collect())
    }
}

impl Serialize for InheritEnv {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::All => s.serialize_str("all"),
            Self::Only(names) => names.serialize(s),
        }
    }
}

impl<'de> Deserialize<'de> for InheritEnv {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Raw {
            Word(String),
            List(Vec<String>),
        }
        match Raw::deserialize(d)? {
            Raw::Word(w) if w == "all" => Ok(Self::All),
            Raw::Word(w) => Err(serde::de::Error::custom(format!(
                "inheritEnv must be \"all\" or a list of names, got \"{w}\""
            ))),
            Raw::List(names) => Ok(Self::Only(names)),
        }
    }
}

/// One agent call. Only `prompt` is required:
/// `AgentCallSpec::new("...")`, or struct update over `Default`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCallSpec {
    /// The task.
    pub prompt: String,
    /// Concrete model id or alias for the target agent, passed through as given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Reasoning effort; each agent's mapping is in the README capability map.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<EffortLevel>,
    /// MCP servers for this call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp: Option<McpSpec>,
    /// Plugins for this session only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugins: Option<PluginSpec>,
    /// Replace the agent's system prompt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system_prompt: Option<String>,
    /// Append to the agent's system prompt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub append_system_prompt: Option<String>,
    /// Permission posture and tool rules.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permissions: Option<PermissionSpec>,
    /// Files, directories and text beyond the prompt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<ContextSpec>,
    /// Output format and schema.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<OutputSpec>,
    /// Session behaviour.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<SessionSpec>,
    /// Caps on the agent's work.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limits: Option<Limits>,
    /// Hard dollar cap where supported (claude `--max-budget-usd`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub budget_usd: Option<f64>,
    /// Working directory for the agent process.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<PathBuf>,
    /// Extra environment variables for the agent process.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<IndexMap<String, String>>,
    /// Which of the parent's variables the agent inherits (default all).
    ///
    /// The environment is built in this order, a later step winning: parent,
    /// this filter, `unset_env`, `env`, then the variables the adapter sets for
    /// a spec field, such as `OPENCODE_PERMISSION` for `permissions.mode`
    /// (copilot adds its directory to a `COPILOT_CUSTOM_INSTRUCTIONS_DIRS` in
    /// `env`). A bare binary name needs `PATH` in the result, or the call fails
    /// with `spawn-failed`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inherit_env: Option<InheritEnv>,
    /// Names the agent process must not inherit, such as `GH_TOKEN`. An entry
    /// that ends in `*` is a prefix, as in [`InheritEnv::Only`]. An explicit
    /// `env` value can set a removed name again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unset_env: Option<Vec<String>>,
    /// Kill the process after this many milliseconds (SIGTERM, then SIGKILL
    /// after 5 s). `0` means no timeout, as the TypeScript twin reads a value
    /// that is not above 0.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
    /// Cap each output stream, stdout and stderr, at this many bytes read. A
    /// stream that passes it stops the process group as a timeout does, and
    /// the result is `ok: false` with reason `output-limit`; the output read
    /// so far is kept, cut to the cap on a UTF-8 character boundary. `None`
    /// means no cap. `Some(0)` makes [`call_agent`](crate::call_agent) refuse
    /// the call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_output_bytes: Option<u64>,
    /// Appended verbatim to the end of the built argv.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra_args: Option<Vec<String>>,
}

impl AgentCallSpec {
    /// A spec with only a prompt.
    pub fn new(prompt: impl Into<String>) -> Self {
        Self {
            prompt: prompt.into(),
            ..Self::default()
        }
    }

    pub(crate) fn format(&self) -> Option<OutputFormat> {
        self.output.as_ref().and_then(|o| o.format)
    }

    pub(crate) fn schema(&self) -> Option<&Map<String, Value>> {
        self.output.as_ref().and_then(|o| o.schema.as_ref())
    }

    pub(crate) fn mode(&self) -> Option<PermissionMode> {
        self.permissions.as_ref().and_then(|p| p.mode)
    }

    pub(crate) fn allow_tools(&self) -> &[String] {
        self.permissions
            .as_ref()
            .and_then(|p| p.allow_tools.as_deref())
            .unwrap_or_default()
    }

    pub(crate) fn deny_tools(&self) -> &[String] {
        self.permissions
            .as_ref()
            .and_then(|p| p.deny_tools.as_deref())
            .unwrap_or_default()
    }

    pub(crate) fn tool_set(&self) -> Option<&[String]> {
        self.permissions.as_ref().and_then(|p| p.tools.as_deref())
    }

    pub(crate) fn locked(&self) -> bool {
        self.permissions.as_ref().and_then(|p| p.locked) == Some(true)
    }

    pub(crate) fn files(&self) -> &[String] {
        self.context
            .as_ref()
            .and_then(|c| c.files.as_deref())
            .unwrap_or_default()
    }

    pub(crate) fn dirs(&self) -> &[String] {
        self.context
            .as_ref()
            .and_then(|c| c.dirs.as_deref())
            .unwrap_or_default()
    }

    pub(crate) fn servers(&self) -> Option<&IndexMap<String, Map<String, Value>>> {
        self.mcp.as_ref().and_then(|m| m.servers.as_ref())
    }

    pub(crate) fn mcp_strict(&self) -> bool {
        self.mcp.as_ref().and_then(|m| m.strict) == Some(true)
    }

    pub(crate) fn session_id(&self) -> Option<&str> {
        self.session.as_ref().and_then(|s| s.id.as_deref())
    }

    pub(crate) fn resume(&self) -> Option<&str> {
        self.session.as_ref().and_then(|s| s.resume.as_deref())
    }

    pub(crate) fn continue_last(&self) -> bool {
        self.session.as_ref().and_then(|s| s.continue_last) == Some(true)
    }

    pub(crate) fn no_persist(&self) -> bool {
        self.session.as_ref().and_then(|s| s.persist) == Some(false)
    }

    pub(crate) fn max_turns(&self) -> Option<u32> {
        self.limits.as_ref().and_then(|l| l.max_turns)
    }

    pub(crate) fn extra_args(&self) -> &[String] {
        self.extra_args.as_deref().unwrap_or_default()
    }

    pub(crate) fn env_map(&self) -> IndexMap<String, String> {
        self.env.clone().unwrap_or_default()
    }
}
