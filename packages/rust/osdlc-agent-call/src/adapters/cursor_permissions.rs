//! Tool rules for cursor, which takes them only from `.cursor/cli.json`.

use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::adapters::failure::re;
use crate::js;
use crate::plan::{CapabilityNote, Support, note};

/// The rule kinds cursor's `permissions.allow` / `permissions.deny` accept.
static CURSOR_RULE: LazyLock<Regex> =
    LazyLock::new(|| re(r"^(Shell|Read|Write|WebFetch|Mcp)\(.+\)$"));
static CALL: LazyLock<Regex> = LazyLock::new(|| re(r"^([A-Za-z_][\w-]*)(?:\((.*)\))?$"));
static BASH_SUFFIX: LazyLock<Regex> = LazyLock::new(|| re(r"(:\*|\s*\*)$"));
static SPACES: LazyLock<Regex> = LazyLock::new(|| re(r"\s+"));

const READ_TOOLS: [&str; 5] = ["Read", "Grep", "Glob", "LS", "NotebookRead"];
const WRITE_TOOLS: [&str; 4] = ["Edit", "MultiEdit", "Write", "NotebookEdit"];

/// Which list of `.cursor/cli.json` a rule goes in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RuleKind {
    /// `permissions.allow`.
    Allow,
    /// `permissions.deny`.
    Deny,
}

/// One `allow_tools` / `deny_tools` entry translated to a cursor rule, or
/// dropped.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CursorRuleMapping {
    /// The cursor rule; `None` when the entry was dropped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule: Option<String>,
    /// How faithful the translation is.
    pub support: Support,
    /// What was done.
    pub detail: String,
}

/// Maps one `allow_tools` / `deny_tools` entry (claude-style names, the
/// README's reference vocabulary) to a cursor permission rule.
///
/// - `Read(p)`, `Write(p)` and entries already in cursor's `Kind(arg)` form
///   are `native`. Bare `Read` and `Write` mean `(**)`.
/// - `Grep`/`Glob`/`LS` become `Read(**)`, `Edit`/`MultiEdit`/`NotebookEdit`
///   become `Write(**)`, `Edit(p)` becomes `Write(p)`: `approximated`, as
///   cursor has one read kind and one write kind.
/// - `Bash` becomes `Shell(*)`. `Bash(git push:*)` / `Bash(git *)` become
///   `Shell(git)`, the command's first word, `approximated`. For an allow
///   entry with arguments, or without the trailing `*` (`Bash(git)` allows
///   the bare command alone), that would widen the grant, so it is dropped; a
///   deny entry keeps the wider rule, which only blocks more.
/// - `mcp__server__tool` becomes `Mcp(server:tool)`, `mcp__server` becomes
///   `Mcp(server:*)`.
/// - `WebFetch` becomes `WebFetch(*)`, `WebFetch(domain:x)` becomes
///   `WebFetch(x)`.
/// - Anything else is dropped, never passed through.
pub fn map_cursor_tool(entry: &str, kind: RuleKind) -> CursorRuleMapping {
    let name = js::trim(entry);
    if CURSOR_RULE.is_match(name) && !name.starts_with("WebFetch(domain:") {
        return CursorRuleMapping {
            rule: Some(name.to_string()),
            support: Support::Native,
            detail: format!("{name} (cursor rule, passed verbatim)"),
        };
    }
    let Some(call) = CALL.captures(name) else {
        return dropped(name, None);
    };
    let tool = call.get(1).map_or("", |m| m.as_str());
    let arg = call.get(2).map(|m| js::trim(m.as_str()));
    let has_arg = arg.is_some_and(|a| !a.is_empty());
    let arg_or = |fallback: &str| -> String {
        match arg {
            Some(a) if has_arg => a.to_string(),
            _ => fallback.to_string(),
        }
    };

    if tool == "Read" || tool == "Write" {
        let rule = format!("{tool}({})", arg_or("**"));
        return CursorRuleMapping {
            rule: Some(rule.clone()),
            support: Support::Native,
            detail: rule,
        };
    }
    if READ_TOOLS.contains(&tool) {
        return if has_arg {
            dropped(
                name,
                Some(&format!("{tool} takes no path pattern in cursor")),
            )
        } else {
            approx("Read(**)".into(), format!("{tool} -> Read(**)"))
        };
    }
    if WRITE_TOOLS.contains(&tool) {
        let rule = format!("Write({})", arg_or("**"));
        let detail = format!("{tool} -> {rule}");
        return approx(rule, detail);
    }
    if tool == "Bash" {
        let arg = arg.unwrap_or("");
        if !has_arg || arg == "*" {
            return approx("Shell(*)".into(), "Bash -> Shell(*)".into());
        }
        let stripped = BASH_SUFFIX.replace(arg, "");
        let command = js::trim(&stripped);
        let first = SPACES.split(command).next().unwrap_or("");
        if first.is_empty() || first.contains('*') {
            return dropped(name, Some("cannot derive a command name"));
        }
        // Without a trailing `*` the entry allows the bare command alone.
        if kind == RuleKind::Allow && (command != first || stripped == arg) {
            return dropped(
                name,
                Some(&format!(
                    "cursor matches the command name only; Shell({first}) would allow more than {name}"
                )),
            );
        }
        let rule = format!("Shell({first})");
        let detail = format!("{name} -> {rule} (command name only)");
        return approx(rule, detail);
    }
    if tool == "WebFetch" {
        let domain = if has_arg {
            let a = arg.unwrap_or("");
            a.strip_prefix("domain:").unwrap_or(a).to_string()
        } else {
            "*".to_string()
        };
        let rule = format!("WebFetch({domain})");
        let detail = format!("{name} -> {rule}");
        return approx(rule, detail);
    }
    if let Some(rest) = tool.strip_prefix("mcp__") {
        let mut pieces = rest.split("__");
        let server = pieces.next().unwrap_or("");
        if server.is_empty() {
            return dropped(name, None);
        }
        let rest: Vec<&str> = pieces.collect();
        let target = if rest.is_empty() {
            "*".to_string()
        } else {
            rest.join("__")
        };
        let rule = format!("Mcp({server}:{target})");
        let detail = format!("{name} -> {rule}");
        return approx(rule, detail);
    }
    dropped(name, None)
}

fn approx(rule: String, detail: String) -> CursorRuleMapping {
    CursorRuleMapping {
        rule: Some(rule),
        support: Support::Approximated,
        detail,
    }
}

fn dropped(name: &str, why: Option<&str>) -> CursorRuleMapping {
    CursorRuleMapping {
        rule: None,
        support: Support::Dropped,
        detail: format!(
            "{} dropped: {}",
            js::stringify(&Value::String(name.to_string())),
            why.unwrap_or("no cursor permission rule for this tool")
        ),
    }
}

/// The `permissions` object written to `.cursor/cli.json`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct CursorRules {
    pub(crate) allow: Vec<String>,
    pub(crate) deny: Vec<String>,
}

/// Translates both lists, appending one note per entry. `None` when no entry
/// mapped.
pub(crate) fn cursor_permissions(
    notes: &mut Vec<CapabilityNote>,
    allow_tools: &[String],
    deny_tools: &[String],
) -> Option<CursorRules> {
    let mut out = CursorRules::default();
    for (kind, field, entries) in [
        (RuleKind::Allow, "permissions.allowTools", allow_tools),
        (RuleKind::Deny, "permissions.denyTools", deny_tools),
    ] {
        for entry in entries {
            let mapping = map_cursor_tool(entry, kind);
            let list = match kind {
                RuleKind::Allow => &mut out.allow,
                RuleKind::Deny => &mut out.deny,
            };
            if let Some(rule) = mapping.rule
                && !list.contains(&rule)
            {
                list.push(rule);
            }
            let kind_name = match kind {
                RuleKind::Allow => "allow",
                RuleKind::Deny => "deny",
            };
            note(
                notes,
                field,
                mapping.support,
                format!(
                    ".cursor/cli.json permissions.{kind_name}: {}",
                    mapping.detail
                ),
            );
        }
    }
    (out.allow.len() + out.deny.len() > 0).then_some(out)
}
