//! The harness ids this crate knows, and the other names callers use for them.

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

/// A built-in harness id. The ids are short, lower-case and fixed, so a
/// harness report can be joined to a tool list by id.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BuiltinHarness {
    /// Claude Code, `claude`.
    Claude,
    /// Codex, `codex`.
    Codex,
    /// Cursor, `cursor`.
    Cursor,
    /// OpenCode, `opencode`.
    Opencode,
    /// pi, `pi`.
    Pi,
    /// Antigravity, `antigravity`.
    Antigravity,
    /// Grok Build, `grok`.
    Grok,
}

/// The built-in harnesses, in report order.
pub const BUILTIN_HARNESSES: [BuiltinHarness; 7] = [
    BuiltinHarness::Claude,
    BuiltinHarness::Codex,
    BuiltinHarness::Cursor,
    BuiltinHarness::Opencode,
    BuiltinHarness::Pi,
    BuiltinHarness::Antigravity,
    BuiltinHarness::Grok,
];

/// Other names for the built-in harnesses: spellings seen in other tools
/// (`claude-code`, `codex-cli`, `open-code`, `grok-build`) and the binary names that differ
/// from the id (`cursor-agent`, `agy`).
pub const HARNESS_ALIASES: [(&str, BuiltinHarness); 6] = [
    ("claude-code", BuiltinHarness::Claude),
    ("codex-cli", BuiltinHarness::Codex),
    ("cursor-agent", BuiltinHarness::Cursor),
    ("open-code", BuiltinHarness::Opencode),
    ("agy", BuiltinHarness::Antigravity),
    ("grok-build", BuiltinHarness::Grok),
];

impl BuiltinHarness {
    /// The id, such as `claude`.
    pub fn as_str(self) -> &'static str {
        match self {
            BuiltinHarness::Claude => "claude",
            BuiltinHarness::Codex => "codex",
            BuiltinHarness::Cursor => "cursor",
            BuiltinHarness::Opencode => "opencode",
            BuiltinHarness::Pi => "pi",
            BuiltinHarness::Antigravity => "antigravity",
            BuiltinHarness::Grok => "grok",
        }
    }
}

impl fmt::Display for BuiltinHarness {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// `name` is not a built-in id.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("not a built-in harness id: {0}")]
pub struct UnknownHarness(pub String);

impl FromStr for BuiltinHarness {
    type Err = UnknownHarness;

    /// The id itself only; [`harness_id`] also takes an alias.
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        BUILTIN_HARNESSES
            .into_iter()
            .find(|h| h.as_str() == s)
            .ok_or_else(|| UnknownHarness(s.to_owned()))
    }
}

/// The built-in id for `name`, which may be an id or an alias; `None` for anything else.
pub fn harness_id(name: &str) -> Option<BuiltinHarness> {
    name.parse().ok().or_else(|| {
        HARNESS_ALIASES
            .iter()
            .find(|(alias, _)| *alias == name)
            .map(|(_, id)| *id)
    })
}
