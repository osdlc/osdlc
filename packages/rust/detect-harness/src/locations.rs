//! Where each harness keeps its files: the location table, as data.
//!
//! Each harness has named base folders (`config`, `managed`, `data`, ...), each
//! with an optional environment override, and a list of paths built on those
//! bases. The providers resolve their paths from this table, so the table is
//! what [`crate::detect`] actually reads. Session and transcript folders appear
//! here as paths only; nothing in this crate reads them.
//!
//! Templates:
//!   - `~` is the home folder;
//!   - `{project}` is the project root;
//!   - `{system}` is the file-system root (`/`, or the system drive on Windows);
//!   - `{<base>}` is another base of the same harness.
//!
//! An override names an environment variable; the first one that holds an
//! absolute path wins, with its `suffix` joined on. An empty or relative value
//! counts as unset: resolved against the current folder, which can be the
//! project, it would read the project's files as the harness's own.
//!
//! Facts the harness knowledge file states at moderate strength or better are
//! read from it (Codex's `~/.agents/skills`); the rest are constants here.
//! The TypeScript package's tests assert its constants against the file, and
//! the conformance suite's `locations` section holds this table equal to that
//! one.
//!
//! **Experimental**: the table grows as harnesses change.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::OnceLock;

use harness_knowledge::{LookupQuery, fact};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::harnesses::BuiltinHarness;
use crate::path;
use crate::platform::Platform;

/// An environment: variable name to value.
pub type Env = BTreeMap<String, String>;

/// A settings scope, in Claude Code's terms. Other harnesses use the subset
/// they have. `managed` is set by an administrator and wins over the rest.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    /// Set by an administrator.
    Managed,
    /// The user's own.
    User,
    /// Checked into the project.
    Project,
    /// The user's own, for one project.
    Local,
}

/// The scopes, in the table's order.
pub const SCOPES: [Scope; 4] = [Scope::Managed, Scope::User, Scope::Project, Scope::Local];

impl Scope {
    /// The scope as written: `managed`, `user`, `project` or `local`.
    pub fn as_str(self) -> &'static str {
        match self {
            Scope::Managed => "managed",
            Scope::User => "user",
            Scope::Project => "project",
            Scope::Local => "local",
        }
    }

    /// The scope spelled `name`, if any.
    pub fn from_name(name: &str) -> Option<Self> {
        SCOPES.into_iter().find(|s| s.as_str() == name)
    }

    /// Settings-scope precedence; higher wins: managed > local > project > user.
    pub fn rank(self) -> i64 {
        match self {
            Scope::User => 1,
            Scope::Project => 2,
            Scope::Local => 3,
            Scope::Managed => 4,
        }
    }
}

/// What a location holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[non_exhaustive]
pub enum LocationRole {
    /// A settings file.
    Settings,
    /// A config file.
    Config,
    /// MCP servers.
    Mcp,
    /// Hooks.
    Hooks,
    /// A skills folder.
    Skills,
    /// A commands folder.
    Commands,
    /// An agents folder.
    Agents,
    /// An instruction file or folder.
    Instructions,
    /// A credentials file.
    Credentials,
    /// A global state file (`~/.claude.json`).
    GlobalState,
    /// The plugins folder.
    Plugins,
    /// The plugin install registry.
    PluginRegistry,
    /// The marketplace registry.
    MarketplaceRegistry,
    /// Sessions, listed only.
    Sessions,
    /// Transcripts, listed only.
    Transcripts,
}

impl LocationRole {
    /// The role as written, such as `plugin-registry`.
    pub fn as_str(self) -> &'static str {
        match self {
            LocationRole::Settings => "settings",
            LocationRole::Config => "config",
            LocationRole::Mcp => "mcp",
            LocationRole::Hooks => "hooks",
            LocationRole::Skills => "skills",
            LocationRole::Commands => "commands",
            LocationRole::Agents => "agents",
            LocationRole::Instructions => "instructions",
            LocationRole::Credentials => "credentials",
            LocationRole::GlobalState => "global-state",
            LocationRole::Plugins => "plugins",
            LocationRole::PluginRegistry => "plugin-registry",
            LocationRole::MarketplaceRegistry => "marketplace-registry",
            LocationRole::Sessions => "sessions",
            LocationRole::Transcripts => "transcripts",
        }
    }
}

/// Whether a location is a file or a folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LocationKind {
    /// A file.
    File,
    /// A folder.
    Dir,
}

/// An environment variable that overrides a path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EnvOverride {
    /// The variable.
    pub name: String,
    /// Joined onto the variable's value (`XDG_CONFIG_HOME` + `opencode`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suffix: Option<String>,
}

/// A per-platform template, for system paths that differ by OS. Linux's
/// applies to any platform not listed.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct PlatformTemplate {
    /// macOS.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub darwin: Option<String>,
    /// Linux, and any platform not listed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linux: Option<String>,
    /// Windows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub win32: Option<String>,
}

/// A base folder's default: one template, or one per platform.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum BaseDefault {
    /// The same template everywhere.
    Template(String),
    /// A template per platform.
    PerPlatform(PlatformTemplate),
}

/// A named base folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BaseDir {
    /// Overrides, in order.
    pub env: Vec<EnvOverride>,
    /// The template used when no override is set.
    pub default: BaseDefault,
}

/// One file or folder a harness reads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocationPath {
    /// What it holds.
    pub role: LocationRole,
    /// Its scope.
    pub scope: Scope,
    /// A file or a folder.
    pub kind: LocationKind,
    /// The template; see the module doc.
    pub path: String,
    /// Overrides for this path alone, tried before the template.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<Vec<EnvOverride>>,
}

/// How a running harness shows in the machine's process table.
///
/// **Experimental**: the signs were seen on macOS only.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessSigns {
    /// The basename of the process's first argument, one per command name the
    /// harness is started by.
    pub names: Vec<String>,
    /// A part of an argument, the process's own path included, that must also
    /// be there, for a name another program could carry (Cursor's `agent`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marker: Option<String>,
    /// First arguments, after the name, of processes that carry the name and
    /// are not a session: a background server (`codex app-server`) or a
    /// subcommand that manages the installation (`claude mcp`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub helper_args: Option<Vec<String>>,
}

/// A JSON file a harness keeps for each of its running processes, naming the
/// session the process has open. [`crate::process_record_path`] resolves it.
///
/// **Experimental**: the file was seen on macOS only, and Claude Code does not
/// document it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessRecord {
    /// Template; see the module doc. `{pid}` stands for the process id.
    pub path: String,
    /// The key that holds the harness's own session id.
    pub id_field: String,
    /// The key that holds the id of the process that wrote the file.
    pub pid_field: String,
    /// The key that holds when the record began, in milliseconds since the epoch.
    pub started_field: String,
}

/// Everything this crate knows about where one harness lives.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessLocations {
    /// The display name.
    pub label: String,
    /// The CLI binary looked for on `PATH`.
    pub binary: String,
    /// How its running process is recognised, or `None` when no running
    /// process of this harness has been looked at.
    /// [`crate::harness_of_command`] reads it.
    pub process: Option<ProcessSigns>,
    /// The file it keeps per running process, when it keeps one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub process_record: Option<ProcessRecord>,
    /// App bundles whose presence counts as an install (macOS). Templates.
    pub app_bundles: Vec<String>,
    /// Variables whose presence says a process runs inside this harness.
    pub current_env: Vec<String>,
    /// Variables that suggest this harness but may also be set outside it (an
    /// editor terminal). [`crate::current()`] reads them only after every
    /// `current_env` and `AI_AGENT`.
    pub weak_env: Vec<String>,
    /// The base folders, in table order.
    pub bases: indexmap::IndexMap<String, BaseDir>,
    /// The paths, in table order.
    pub paths: Vec<LocationPath>,
}

fn s(v: &str) -> String {
    v.to_owned()
}

fn ov(name: &str, suffix: Option<&str>) -> EnvOverride {
    EnvOverride {
        name: s(name),
        suffix: suffix.map(s),
    }
}

fn p(role: LocationRole, scope: Scope, kind: LocationKind, path: &str) -> LocationPath {
    LocationPath {
        role,
        scope,
        kind,
        path: s(path),
        env: None,
    }
}

fn pe(
    role: LocationRole,
    scope: Scope,
    kind: LocationKind,
    path: &str,
    env: Vec<EnvOverride>,
) -> LocationPath {
    LocationPath {
        env: Some(env),
        ..p(role, scope, kind, path)
    }
}

fn strs(values: &[&str]) -> Vec<String> {
    values.iter().copied().map(s).collect()
}

fn signs(names: &[&str], helper_args: &[&str]) -> Option<ProcessSigns> {
    Some(ProcessSigns {
        names: strs(names),
        marker: None,
        helper_args: Some(strs(helper_args)),
    })
}

fn base(env: Vec<EnvOverride>, default: &str) -> BaseDir {
    BaseDir {
        env,
        default: BaseDefault::Template(s(default)),
    }
}

/// A user-scope skills folder the knowledge file states for `harness`, as a
/// `~/` template, or `fallback` when the file has no moderate-strength value
/// listing one under `~/.agents/`.
fn known_agents_skills_dir(harness: &str, fallback: &str) -> String {
    let stated = fact(harness, "skills/user-dirs", &LookupQuery::default())
        .ok()
        .flatten();
    stated
        .as_ref()
        .and_then(|f| f.get("dirs"))
        .and_then(Value::as_array)
        .and_then(|dirs| {
            dirs.iter()
                .filter_map(Value::as_str)
                .find(|d| d.starts_with("~/.agents/"))
        })
        .map_or_else(|| s(fallback), s)
}

fn table() -> &'static [HarnessLocations; 7] {
    use LocationKind::{Dir, File};
    use LocationRole as R;
    use Scope::{Local, Managed, Project, User};
    static TABLE: OnceLock<[HarnessLocations; 7]> = OnceLock::new();
    TABLE.get_or_init(|| {
        let claude_json = || vec![ov("CLAUDE_CONFIG_DIR", Some(".claude.json"))];
        [
            HarnessLocations {
                label: s("Claude Code"),
                binary: s("claude"),
                // Every subcommand `claude --help` lists: none opens a session of its own.
                process: signs(
                    &["claude"],
                    &[
                        "agents",
                        "attach",
                        "auth",
                        "auto-mode",
                        "doctor",
                        "gateway",
                        "import",
                        "install",
                        "logs",
                        "mcp",
                        "plugin",
                        "plugins",
                        "purge",
                        "respawn",
                        "rm",
                        "setup-token",
                        "stop",
                        "kill",
                        "ultrareview",
                        "update",
                        "upgrade",
                    ],
                ),
                process_record: Some(ProcessRecord {
                    path: s("{config}/sessions/{pid}.json"),
                    id_field: s("sessionId"),
                    pid_field: s("pid"),
                    started_field: s("startedAt"),
                }),
                app_bundles: vec![],
                current_env: vec![s("CLAUDECODE")],
                weak_env: vec![],
                bases: [
                    (
                        s("config"),
                        base(vec![ov("CLAUDE_CONFIG_DIR", None)], "~/.claude"),
                    ),
                    (
                        s("managed"),
                        BaseDir {
                            env: vec![],
                            default: BaseDefault::PerPlatform(PlatformTemplate {
                                darwin: Some(s("{system}/Library/Application Support/ClaudeCode")),
                                linux: Some(s("{system}/etc/claude-code")),
                                win32: Some(s("{system}/Program Files/ClaudeCode")),
                            }),
                        },
                    ),
                ]
                .into_iter()
                .collect(),
                paths: vec![
                    p(
                        R::Settings,
                        Managed,
                        File,
                        "{managed}/managed-settings.json",
                    ),
                    p(R::Settings, User, File, "{config}/settings.json"),
                    p(
                        R::Settings,
                        Project,
                        File,
                        "{project}/.claude/settings.json",
                    ),
                    p(
                        R::Settings,
                        Local,
                        File,
                        "{project}/.claude/settings.local.json",
                    ),
                    // `~/.claude.json` moves into the config folder when CLAUDE_CONFIG_DIR is set.
                    pe(R::GlobalState, User, File, "~/.claude.json", claude_json()),
                    p(R::Mcp, Managed, File, "{managed}/managed-mcp.json"),
                    // User-scope servers are the top-level `mcpServers` of the global state file.
                    pe(R::Mcp, User, File, "~/.claude.json", claude_json()),
                    p(R::Mcp, Project, File, "{project}/.mcp.json"),
                    // Local-scope servers are `projects[<root>].mcpServers` of the same file.
                    pe(R::Mcp, Local, File, "~/.claude.json", claude_json()),
                    p(R::Skills, User, Dir, "{config}/skills"),
                    p(R::Skills, Project, Dir, "{project}/.claude/skills"),
                    p(R::Commands, User, Dir, "{config}/commands"),
                    p(R::Commands, Project, Dir, "{project}/.claude/commands"),
                    p(R::Agents, User, Dir, "{config}/agents"),
                    p(R::Agents, Project, Dir, "{project}/.claude/agents"),
                    p(R::Instructions, Managed, File, "{managed}/CLAUDE.md"),
                    p(R::Instructions, User, File, "{config}/CLAUDE.md"),
                    p(R::Instructions, User, Dir, "{config}/rules"),
                    p(R::Instructions, Project, File, "{project}/CLAUDE.md"),
                    p(
                        R::Instructions,
                        Project,
                        File,
                        "{project}/.claude/CLAUDE.md",
                    ),
                    p(R::Instructions, Project, Dir, "{project}/.claude/rules"),
                    p(R::Instructions, Local, File, "{project}/CLAUDE.local.md"),
                    p(R::Credentials, User, File, "{config}/.credentials.json"),
                    p(R::Plugins, User, Dir, "{config}/plugins"),
                    p(
                        R::PluginRegistry,
                        User,
                        File,
                        "{config}/plugins/installed_plugins.json",
                    ),
                    p(
                        R::MarketplaceRegistry,
                        User,
                        File,
                        "{config}/plugins/known_marketplaces.json",
                    ),
                    p(R::Sessions, User, Dir, "{config}/sessions"),
                    p(R::Transcripts, User, Dir, "{config}/projects"),
                ],
            },
            HarnessLocations {
                label: s("Codex"),
                binary: s("codex"),
                // The subcommands that run no session. `exec`, `review`, `resume` and `fork` do run one.
                process: signs(
                    &["codex"],
                    &[
                        "app-server",
                        "login",
                        "logout",
                        "mcp",
                        "plugin",
                        "remote-control",
                        "app",
                        "completion",
                        "update",
                        "doctor",
                        "sandbox",
                        "debug",
                        "apply",
                        "a",
                        "queue",
                        "archive",
                        "delete",
                        "migrate-rollouts",
                        "migrate-nfs-db",
                        "unarchive",
                        "cloud",
                        "exec-server",
                        "features",
                        "help",
                    ],
                ),
                process_record: None,
                app_bundles: vec![],
                current_env: vec![
                    s("CODEX_THREAD_ID"),
                    s("CODEX_SANDBOX"),
                    s("CODEX_SANDBOX_NETWORK_DISABLED"),
                ],
                weak_env: vec![],
                bases: [(s("config"), base(vec![ov("CODEX_HOME", None)], "~/.codex"))]
                    .into_iter()
                    .collect(),
                paths: vec![
                    p(R::Config, User, File, "{config}/config.toml"),
                    p(R::Config, Project, File, "{project}/.codex/config.toml"),
                    p(R::Mcp, User, File, "{config}/config.toml"),
                    p(R::Mcp, Project, File, "{project}/.codex/config.toml"),
                    p(R::Hooks, User, File, "{config}/hooks.json"),
                    p(R::Hooks, Project, File, "{project}/.codex/hooks.json"),
                    // `~/.codex/skills` is the older folder; `~/.agents/skills` replaced it.
                    p(R::Skills, User, Dir, "{config}/skills"),
                    p(
                        R::Skills,
                        User,
                        Dir,
                        &known_agents_skills_dir("codex", "~/.agents/skills"),
                    ),
                    p(R::Skills, Project, Dir, "{project}/.agents/skills"),
                    p(R::Skills, Project, Dir, "{project}/.codex/skills"),
                    p(R::Instructions, User, File, "{config}/AGENTS.md"),
                    p(R::Instructions, User, File, "{config}/AGENTS.override.md"),
                    p(R::Instructions, Project, File, "{project}/AGENTS.md"),
                    p(
                        R::Instructions,
                        Project,
                        File,
                        "{project}/AGENTS.override.md",
                    ),
                    p(R::Credentials, User, File, "{config}/auth.json"),
                    p(R::Sessions, User, Dir, "{config}/sessions"),
                ],
            },
            HarnessLocations {
                label: s("Cursor"),
                binary: s("cursor-agent"),
                // Started as `agent` or `cursor-agent`; a node process whose last argument is the
                // installed version's index.js.
                process: Some(ProcessSigns {
                    names: strs(&["agent", "cursor-agent"]),
                    marker: Some(s("/cursor-agent/versions/")),
                    helper_args: None,
                }),
                process_record: None,
                app_bundles: vec![
                    s("{system}/Applications/Cursor.app"),
                    s("~/Applications/Cursor.app"),
                ],
                current_env: vec![s("CURSOR_AGENT")],
                // Also set in Cursor's editor terminal, where no agent may be running.
                weak_env: vec![s("CURSOR_TRACE_ID")],
                bases: [(s("config"), base(vec![], "~/.cursor"))]
                    .into_iter()
                    .collect(),
                paths: vec![
                    p(R::Config, User, File, "{config}/cli-config.json"),
                    p(R::Mcp, User, File, "{config}/mcp.json"),
                    p(R::Mcp, Project, File, "{project}/.cursor/mcp.json"),
                    p(R::Hooks, User, File, "{config}/hooks.json"),
                    p(R::Hooks, Project, File, "{project}/.cursor/hooks.json"),
                    p(R::Skills, User, Dir, "{config}/skills"),
                    p(R::Skills, Project, Dir, "{project}/.cursor/skills"),
                    p(R::Instructions, Project, File, "{project}/AGENTS.md"),
                    p(R::Instructions, Project, File, "{project}/.cursorrules"),
                    p(R::Instructions, Project, Dir, "{project}/.cursor/rules"),
                ],
            },
            HarnessLocations {
                label: s("OpenCode"),
                binary: s("opencode"),
                // The default, `attach`, `run` and `pr` open a session; these do not.
                process: signs(
                    &["opencode"],
                    &[
                        "completion",
                        "acp",
                        "mcp",
                        "debug",
                        "providers",
                        "auth",
                        "agent",
                        "upgrade",
                        "uninstall",
                        "serve",
                        "web",
                        "models",
                        "stats",
                        "export",
                        "import",
                        "github",
                        "session",
                        "plugin",
                        "plug",
                        "db",
                    ],
                ),
                process_record: None,
                app_bundles: vec![],
                current_env: vec![s("OPENCODE")],
                weak_env: vec![],
                bases: [
                    (
                        s("config"),
                        base(
                            vec![ov("XDG_CONFIG_HOME", Some("opencode"))],
                            "~/.config/opencode",
                        ),
                    ),
                    (
                        s("data"),
                        base(
                            vec![ov("XDG_DATA_HOME", Some("opencode"))],
                            "~/.local/share/opencode",
                        ),
                    ),
                ]
                .into_iter()
                .collect(),
                paths: vec![
                    p(R::Config, User, File, "{config}/opencode.json"),
                    p(R::Config, Project, File, "{project}/opencode.json"),
                    p(R::Instructions, User, File, "{config}/AGENTS.md"),
                    p(R::Instructions, Project, File, "{project}/AGENTS.md"),
                    p(R::Credentials, User, File, "{data}/auth.json"),
                    p(R::Sessions, User, Dir, "{data}/storage"),
                ],
            },
            HarnessLocations {
                label: s("pi"),
                binary: s("pi"),
                process: signs(
                    &["pi"],
                    &[
                        "install",
                        "remove",
                        "uninstall",
                        "update",
                        "list",
                        "config",
                        "auth",
                        "mcp",
                    ],
                ),
                process_record: None,
                app_bundles: vec![],
                current_env: vec![s("PI_CODING_AGENT")],
                weak_env: vec![],
                bases: [(
                    s("config"),
                    base(vec![ov("PI_CODING_AGENT_DIR", None)], "~/.pi/agent"),
                )]
                .into_iter()
                .collect(),
                paths: vec![
                    p(R::Settings, User, File, "{config}/settings.json"),
                    p(R::Settings, Project, File, "{project}/.pi/settings.json"),
                    p(R::Skills, User, Dir, "{config}/skills"),
                    p(R::Skills, Project, Dir, "{project}/.pi/skills"),
                    p(R::Instructions, Project, File, "{project}/AGENTS.md"),
                    p(R::Credentials, User, File, "{config}/auth.json"),
                    pe(
                        R::Sessions,
                        User,
                        Dir,
                        "{config}/sessions",
                        vec![ov("PI_CODING_AGENT_SESSION_DIR", None)],
                    ),
                ],
            },
            HarnessLocations {
                label: s("Antigravity"),
                binary: s("agy"),
                process: None,
                process_record: None,
                app_bundles: vec![
                    s("{system}/Applications/Antigravity.app"),
                    s("~/Applications/Antigravity.app"),
                ],
                current_env: vec![],
                weak_env: vec![],
                bases: [(s("config"), base(vec![], "~/.gemini/antigravity-cli"))]
                    .into_iter()
                    .collect(),
                paths: vec![
                    p(R::Skills, User, Dir, "{config}/skills"),
                    p(R::Skills, Project, Dir, "{project}/.agents/skills"),
                    p(R::Mcp, User, File, "~/.gemini/config/mcp_config.json"),
                    p(R::Mcp, Project, File, "{project}/.agents/mcp_config.json"),
                ],
            },
            HarnessLocations {
                label: s("Grok Build"),
                binary: s("grok"),
                // Every subcommand `grok help` lists but `dashboard`, which opens the
                // interactive screen.
                process: signs(
                    &["grok"],
                    &[
                        "agent",
                        "clone",
                        "completions",
                        "doctor",
                        "du",
                        "disk-usage",
                        "export",
                        "help",
                        "inspect",
                        "leader",
                        "login",
                        "logout",
                        "mcp",
                        "memory",
                        "models",
                        "plugin",
                        "sessions",
                        "setup",
                        "trace",
                        "update",
                        "usage",
                        "version",
                        "v",
                        "worker",
                        "worktree",
                        "wrap",
                    ],
                ),
                process_record: None,
                app_bundles: vec![],
                current_env: vec![s("GROK_SESSION_ID")],
                weak_env: vec![],
                bases: [(s("config"), base(vec![ov("GROK_HOME", None)], "~/.grok"))]
                    .into_iter()
                    .collect(),
                paths: vec![
                    p(R::Config, User, File, "{config}/config.toml"),
                    p(R::Config, Project, File, "{project}/.grok/config.toml"),
                    p(R::Mcp, User, File, "{config}/config.toml"),
                    p(R::Mcp, Project, File, "{project}/.grok/config.toml"),
                    p(R::Hooks, Project, Dir, "{project}/.grok/hooks"),
                    p(R::Skills, User, Dir, "{config}/skills"),
                    p(R::Skills, User, Dir, "~/.claude/skills"),
                    p(R::Skills, Project, Dir, "{project}/.grok/skills"),
                    p(R::Skills, Project, Dir, "{project}/.agents/skills"),
                    p(R::Skills, Project, Dir, "{project}/.claude/skills"),
                    p(R::Instructions, User, Dir, "{config}/rules"),
                    p(R::Instructions, Project, File, "{project}/AGENTS.md"),
                    p(R::Instructions, Project, File, "{project}/CLAUDE.md"),
                    p(R::Instructions, Project, Dir, "{project}/.grok/rules"),
                    p(R::Credentials, User, File, "{config}/auth.json"),
                    p(R::Sessions, User, Dir, "{config}/sessions"),
                ],
            },
        ]
    })
}

/// The location table entry of `harness`. Entries are added as harnesses
/// change. For opencode, pi, Antigravity and Grok Build, [`crate::detect`] reads
/// only the base folders and sign-in files; their other paths are listed but not read
/// yet.
pub fn locations(harness: BuiltinHarness) -> &'static HarnessLocations {
    let i = crate::harnesses::BUILTIN_HARNESSES
        .iter()
        .position(|h| *h == harness)
        .unwrap_or(0);
    &table()[i]
}

/// What a template is resolved against.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct LocationContext {
    /// The home folder; `None` makes every home-based path unresolvable.
    pub home: Option<String>,
    /// The environment.
    pub env: Env,
    /// Default [`Platform::current`].
    pub platform: Option<Platform>,
    /// The file-system root for `{system}`. Default `/`, or the system drive on Windows.
    pub system_root: Option<String>,
    /// The project root for `{project}`; `None` makes project paths unresolvable.
    pub project_root: Option<String>,
}

impl LocationContext {
    fn platform(&self) -> Platform {
        self.platform.clone().unwrap_or_default()
    }
}

/// A base folder, resolved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedDir {
    /// The base's name.
    pub name: String,
    /// The path, or `None` when it rests on something unknown (no home).
    pub path: Option<String>,
    /// The variable that set it, or `None` for the default.
    pub env_var: Option<String>,
}

/// A location, resolved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedLocation {
    /// The table entry.
    #[serde(flatten)]
    pub location: LocationPath,
    /// The path, or `None` when it rests on something unknown.
    pub resolved: Option<String>,
    /// The variable that set it, or `None` for the template.
    pub env_var: Option<String>,
}

/// Why a template does not resolve.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[non_exhaustive]
pub enum LocationError {
    /// A `{<base>}` template with no harness to take the base from.
    #[error("template base {{{0}}} needs a built-in harness")]
    NeedsHarness(String),
    /// A base the harness's table does not name.
    #[error("unknown location base: {harness}.{base}")]
    UnknownBase {
        /// The harness.
        harness: BuiltinHarness,
        /// The base.
        base: String,
    },
    /// A base that refers to itself, directly or not.
    #[error("location base cycle at {harness}.{base}")]
    BaseCycle {
        /// The harness.
        harness: BuiltinHarness,
        /// The base where the cycle closed.
        base: String,
    },
}

impl LocationError {
    /// The error kind the conformance suite names.
    pub fn kind(&self) -> &'static str {
        match self {
            LocationError::NeedsHarness(_) => "needs_harness",
            LocationError::UnknownBase { .. } => "unknown_base",
            LocationError::BaseCycle { .. } => "base_cycle",
        }
    }
}

/// The default `{system}` root for `platform`: `%SystemDrive%\` (default
/// `C:\`) on Windows, else `/`.
pub fn default_system_root(platform: &Platform, env: &Env) -> String {
    if platform.is_windows() {
        format!("{}\\", env.get("SystemDrive").map_or("C:", String::as_str))
    } else {
        "/".into()
    }
}

/// Whether `value` is absolute under `platform`'s rules.
fn absolute_for(platform: &Platform, value: &str) -> bool {
    if platform.is_windows() {
        let b = value.as_bytes();
        (b.len() >= 3
            && b[0].is_ascii_alphabetic()
            && b[1] == b':'
            && (b[2] == b'\\' || b[2] == b'/'))
            || value.starts_with("\\\\")
            || value.starts_with("//")
            || value.starts_with('\\')
            || value.starts_with('/')
    } else {
        value.starts_with('/')
    }
}

fn from_env(overrides: &[EnvOverride], ctx: &LocationContext) -> Option<(String, String)> {
    let platform = ctx.platform();
    overrides.iter().find_map(|o| {
        let value = ctx.env.get(&o.name)?;
        if !absolute_for(&platform, value) {
            return None;
        }
        let path = match &o.suffix {
            Some(suffix) if !suffix.is_empty() => path::join(value, &[suffix]),
            _ => value.clone(),
        };
        Some((path, o.name.clone()))
    })
}

fn template_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^(~|\{([a-z-]+)\})(/.*)?$").expect("the template pattern compiles")
    })
}

fn expand(
    harness: Option<BuiltinHarness>,
    template: &str,
    ctx: &LocationContext,
    seen: &BTreeSet<String>,
) -> Result<Option<String>, LocationError> {
    let Some(m) = template_re().captures(template) else {
        return Ok(Some(template.to_owned()));
    };
    let rest = m.get(3).map_or("", |r| r.as_str());
    let rest = rest.strip_prefix('/').unwrap_or(rest);
    let root = if &m[1] == "~" {
        ctx.home.clone()
    } else {
        let name = &m[2];
        match name {
            "project" => ctx.project_root.clone(),
            "system" => Some(
                ctx.system_root
                    .clone()
                    .unwrap_or_else(|| default_system_root(&ctx.platform(), &ctx.env)),
            ),
            _ => {
                let Some(h) = harness else {
                    return Err(LocationError::NeedsHarness(name.to_owned()));
                };
                if seen.contains(name) {
                    return Err(LocationError::BaseCycle {
                        harness: h,
                        base: name.to_owned(),
                    });
                }
                let mut seen = seen.clone();
                seen.insert(name.to_owned());
                base_of(h, name, ctx, &seen)?.path
            }
        }
    };
    Ok(root.map(|root| {
        if rest.is_empty() {
            root
        } else {
            let parts: Vec<&str> = rest.split('/').collect();
            path::join(&root, &parts)
        }
    }))
}

fn base_of(
    harness: BuiltinHarness,
    name: &str,
    ctx: &LocationContext,
    seen: &BTreeSet<String>,
) -> Result<ResolvedDir, LocationError> {
    let Some(base) = locations(harness).bases.get(name) else {
        return Err(LocationError::UnknownBase {
            harness,
            base: name.to_owned(),
        });
    };
    if let Some((path, var)) = from_env(&base.env, ctx) {
        return Ok(ResolvedDir {
            name: name.to_owned(),
            path: Some(path),
            env_var: Some(var),
        });
    }
    let template = match &base.default {
        BaseDefault::Template(t) => Some(t.clone()),
        BaseDefault::PerPlatform(per) => match ctx.platform() {
            Platform::Darwin => per.darwin.clone(),
            Platform::Win32 => per.win32.clone(),
            _ => None,
        }
        .or_else(|| per.linux.clone()),
    };
    let path = match template {
        Some(t) => expand(Some(harness), &t, ctx, seen)?,
        None => None,
    };
    Ok(ResolvedDir {
        name: name.to_owned(),
        path,
        env_var: None,
    })
}

/// One base folder of `harness`, resolved.
///
/// # Errors
///
/// For a base the table does not name, and for a base that refers to itself.
pub fn resolve_base(
    harness: BuiltinHarness,
    name: &str,
    ctx: &LocationContext,
) -> Result<ResolvedDir, LocationError> {
    base_of(harness, name, ctx, &BTreeSet::from([name.to_owned()]))
}

/// Every base folder of `harness`, resolved, in table order.
///
/// # Errors
///
/// Never for the built-in table, whose bases all resolve.
pub fn resolve_bases(
    harness: BuiltinHarness,
    ctx: &LocationContext,
) -> Result<Vec<ResolvedDir>, LocationError> {
    locations(harness)
        .bases
        .keys()
        .map(|name| resolve_base(harness, name, ctx))
        .collect()
}

/// The `config` base of `harness`: its main folder, with the environment
/// override applied. `None` when it rests on an unknown home.
pub fn resolve_config_dir(harness: BuiltinHarness, ctx: &LocationContext) -> Option<String> {
    resolve_base(harness, "config", ctx)
        .ok()
        .and_then(|b| b.path)
}

/// Resolve a template (`{config}/x`, `~/x`, `{project}/x`, `{system}/x`).
/// With no `harness`, only `~`, `{project}` and `{system}` resolve. Any other
/// text is returned as written.
///
/// # Errors
///
/// For a `{<base>}` template with no `harness`, for a base the table does not
/// name, and for a cycle of bases.
pub fn resolve_template(
    harness: Option<BuiltinHarness>,
    template: &str,
    ctx: &LocationContext,
) -> Result<Option<String>, LocationError> {
    expand(harness, template, ctx, &BTreeSet::new())
}

/// Every location of `harness`, resolved, in table order.
///
/// # Errors
///
/// Never for the built-in table, whose templates all resolve.
pub fn resolve_locations(
    harness: BuiltinHarness,
    ctx: &LocationContext,
) -> Result<Vec<ResolvedLocation>, LocationError> {
    locations(harness)
        .paths
        .iter()
        .map(|loc| {
            if let Some((path, var)) = loc.env.as_deref().and_then(|env| from_env(env, ctx)) {
                return Ok(ResolvedLocation {
                    location: loc.clone(),
                    resolved: Some(path),
                    env_var: Some(var),
                });
            }
            Ok(ResolvedLocation {
                location: loc.clone(),
                resolved: expand(Some(harness), &loc.path, ctx, &BTreeSet::new())?,
                env_var: None,
            })
        })
        .collect()
}
