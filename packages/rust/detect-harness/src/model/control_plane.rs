//! Read Claude Code's hooks, permissions and MCP servers (the "control
//! plane") into the model's host-neutral shapes.
//!
//! Project scope reads `.claude/settings.json`, `.claude/settings.local.json`
//! and a sibling `.mcp.json`. Plugin scope ([`read_plugin_control_plane`])
//! adds `hooks/hooks.json` and the `hooks` and `mcpServers` fields of
//! `plugin.json`. Every source is optional. A root with none yields empty
//! collections. A file that is not valid JSON is treated as absent.
//!
//! Scope rules follow Claude Code: `settings.local.json` overrides
//! `settings.json`; permission lists and hooks from both scopes are kept; an
//! MCP server in the local settings replaces the same-named server elsewhere.
//!
//! Secrets: MCP `env` and `headers` values, the user part and query values of
//! an MCP `url`, and MCP `args` that look like secrets are replaced with
//! [`super::REDACTED`] unless the caller passes `include_values`. Hook
//! commands are returned as written.

use indexmap::IndexMap;
use serde_json::Value;

use super::schema::{HarnessHook, HarnessMcpServer, HarnessPermissions};
use crate::collate::locale_cmp;
use crate::contract::{JsonRead, realpath};
use crate::json::{Json, js_ordered, parse_json, strings};
use crate::locations::Scope;
use crate::path;
use crate::read::hooks::{events_of, parse_nested_hooks};
use crate::read::manifest::{ManifestReader, manifest_blocks, plugin_servers};
use crate::read::mcp::{Origin, parse_json_mcp, servers_of};

/// Options shared by the control-plane readers.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ControlPlaneOptions {
    /// Keep MCP values as written: `env` and header values, URL credentials
    /// and secret-looking `args`. Default `false`: they are redacted.
    pub include_values: bool,
}

/// Parsed control-plane fields ready to fold into the model.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeControlPlane {
    /// Hooks, sorted by event, matcher and action, without exact repeats.
    pub hooks: Vec<HarnessHook>,
    /// MCP servers, sorted by name.
    pub mcp_servers: Vec<HarnessMcpServer>,
    /// Permission rules.
    pub permissions: HarnessPermissions,
}

/// The JSON object in the file at `p`, or `None` when it is absent,
/// unreadable, malformed or not an object.
pub(crate) fn load_json(p: &str) -> Option<Json> {
    let text = std::fs::read(p).ok()?;
    match js_ordered(parse_json(&String::from_utf8_lossy(&text)).ok()?) {
        Value::Object(map) => Some(map),
        _ => None,
    }
}

/// Reads straight from the file system. An unreadable or malformed file counts as absent.
pub(crate) struct FsReader;

impl ManifestReader for FsReader {
    fn realpath(&self, p: &str) -> Option<String> {
        realpath(p)
    }
    fn read_json(&self, p: &str) -> JsonRead {
        load_json(p).map_or(JsonRead::Absent, JsonRead::Parsed)
    }
}

/// The model has no provenance, so the origin passed to the parsers is dropped.
fn no_origin(source: &str) -> Origin {
    Origin {
        scope: Scope::Project,
        origin: "project".into(),
        source: source.to_owned(),
    }
}

/// Hooks in the model's shape: command handlers only, one per command.
fn parse_hooks(value: Option<&Value>, source: &str) -> Vec<HarnessHook> {
    parse_nested_hooks(value, &no_origin(source), None)
        .into_iter()
        .filter_map(|h| {
            let action = h.command.filter(|c| !c.is_empty())?;
            Some(HarnessHook {
                event: h.event,
                matcher: h.matcher.filter(|m| !m.is_empty()),
                action,
            })
        })
        .collect()
}

/// MCP servers in the model's shape.
fn parse_mcp_servers(value: Option<&Value>, source: &str, redact: bool) -> Vec<HarnessMcpServer> {
    parse_json_mcp(value, &no_origin(source), redact)
        .into_iter()
        .map(|s| HarnessMcpServer {
            name: s.name,
            transport: s.transport,
            command: s.command,
            args: s.args,
            env: s.env,
            url: s.url,
            headers: s.headers,
        })
        .collect()
}

/// Order hooks deterministically (event, matcher, action) and drop exact repeats.
fn sort_hooks(mut hooks: Vec<HarnessHook>) -> Vec<HarnessHook> {
    hooks.sort_by(|a, b| {
        locale_cmp(&a.event, &b.event)
            .then_with(|| {
                locale_cmp(
                    a.matcher.as_deref().unwrap_or(""),
                    b.matcher.as_deref().unwrap_or(""),
                )
            })
            .then_with(|| locale_cmp(&a.action, &b.action))
    });
    hooks.dedup();
    hooks
}

/// Merge server lists in increasing precedence: a later same-named server
/// replaces an earlier one.
fn merge_servers(lists: Vec<Vec<HarnessMcpServer>>) -> Vec<HarnessMcpServer> {
    let mut by_name: IndexMap<String, HarnessMcpServer> = IndexMap::new();
    for s in lists.into_iter().flatten() {
        by_name.insert(s.name.clone(), s);
    }
    let mut out: Vec<HarnessMcpServer> = by_name.into_values().collect();
    out.sort_by(|a, b| locale_cmp(&a.name, &b.name));
    out
}

/// Concatenate rule lists in increasing precedence, dropping repeats.
fn merge_rules(lists: Vec<Vec<String>>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    lists
        .into_iter()
        .flatten()
        .filter(|r| seen.insert(r.clone()))
        .collect()
}

/// Read the Claude control plane at `root` (project scope).
/// `settings.local.json` takes precedence over `settings.json`: its MCP
/// servers replace same-named ones, and its permission rules and hooks add to
/// the project's. A sibling `.mcp.json` supplies servers that neither settings
/// file names. Absent sources contribute nothing.
pub fn read_claude_control_plane(root: &str, options: ControlPlaneOptions) -> ClaudeControlPlane {
    let redact = !options.include_values;
    let settings = read_settings(root, redact);

    let mcp_path = path::join(root, &[".mcp.json"]);
    let mut lists = vec![
        load_json(&mcp_path)
            .map(|m| parse_mcp_servers(m.get("mcpServers"), &mcp_path, redact))
            .unwrap_or_default(),
    ];
    lists.extend(settings.mcp_servers);

    ClaudeControlPlane {
        hooks: sort_hooks(settings.hooks),
        mcp_servers: merge_servers(lists),
        permissions: settings.permissions,
    }
}

/// What `.claude/settings.json` and `.claude/settings.local.json` hold.
struct Settings {
    hooks: Vec<HarnessHook>,
    /// One list per file, in increasing precedence.
    mcp_servers: Vec<Vec<HarnessMcpServer>>,
    permissions: HarnessPermissions,
}

fn read_settings(root: &str, redact: bool) -> Settings {
    // Increasing precedence: project settings, then local settings.
    let scopes: Vec<(String, Json)> = [
        path::join(root, &[".claude", "settings.json"]),
        path::join(root, &[".claude", "settings.local.json"]),
    ]
    .into_iter()
    .filter_map(|p| load_json(&p).map(|v| (p, v)))
    .collect();

    let rules = |key: &str| {
        merge_rules(
            scopes
                .iter()
                .map(|(_, v)| {
                    strings(
                        v.get("permissions")
                            .and_then(Value::as_object)
                            .and_then(|p| p.get(key)),
                    )
                })
                .collect(),
        )
    };
    Settings {
        hooks: scopes
            .iter()
            .flat_map(|(p, v)| parse_hooks(v.get("hooks"), p))
            .collect(),
        mcp_servers: scopes
            .iter()
            .map(|(p, v)| parse_mcp_servers(v.get("mcpServers"), p, redact))
            .collect(),
        permissions: HarnessPermissions {
            allow: rules("allow"),
            deny: rules("deny"),
            ask: rules("ask"),
        },
    }
}

/// Read the control plane of a plugin folder. On top of the project-scope
/// sources of [`read_claude_control_plane`] this reads `hooks/hooks.json` and
/// the `hooks` and `mcpServers` fields of the plugin manifest, each an inline
/// object, a path inside the plugin, or a list of those. Of same-named servers
/// the last wins, in the order Claude Code loads them: `.mcp.json`, the
/// manifest's in order, then the settings files. A plugin's `.mcp.json` may
/// leave out the `mcpServers` wrapper, unless it is a link out of the plugin,
/// as [`crate::detect`] reads it.
///
/// `manifest` is the parsed `plugin.json`, or empty when the plugin has none.
pub fn read_plugin_control_plane(
    root: &str,
    manifest: &Json,
    options: ControlPlaneOptions,
) -> ClaudeControlPlane {
    let redact = !options.include_values;
    let settings = read_settings(root, redact);

    let hooks_path = path::join(root, &["hooks", "hooks.json"]);
    let mut hooks = load_json(&hooks_path)
        .map(|h| parse_hooks(Some(&events_of(&h)), &hooks_path))
        .unwrap_or_default();
    for block in manifest_blocks(&FsReader, root, manifest.get("hooks"), &hooks_path) {
        if let JsonRead::Parsed(object) = &block.read {
            hooks.extend(parse_hooks(Some(&events_of(object)), root));
        }
    }
    hooks.extend(settings.hooks);

    let mcp_path = path::join(root, &[".mcp.json"]);
    let mut lists = vec![
        load_json(&mcp_path)
            .map(|m| {
                let servers = plugin_servers(&FsReader, root, &mcp_path, &m);
                parse_mcp_servers(servers.as_ref(), &mcp_path, redact)
            })
            .unwrap_or_default(),
    ];
    lists.extend(
        manifest_blocks(&FsReader, root, manifest.get("mcpServers"), &mcp_path)
            .iter()
            .filter_map(|b| b.read.value())
            .map(|b| parse_mcp_servers(Some(&servers_of(b)), root, redact)),
    );
    lists.extend(settings.mcp_servers);

    ClaudeControlPlane {
        hooks: sort_hooks(hooks),
        mcp_servers: merge_servers(lists),
        permissions: settings.permissions,
    }
}
