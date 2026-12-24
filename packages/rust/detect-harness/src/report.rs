//! The catalog [`crate::detect`] returns: one [`HarnessReport`] per harness.
//!
//! A report keeps each harness's own vocabulary (hook events as the harness
//! spells them) and puts provenance on every fact: the scope it came from and
//! the file that said it. Every field is always present. A harness that has no
//! such thing, or a provider that does not read it yet, reports it empty.
//!
//! The types serialize to the JSON the TypeScript package's schemas describe,
//! with the same field names, so a report round-trips between the languages.

use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Number;

pub use crate::locations::Scope;

/// How [`crate::detect`] ran.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DetectMode {
    /// Read the machine and the project.
    #[default]
    Full,
    /// Read the project's files only: no home folder, no system folder, no
    /// install probe and no sign-in evidence.
    Project,
}

/// How an install was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum InstallHow {
    /// The binary is on `PATH`.
    #[serde(rename = "PATH")]
    Path,
    /// A macOS app bundle, with no CLI on `PATH`.
    #[serde(rename = "app bundle")]
    AppBundle,
}

/// Whether the harness's program is on this machine.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Install {
    /// The binary looked for, or `None` for a provider that names none.
    pub binary: Option<String>,
    /// False in `project` mode, where nothing about the machine is read.
    pub probed: bool,
    /// Whether it was found.
    pub found: bool,
    /// Where.
    pub path: Option<String>,
    /// How.
    pub how: Option<InstallHow>,
    /// From `<binary> --version`; only when `allow_exec` is set.
    pub version: Option<String>,
}

/// A folder the harness keeps its files in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigDir {
    /// The location table's base name: `config`, `managed`, `data`.
    pub name: String,
    /// The folder.
    pub path: String,
    /// The environment variable that moved it, or `None` for the default.
    pub env_var: Option<String>,
    /// Whether it exists.
    pub exists: bool,
}

/// How a file read went.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceStatus {
    /// Read and parsed.
    Parsed,
    /// Not there.
    Absent,
    /// There, but unreadable or malformed.
    Error,
}

/// A config file the provider looked at.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Source {
    /// The file.
    pub path: String,
    /// Its scope.
    pub scope: Scope,
    /// The location role: `settings`, `mcp`, `hooks`, `plugin-registry`, ...
    pub kind: String,
    /// How the read went.
    pub status: SourceStatus,
    /// The error, for status `error`.
    pub error: Option<String>,
    /// Precedence among sources of one kind; higher wins. `None` where nothing competes.
    pub rank: Option<i64>,
}

/// An installed or enabled plugin.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plugin {
    /// `<name>@<marketplace>`, or `<name>`.
    pub id: String,
    /// The name.
    pub name: String,
    /// The marketplace.
    pub marketplace: Option<String>,
    /// The install scope, or for a plugin only named in settings, the deciding file's scope.
    pub scope: Scope,
    /// The project a project or local install is for.
    pub project_path: Option<String>,
    /// The installed version.
    pub version: Option<String>,
    /// The install folder.
    pub install_path: Option<String>,
    /// The commit installed.
    pub git_commit_sha: Option<String>,
    /// In the install registry; `None` when the registry was not read (`project` mode).
    pub installed: Option<bool>,
    /// The effective `enabledPlugins` value; `None` when no file read decides it.
    pub enabled: Option<bool>,
    /// The settings file that decided `enabled`.
    pub enabled_source: Option<String>,
    /// The file this entry came from: the install registry or a settings file.
    pub source: String,
}

/// A known plugin marketplace.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Marketplace {
    /// The name.
    pub name: String,
    /// `github`, `git`, `directory`, `url`, ... as the file spells it.
    pub source_kind: Option<String>,
    /// A folder source.
    pub path: Option<String>,
    /// A URL source, redacted unless `include_values`.
    pub url: Option<String>,
    /// A GitHub source.
    pub repo: Option<String>,
    /// Where it is installed.
    pub install_location: Option<String>,
    /// Its scope.
    pub scope: Scope,
    /// The file that names it.
    pub source: String,
}

/// A skill, command or agent definition.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    /// The name.
    pub name: String,
    /// The `description` front matter field.
    pub description: Option<String>,
    /// The `argument-hint` front matter field, such as `[pr-number]`: what to
    /// type after `/<name>`. `None` when the file sets none.
    pub argument_hint: Option<String>,
    /// The defining file (`SKILL.md`, `<name>.md`).
    pub path: String,
    /// Its scope.
    pub scope: Scope,
    /// `user`, `project`, `local`, `managed`, or `plugin:<id>`.
    pub origin: String,
    /// True when a plugin manager put it there, so editing it in place is lost on update.
    pub manager_owned: bool,
    /// The markdown body; only with `read_contents`.
    pub body: Option<String>,
}

/// Whether the harness will run a hook. Only Codex records approval.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HookTrust {
    /// Approved, and unchanged since.
    Trusted,
    /// Approved, and changed since.
    Modified,
    /// Never approved, or disabled.
    Untrusted,
}

/// One hook handler.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hook {
    /// The event as the harness spells it (`PreToolUse`, `stop`).
    pub event: String,
    /// The matcher.
    pub matcher: Option<String>,
    /// `command`, `prompt`, ... as written; `command` when the file omits it.
    #[serde(rename = "type")]
    pub kind: String,
    /// The command, as written.
    pub command: Option<String>,
    /// The timeout, as written.
    pub timeout: Option<Number>,
    /// Its scope.
    pub scope: Scope,
    /// `user`, `project`, `local`, `managed`, or `plugin:<id>`.
    pub origin: String,
    /// The file it came from.
    pub source: String,
    /// Codex's approval state; `None` for a harness with no approval step, or in `project` mode.
    pub trust: Option<HookTrust>,
}

/// An MCP server's transport.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum McpTransport {
    /// A local process.
    #[default]
    Stdio,
    /// Streamable HTTP.
    Http,
    /// Server-sent events.
    Sse,
}

/// An MCP server. `env` and `headers` values, URL credentials and
/// secret-looking `args` are redacted unless `include_values`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpServer {
    /// The name.
    pub name: String,
    /// The transport.
    pub transport: McpTransport,
    /// stdio: the program.
    pub command: Option<String>,
    /// stdio: its arguments.
    pub args: Vec<String>,
    /// stdio: its environment, in file order.
    pub env: IndexMap<String, String>,
    /// http and sse: the endpoint.
    pub url: Option<String>,
    /// http and sse: request headers, in file order.
    pub headers: IndexMap<String, String>,
    /// Its scope.
    pub scope: Scope,
    /// `user`, `project`, `local`, `managed`, or `plugin:<id>`.
    pub origin: String,
    /// The file it came from.
    pub source: String,
    /// False when the harness would not start the server: an unapproved or
    /// rejected `.mcp.json` server, a server turned off by `managed-mcp.json`,
    /// a disabled Codex server, or a server replaced by a same-named one from
    /// a higher scope or declared later in its plugin.
    pub active: bool,
}

/// Whether a permission rule allows, denies or asks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PermissionKind {
    /// Allow.
    Allow,
    /// Deny.
    Deny,
    /// Ask.
    Ask,
}

/// One permission rule, with the scope it came from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PermissionRule {
    /// Allow, deny or ask.
    pub kind: PermissionKind,
    /// The rule, as written.
    pub rule: String,
    /// Its scope.
    pub scope: Scope,
    /// The file it came from.
    pub source: String,
}

/// The permission rules of every scope (they add up), and the winning default mode.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Permissions {
    /// The rules, scope by scope from the lowest.
    pub rules: Vec<PermissionRule>,
    /// The winning `defaultMode`.
    pub default_mode: Option<String>,
    /// The file that set it.
    pub default_mode_source: Option<String>,
}

/// An instruction file the harness loads (`CLAUDE.md`, `AGENTS.md`, a rules file).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Instruction {
    /// The file.
    pub path: String,
    /// Its scope.
    pub scope: Scope,
}

/// Whether the harness is signed in: `true`, `false` or `"unknown"` on the wire.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum SignedIn {
    /// Positive evidence.
    Yes,
    /// Known not to be. No built-in provider reports it.
    No,
    /// No positive evidence. A missing file proves nothing.
    #[default]
    Unknown,
}

impl Serialize for SignedIn {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            SignedIn::Yes => s.serialize_bool(true),
            SignedIn::No => s.serialize_bool(false),
            SignedIn::Unknown => s.serialize_str("unknown"),
        }
    }
}

impl<'de> Deserialize<'de> for SignedIn {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        match serde_json::Value::deserialize(d)? {
            serde_json::Value::Bool(true) => Ok(SignedIn::Yes),
            serde_json::Value::Bool(false) => Ok(SignedIn::No),
            serde_json::Value::String(s) if s == "unknown" => Ok(SignedIn::Unknown),
            other => Err(serde::de::Error::custom(format!(
                "signedIn is true, false or \"unknown\", not {other}"
            ))),
        }
    }
}

/// Offline sign-in evidence. Only positive evidence counts: a missing file
/// proves nothing, because a login can live in a keychain. Evidence names a
/// file, a key name or a variable name, never a value.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Auth {
    /// The answer.
    pub signed_in: SignedIn,
    /// A path, `path#key` or a variable name.
    pub evidence: Option<String>,
    /// pi's configured providers (key names of its auth file); `None` elsewhere.
    pub providers: Option<Vec<String>>,
}

/// How much a diagnostic matters.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    /// For information.
    Info,
    /// Worth a look.
    Warning,
    /// The provider failed.
    Error,
}

/// Something worth a look in a report, such as an unreadable file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Diagnostic {
    /// How much it matters.
    pub severity: Severity,
    /// What happened.
    pub message: String,
    /// The file it is about.
    pub source: Option<String>,
}

impl Diagnostic {
    /// A warning about `source`.
    pub fn warning(message: impl Into<String>, source: Option<String>) -> Self {
        Self {
            severity: Severity::Warning,
            message: message.into(),
            source,
        }
    }
}

/// Whether anything of a harness was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReportStatus {
    /// Nothing found.
    #[default]
    Absent,
    /// The program, a folder, or a parsed file was found.
    Ok,
    /// The provider failed.
    Error,
}

/// One harness's slice of a catalog. Every field is always present.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessReport {
    /// The provider's id.
    pub harness: String,
    /// Its display name.
    pub label: String,
    /// `ok` when anything was found: the program, a folder, or a parsed file.
    pub status: ReportStatus,
    /// The install probe.
    pub install: Install,
    /// The harness's folders.
    pub config_dirs: Vec<ConfigDir>,
    /// Every config file looked at.
    pub sources: Vec<Source>,
    /// Installed and enabled plugins.
    pub plugins: Vec<Plugin>,
    /// Known marketplaces.
    pub marketplaces: Vec<Marketplace>,
    /// Skills.
    pub skills: Vec<Artifact>,
    /// Commands.
    pub commands: Vec<Artifact>,
    /// Agent definitions.
    pub agents: Vec<Artifact>,
    /// Hook handlers.
    pub hooks: Vec<Hook>,
    /// MCP servers.
    pub mcp_servers: Vec<McpServer>,
    /// Permission rules and the default mode.
    pub permissions: Permissions,
    /// Instruction files.
    pub instructions: Vec<Instruction>,
    /// Offline sign-in evidence.
    pub auth: Auth,
    /// Unreadable files and other things worth a look.
    pub diagnostics: Vec<Diagnostic>,
    /// True when the provider needs to run a program and `allow_exec` was off.
    pub skipped_for_exec: bool,
}

/// What [`crate::detect`] returns: how it ran and one report per harness.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessCatalog {
    /// When, as an ISO 8601 UTC time with milliseconds.
    pub generated_at: String,
    /// The project read.
    pub project_root: String,
    /// The home folder read; `None` in `project` mode.
    pub home: Option<String>,
    /// How it ran.
    pub mode: DetectMode,
    /// Whether programs could run.
    pub allow_exec: bool,
    /// One report per provider, in provider order.
    pub reports: Vec<HarnessReport>,
}
