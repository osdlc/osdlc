//! Parse MCP server maps into report entries, redacting secret values.
//!
//! Two spellings: the JSON `mcpServers` map Claude Code and Cursor share
//! (`type`, `command`, `args`, `env`, `url`, `headers`), and Codex's TOML
//! `[mcp_servers.<name>]` tables (`command`, `args`, `env`, `url`,
//! `http_headers`). Both [`crate::detect`] and the [`crate::model`] plugin
//! reader use these.

use std::collections::BTreeSet;

use indexmap::IndexMap;
use serde_json::Value;

use super::redact::{redact_args, redact_url, string_record};
use crate::json::{Json, str_of, strings};
use crate::locations::Scope;
use crate::report::{McpServer, McpTransport};

/// Where a server map came from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Origin {
    /// The scope.
    pub scope: Scope,
    /// `user`, `project`, `local`, `managed`, or `plugin:<id>`.
    pub origin: String,
    /// The file.
    pub source: String,
}

/// An MCP file wraps its servers map in `mcpServers`; an inline block is the map itself.
pub fn servers_of(block: &Json) -> Value {
    match block.get("mcpServers") {
        Some(v @ Value::Object(_)) => v.clone(),
        _ => Value::Object(block.clone()),
    }
}

fn server(name: &str, from: &Origin, transport: McpTransport, active: bool) -> McpServer {
    McpServer {
        name: name.to_owned(),
        transport,
        command: None,
        args: Vec::new(),
        env: IndexMap::new(),
        url: None,
        headers: IndexMap::new(),
        scope: from.scope,
        origin: from.origin.clone(),
        source: from.source.clone(),
        active,
    }
}

/// Parse a JSON `{ name: server }` map. Every server starts `active`; see [`mark_active`].
pub fn parse_json_mcp(value: Option<&Value>, from: &Origin, redact: bool) -> Vec<McpServer> {
    let Some(Value::Object(map)) = value else {
        return Vec::new();
    };
    map.iter()
        .filter_map(|(name, raw)| {
            let def = raw.as_object()?;
            let kind = def.get("type").and_then(Value::as_str);
            let url = str_of(def.get("url"));
            let remote = matches!(kind, Some("http" | "sse" | "streamable-http")) || url.is_some();
            let transport = match (remote, kind) {
                (false, _) => McpTransport::Stdio,
                (true, Some("sse")) => McpTransport::Sse,
                (true, _) => McpTransport::Http,
            };
            let mut s = server(name, from, transport, true);
            if remote {
                s.headers = string_record(def.get("headers"), redact);
            } else {
                let args = strings(def.get("args"));
                s.args = if redact { redact_args(&args) } else { args };
                s.command = str_of(def.get("command"));
                s.env = string_record(def.get("env"), redact);
            }
            s.url = url.map(|u| if redact { redact_url(&u) } else { u });
            Some(s)
        })
        .collect()
}

/// Parse Codex's `mcp_servers` table. `enabled = false` makes a server inactive.
pub fn parse_codex_mcp(value: Option<&Value>, from: &Origin, redact: bool) -> Vec<McpServer> {
    let Some(Value::Object(map)) = value else {
        return Vec::new();
    };
    map.iter()
        .filter_map(|(name, raw)| {
            let def = raw.as_object()?;
            let url = str_of(def.get("url"));
            let active = def.get("enabled") != Some(&Value::Bool(false));
            let transport = if url.is_some() {
                McpTransport::Http
            } else {
                McpTransport::Stdio
            };
            let mut s = server(name, from, transport, active);
            if url.is_some() {
                s.headers = string_record(def.get("http_headers"), redact);
            } else {
                let args = strings(def.get("args"));
                s.args = if redact { redact_args(&args) } else { args };
                s.command = str_of(def.get("command"));
                s.env = string_record(def.get("env"), redact);
            }
            s.url = url.map(|u| if redact { redact_url(&u) } else { u });
            Some(s)
        })
        .collect()
}

/// Mark which servers are in effect: of the same-named servers, only the one
/// from the highest-ranked scope stays active, and a server already inactive
/// stays inactive.
///
/// `inactive_claims` decides whether an inactive server still holds its name.
/// It does in Codex, where a project `enabled = false` overrides the user's
/// table. It does not in Claude Code, where a project server that is not
/// approved is dropped before the scopes merge.
pub fn mark_active(
    servers: Vec<McpServer>,
    rank: impl Fn(&McpServer) -> i64,
    inactive_claims: bool,
) -> Vec<McpServer> {
    let mut order: Vec<usize> = (0..servers.len()).collect();
    // Highest rank first; on a tie the one listed first wins (the sort is stable).
    order.sort_by_key(|&i| std::cmp::Reverse(rank(&servers[i])));
    let mut taken = BTreeSet::new();
    let mut active = vec![false; servers.len()];
    for i in order {
        let s = &servers[i];
        if taken.contains(&s.name) || (!s.active && !inactive_claims) {
            continue;
        }
        taken.insert(s.name.clone());
        active[i] = s.active;
    }
    servers
        .into_iter()
        .zip(active)
        .map(|(s, active)| McpServer { active, ..s })
        .collect()
}
