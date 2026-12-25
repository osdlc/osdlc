//! The short harness ids other packages use (`claude`, `codex`, `copilot`)
//! against the slugs in the knowledge file (`claude-code`, `codex`,
//! `copilot-cli`), and the environment variables the file states for
//! credentials and for the config folder.

use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::lookup::{LookupError, LookupQuery};
use crate::query::fact;

/// Short id to knowledge slug. Covers every id in detect-harness's
/// `BUILTIN_HARNESSES` and every agent-call agent name.
pub const HARNESS_SLUGS: [(&str, &str); 11] = [
    ("antigravity", "antigravity"),
    ("claude", "claude-code"),
    ("codex", "codex"),
    ("copilot", "copilot-cli"),
    ("cursor", "cursor"),
    ("deepseek", "dsh"),
    ("droid", "droid"),
    ("grok", "grok-build"),
    ("opencode", "opencode"),
    ("pi", "pi"),
    ("qwen", "qwen-code"),
];

/// A short harness id: a key of [`HARNESS_SLUGS`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HarnessId {
    /// Antigravity, slug `antigravity`.
    Antigravity,
    /// Claude Code, slug `claude-code`.
    Claude,
    /// Codex, slug `codex`.
    Codex,
    /// GitHub Copilot CLI, slug `copilot-cli`.
    Copilot,
    /// Cursor, slug `cursor`.
    Cursor,
    /// DeepSeek Harness, slug `dsh`.
    Deepseek,
    /// Droid, slug `droid`.
    Droid,
    /// Grok Build, slug `grok-build`.
    Grok,
    /// OpenCode, slug `opencode`.
    Opencode,
    /// pi, slug `pi`.
    Pi,
    /// Qwen Code, slug `qwen-code`.
    Qwen,
}

impl HarnessId {
    /// Every id, in [`HARNESS_SLUGS`] order.
    pub const ALL: [HarnessId; 11] = [
        HarnessId::Antigravity,
        HarnessId::Claude,
        HarnessId::Codex,
        HarnessId::Copilot,
        HarnessId::Cursor,
        HarnessId::Deepseek,
        HarnessId::Droid,
        HarnessId::Grok,
        HarnessId::Opencode,
        HarnessId::Pi,
        HarnessId::Qwen,
    ];

    fn index(self) -> usize {
        Self::ALL.iter().position(|&id| id == self).unwrap_or(0)
    }

    /// The id as written, such as `claude`.
    pub fn as_str(self) -> &'static str {
        HARNESS_SLUGS[self.index()].0
    }

    /// The knowledge slug, such as `claude-code`.
    pub fn slug(self) -> &'static str {
        HARNESS_SLUGS[self.index()].1
    }
}

impl fmt::Display for HarnessId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// The knowledge slug for a short id; a slug in [`HARNESS_SLUGS`] resolves to
/// itself. `None` for anything else, a slug of the file with no short id
/// (`gemini-cli`) included.
pub fn slug_for(harness: &str) -> Option<&'static str> {
    HARNESS_SLUGS
        .iter()
        .find(|(id, slug)| *id == harness || *slug == harness)
        .map(|(_, slug)| *slug)
}

/// The short id for a knowledge slug; an id resolves to itself. `None` for
/// anything else, a slug of the file with no short id (`gemini-cli`) included.
pub fn id_for(harness: &str) -> Option<HarnessId> {
    HarnessId::ALL
        .into_iter()
        .find(|id| id.as_str() == harness)
        .or_else(|| HarnessId::ALL.into_iter().find(|id| id.slug() == harness))
}

fn fact_for(harness: &str, subject: &str) -> Result<Option<Map<String, Value>>, LookupError> {
    fact(
        slug_for(harness).unwrap_or(harness),
        subject,
        &LookupQuery::default(),
    )
}

/// The names of the environment variables that carry the harness's
/// credentials. Weak and disputed values are skipped, as in [`fact`]. Empty
/// when the harness is unknown or the file states none. `harness` is an id or
/// a slug.
///
/// # Errors
///
/// When two values fit equally well, as [`fact`] does.
pub fn credential_env(harness: &str) -> Result<Vec<String>, LookupError> {
    let value = fact_for(harness, "config/credentials-env")?;
    let Some(Value::Array(vars)) = value.as_ref().and_then(|v| v.get("vars")) else {
        return Ok(Vec::new());
    };
    Ok(vars
        .iter()
        .filter_map(|v| v.get("name").and_then(Value::as_str).map(str::to_owned))
        .collect())
}

/// The variable that moves the harness's config folder. Weak and disputed
/// values are skipped, as in [`fact`]. `None` when the harness is unknown, the
/// file states none, or the file says the variable moves the folder only partly
/// or not at all (`supported` is `partial` or `false`). `harness` is an id or a
/// slug.
///
/// # Errors
///
/// When two values fit equally well, as [`fact`] does.
pub fn config_dir_env(harness: &str) -> Result<Option<String>, LookupError> {
    let Some(value) = fact_for(harness, "config/config-dir-env")? else {
        return Ok(None);
    };
    match value.get("supported") {
        Some(Value::Bool(false)) => return Ok(None),
        Some(Value::String(s)) if s == "partial" => return Ok(None),
        _ => {}
    }
    Ok(value.get("var").and_then(Value::as_str).map(str::to_owned))
}
