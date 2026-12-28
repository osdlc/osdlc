//! The built-in adapters by name, and finding which agent CLIs are installed.

use std::sync::LazyLock;
use std::time::Duration;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::adapters::AgentAdapter;
use crate::adapters::antigravity::antigravity_adapter;
use crate::adapters::claude::claude_adapter;
use crate::adapters::codex::codex_adapter;
use crate::adapters::copilot::copilot_adapter;
use crate::adapters::cursor::cursor_adapter;
use crate::adapters::deepseek::deepseek_adapter;
use crate::adapters::droid::droid_adapter;
use crate::adapters::failure::re;
use crate::adapters::opencode::opencode_adapter;
use crate::adapters::pi::pi_adapter;
use crate::adapters::qwen::qwen_adapter;
use crate::adapters::shared::CommandOptions;
use crate::js;
use crate::spawn::{SpawnOptions, spawn_collect};
use crate::spec::AgentName;

/// Creates a built-in adapter by name. `options` takes `binary` or
/// `command`, as each adapter's own options do.
pub fn adapter_for(name: AgentName, options: CommandOptions) -> Box<dyn AgentAdapter> {
    match name {
        AgentName::Claude => Box::new(claude_adapter(options)),
        AgentName::Codex => Box::new(codex_adapter(options)),
        AgentName::Antigravity => Box::new(antigravity_adapter(options)),
        AgentName::Opencode => Box::new(opencode_adapter(options.into())),
        AgentName::Copilot => Box::new(copilot_adapter(options)),
        AgentName::Pi => Box::new(pi_adapter(options)),
        AgentName::Qwen => Box::new(qwen_adapter(options)),
        AgentName::Droid => Box::new(droid_adapter(options)),
        AgentName::Cursor => Box::new(cursor_adapter(options.into())),
        AgentName::Deepseek => Box::new(deepseek_adapter(options)),
    }
}

/// The names [`adapter_for`] accepts, in a fixed order.
pub const BUILTIN_AGENTS: [AgentName; 10] = [
    AgentName::Claude,
    AgentName::Codex,
    AgentName::Antigravity,
    AgentName::Opencode,
    AgentName::Copilot,
    AgentName::Pi,
    AgentName::Qwen,
    AgentName::Droid,
    AgentName::Cursor,
    AgentName::Deepseek,
];

/// The built-in adapter for `name`, or `None` when it names none.
pub(crate) fn builtin_adapter(name: &str) -> Option<Box<dyn AgentAdapter>> {
    BUILTIN_AGENTS
        .iter()
        .find(|agent| agent.as_str() == name)
        .map(|agent| adapter_for(*agent, CommandOptions::default()))
}

/// Whether one agent CLI is installed, as [`detect_agents`] reports it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentAvailability {
    /// The adapter's name.
    pub name: String,
    /// `<command> --version` ran, exited 0 and finished within 10 seconds.
    /// The command is the adapter's `command`, or its `binary`.
    pub available: bool,
    /// First line of the `--version` output, when available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// The command that answered, when available. It is the adapter's
    /// command, with one exception. For the default cursor adapter, when
    /// `agent` is not the Cursor CLI and `cursor-agent` answers instead, it
    /// is `["cursor-agent"]`, which you can pass as
    /// [`CursorAdapterOptions::command`](crate::CursorAdapterOptions::command).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<Vec<String>>,
}

const CURSOR_FALLBACK: &str = "cursor-agent";
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);

static CURSOR_VERSION: LazyLock<Regex> = LazyLock::new(|| re(r"^\d{4}\.\d{1,2}\.\d{1,2}\b"));

/// Whether a `--version` line is the Cursor CLI's: date-stamped, such as
/// `2026.10.01-abc123`.
pub fn is_cursor_version(version: &str) -> bool {
    CURSOR_VERSION.is_match(version)
}

fn is_default_cursor(name: &str, command: &[String]) -> bool {
    name == "cursor" && command.len() == 1 && command[0] == "agent"
}

/// The first line of a `--version` answer.
pub fn version_line(stdout: &str) -> String {
    js::trim(stdout)
        .split('\n')
        .next()
        .unwrap_or("")
        .to_string()
}

/// What [`detect_agents`] decides for one adapter, from its probes: the
/// version its command printed, and (asked only for the default cursor
/// adapter) the version `cursor-agent` printed.
pub fn detect_rule(
    adapter: &dyn AgentAdapter,
    own: Option<String>,
    fallback: impl FnOnce() -> Option<String>,
) -> AgentAvailability {
    let mut command: Vec<String> = adapter
        .command()
        .map_or_else(|| vec![adapter.binary().to_string()], <[String]>::to_vec);
    let mut version = own;
    if is_default_cursor(adapter.name(), &command) {
        if version.as_deref().is_some_and(|v| !is_cursor_version(v)) {
            version = None;
        }
        if version.is_none() {
            version = fallback();
            command = vec![CURSOR_FALLBACK.to_string()];
        }
    }
    AgentAvailability {
        name: adapter.name().to_string(),
        available: version.is_some(),
        command: version.as_ref().map(|_| command),
        version,
    }
}

fn probe_version(command: &[String]) -> Option<String> {
    let mut argv = command.to_vec();
    argv.push("--version".into());
    let raw = spawn_collect(
        &argv,
        SpawnOptions {
            stdin: None,
            cwd: None,
            env: std::env::vars_os().collect(),
            timeout: Some(PROBE_TIMEOUT),
            cancel: None,
            max_output_bytes: None,
            on_output: None,
            on_spawn: None,
            groups: command_seam::ProcessGroups::new(),
            runner: None,
        },
    );
    (raw.exit_code == Some(0) && !raw.timed_out).then(|| version_line(&raw.stdout))
}

/// Checks which agent CLIs are installed, by running each adapter's command
/// (its `command`, else its `binary`) with `--version` appended, all at once.
/// `agent`, the default cursor adapter's binary, is a generic name, so it
/// counts only when its version is date-stamped, such as
/// `2026.10.01-abc123`. Otherwise the default cursor adapter tries
/// `cursor-agent`, the CLI's other install name.
///
/// Pass [`BUILTIN_AGENTS`] through [`adapter_for`] for the built-in set:
///
/// ```no_run
/// use osdlc_agent_call::{BUILTIN_AGENTS, CommandOptions, adapter_for, detect_agents};
/// let adapters: Vec<_> = BUILTIN_AGENTS
///     .iter()
///     .map(|name| adapter_for(*name, CommandOptions::default()))
///     .collect();
/// for agent in detect_agents(&adapters) {
///     println!("{}: {}", agent.name, agent.available);
/// }
/// ```
pub fn detect_agents<A: AgentAdapter>(adapters: &[A]) -> Vec<AgentAvailability> {
    std::thread::scope(|scope| {
        let handles: Vec<_> = adapters
            .iter()
            .map(|adapter| {
                scope.spawn(move || {
                    let command: Vec<String> = adapter
                        .command()
                        .map_or_else(|| vec![adapter.binary().to_string()], <[String]>::to_vec);
                    detect_rule(adapter, probe_version(&command), || {
                        probe_version(&[CURSOR_FALLBACK.to_string()])
                    })
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().expect("a version probe does not panic"))
            .collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_cursor_rule_wants_a_date_stamp() {
        assert!(is_cursor_version("2026.10.01-abc123"));
        assert!(is_cursor_version("2026.1.1"));
        assert!(!is_cursor_version("1.2.3"));
        assert!(!is_cursor_version("v2026.10.01"));
    }

    #[test]
    fn builtin_adapter_knows_the_ten() {
        for name in BUILTIN_AGENTS {
            assert_eq!(
                builtin_adapter(name.as_str()).unwrap().name(),
                name.as_str()
            );
        }
        assert!(builtin_adapter("aider").is_none());
    }
}
