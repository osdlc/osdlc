//! Parse hooks files into report entries.
//!
//! Both [`crate::detect`] and the [`crate::model`] plugin reader use these.
//! Two layouts:
//!   - nested (Claude Code and Codex): `{ "<Event>": [{ matcher?, hooks: [handler] }] }`;
//!   - flat (Cursor): `{ "<event>": [handler] }`, where a handler may carry its own `matcher`.
//!
//! Codex runs a hook only after the user approves it, and records the approval
//! in `config.toml` under `[hooks.state."<hooks.json>:<event>:<group>:<hook>"]`
//! with the hash of the hook as it was approved. [`codex_hook_hash`] and the
//! trust rule were checked against Codex 0.162.

use std::sync::OnceLock;

use regex::Regex;
use serde_json::{Number, Value, json};
use sha2::{Digest, Sha256};

pub use super::mcp::Origin;
use crate::json::{Json, js_number, sorted_json, string_of};
use crate::report::{Hook, HookTrust};

/// Decides a nested hook's trust from its event, its group and handler
/// positions, its group and its handler.
pub type TrustOf<'a> = &'a dyn Fn(&str, usize, usize, &Json, &Json) -> HookTrust;

fn handler(event: &str, matcher: Option<String>, hook: &Json, from: &Origin) -> Hook {
    Hook {
        event: event.to_owned(),
        matcher,
        kind: string_of(hook.get("type")).unwrap_or_else(|| "command".into()),
        command: string_of(hook.get("command")),
        timeout: hook
            .get("timeout")
            .and_then(|v| match v {
                // A match, not `Value::as_number`: that is newer than the workspace's
                // serde_json floor (1.0.100), which the minimal-versions job builds against.
                Value::Number(n) => Some(n),
                _ => None,
            })
            .map(js_number),
        scope: from.scope,
        origin: from.origin.clone(),
        source: from.source.clone(),
        trust: None,
    }
}

/// Parse a nested events map. With `trust_of`, each handler carries its trust;
/// it gets the event, the group and handler positions, the group and the handler.
pub fn parse_nested_hooks(
    value: Option<&Value>,
    from: &Origin,
    trust_of: Option<TrustOf<'_>>,
) -> Vec<Hook> {
    let Some(Value::Object(events)) = value else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (event, groups) in events {
        let Value::Array(groups) = groups else {
            continue;
        };
        for (g, raw_group) in groups.iter().enumerate() {
            let Some(group) = raw_group.as_object() else {
                continue;
            };
            let Some(Value::Array(hooks)) = group.get("hooks") else {
                continue;
            };
            let matcher = string_of(group.get("matcher"));
            for (h, raw_hook) in hooks.iter().enumerate() {
                let Some(hook) = raw_hook.as_object() else {
                    continue;
                };
                let mut entry = handler(event, matcher.clone(), hook, from);
                if let Some(trust_of) = trust_of {
                    entry.trust = Some(trust_of(event, g, h, group, hook));
                }
                out.push(entry);
            }
        }
    }
    out
}

/// Parse a flat events map (Cursor).
pub fn parse_flat_hooks(value: Option<&Value>, from: &Origin) -> Vec<Hook> {
    let Some(Value::Object(events)) = value else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (event, entries) in events {
        let Value::Array(entries) = entries else {
            continue;
        };
        for raw in entries {
            let Some(hook) = raw.as_object() else {
                continue;
            };
            out.push(handler(event, string_of(hook.get("matcher")), hook, from));
        }
    }
    out
}

/// The events map of a Claude Code plugin hooks block: a hooks file wraps it
/// in `hooks`, and an inline `plugin.json` block is the map itself.
pub fn events_of(block: &Json) -> Value {
    match block.get("hooks") {
        Some(v @ Value::Object(_)) => v.clone(),
        _ => Value::Object(block.clone()),
    }
}

/// `PostToolUse` to `post_tool_use`: the event segment of Codex's trust key.
pub fn snake_event(event: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new("([a-z0-9])([A-Z])").expect("the pattern compiles"));
    re.replace_all(event, "${1}_${2}").to_lowercase()
}

fn number(f: f64) -> Value {
    Number::from_f64(f).map_or(Value::Null, |n| Value::Number(js_number(&n)))
}

/// The hash Codex records as `trusted_hash` when the user approves a command
/// hook: sha256 of the sorted JSON of `{ event_name, matcher?, hooks: [handler] }`,
/// with the handler normalised. `async` defaults to false. `timeout` defaults
/// to 600 s (at least 1 s). For `Interrupt` and `SessionEnd` it defaults to
/// 1 s and is clamped to 1–3 s. Unset optional fields are omitted.
pub fn codex_hook_hash(event: &str, group: &Json, hook: &Json) -> String {
    let short = event == "Interrupt" || event == "SessionEnd";
    let given = hook.get("timeout").and_then(Value::as_f64);
    let timeout = if short {
        given.unwrap_or(1.0).clamp(1.0, 3.0)
    } else {
        given.unwrap_or(600.0).max(1.0)
    };
    let field = |name: &str| hook.get(name).cloned().unwrap_or(Value::Null);
    let windows = match hook.get("commandWindows") {
        None | Some(Value::Null) => field("command_windows"),
        Some(v) => v.clone(),
    };
    let handler = json!({
        "type": "command",
        "command": field("command"),
        "commandWindows": windows,
        "timeout": number(timeout),
        "async": hook.get("async") == Some(&Value::Bool(true)),
        "statusMessage": field("statusMessage"),
        "additionalContextLimit": field("additionalContextLimit"),
    });
    let identity = json!({
        "event_name": snake_event(event),
        "matcher": group.get("matcher").filter(|m| m.is_string()).cloned().unwrap_or(Value::Null),
        "hooks": [handler],
    });
    let digest = Sha256::digest(sorted_json(&identity).as_bytes());
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    format!("sha256:{hex}")
}

/// The `[hooks.state]` table of a parsed Codex `config.toml`; empty when there is none.
pub fn codex_hook_state(config: Option<&Json>) -> Json {
    config
        .and_then(|c| c.get("hooks"))
        .and_then(Value::as_object)
        .and_then(|h| h.get("state"))
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default()
}

/// Codex's trust for a hook recorded under any of `keys`: `trusted` when a
/// recorded hash is the hook's current hash (and not disabled), `modified`
/// when it was approved but has changed since, `untrusted` when it was never
/// approved or the user disabled it.
pub fn codex_trust<S: AsRef<str>>(state: &Json, keys: &[S], hash: &str) -> HookTrust {
    let recorded: Vec<&str> = keys
        .iter()
        .filter_map(|k| state.get(k.as_ref()).and_then(Value::as_object))
        .filter(|e| e.get("enabled") != Some(&Value::Bool(false)))
        .filter_map(|e| e.get("trusted_hash").and_then(Value::as_str))
        .filter(|h| !h.is_empty())
        .collect();
    if recorded.contains(&hash) {
        HookTrust::Trusted
    } else if recorded.is_empty() {
        HookTrust::Untrusted
    } else {
        HookTrust::Modified
    }
}
