//! The harness model: a JSON-safe description of a coding-agent plugin.
//!
//! A "harness" here is what a coding agent runs inside: the capabilities it
//! can invoke, the context it carries, the tools it may use, the MCP servers
//! it can reach, the permissions that limit it, and the lifecycle hooks that
//! run around it. This module holds the shape of that description, read from
//! a Claude Code plugin folder by [`super::read_plugin`].
//!
//! The model is plain serde data, so it is also its own exchange format: it
//! serializes to the JSON the TypeScript package's Zod schemas describe, and
//! deserializing fills the same defaults those schemas do. [`HarnessModel::validate`]
//! checks what the schemas check beyond the shape (non-empty names).

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub use crate::report::McpTransport;

/// Schema version of the model. A model of another version does not deserialize.
pub const HARNESS_MODEL_VERSION: &str = "2";

/// Plugin identity, from the plugin manifest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HarnessMetadata {
    /// Machine name or plugin id (kebab-case), e.g. `my-plugin`.
    pub name: String,
    /// A version string, usually semver, or `unknown`.
    pub version: String,
    /// One-paragraph human description.
    #[serde(default)]
    pub description: String,
    /// Author name, when the source manifest declares one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    /// Project homepage or repo URL, when declared.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub homepage: Option<String>,
}

/// A file that ships with a skill or command. Contents are kept as text; the
/// executable bit is kept so a launcher script stays runnable.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HarnessResource {
    /// Path relative to the capability's own folder (e.g. `start_task.ts`).
    pub path: String,
    /// File contents, verbatim.
    pub contents: String,
    /// True when the source file carried a user-executable bit.
    #[serde(default)]
    pub executable: bool,
}

/// Whether a capability is a `skill` (model-invoked) or a `command`
/// (user-invoked, a `/name` slash command).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CapabilityKind {
    /// Model-invoked.
    #[default]
    Skill,
    /// User-invoked.
    Command,
}

/// A skill or command, with its instructions, resources and annotations.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessCapability {
    /// Kebab id, unique within the harness (`task-work`).
    pub name: String,
    /// Skill or command.
    #[serde(default)]
    pub kind: CapabilityKind,
    /// What it does and when to use it.
    #[serde(default)]
    pub description: String,
    /// Markdown instruction body the agent follows.
    #[serde(default)]
    pub instructions: String,
    /// Tools the capability is permitted to use.
    #[serde(default)]
    pub allowed_tools: Vec<String>,
    /// CLI-style argument hint, for commands that take arguments.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub argument_hint: Option<String>,
    /// Helper files next to the capability, by path relative to it.
    #[serde(default)]
    pub resources: Vec<HarnessResource>,
    /// Front matter keys with no field of their own (e.g. `need_human_review`).
    #[serde(default)]
    pub annotations: IndexMap<String, Value>,
}

/// A lifecycle hook: a shell `action` run on `event`, optionally limited by a `matcher`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HarnessHook {
    /// Lifecycle event name, in Claude Code's own spelling.
    pub event: String,
    /// Tool name or pattern that limits when the hook runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub matcher: Option<String>,
    /// The shell command to run.
    pub action: String,
}

/// An MCP server the harness can reach. Values are redacted by the readers
/// unless asked to keep them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HarnessMcpServer {
    /// Server id, unique within the harness.
    pub name: String,
    /// The transport.
    #[serde(default)]
    pub transport: McpTransport,
    /// stdio: the binary to launch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    /// stdio: launch arguments.
    #[serde(default)]
    pub args: Vec<String>,
    /// stdio: environment overrides.
    #[serde(default)]
    pub env: IndexMap<String, String>,
    /// http/sse: the endpoint URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// http/sse: request headers.
    #[serde(default)]
    pub headers: IndexMap<String, String>,
}

/// The `allow`, `deny` and `ask` rule lists of Claude settings, from every scope.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct HarnessPermissions {
    /// Allow rules.
    #[serde(default)]
    pub allow: Vec<String>,
    /// Deny rules.
    #[serde(default)]
    pub deny: Vec<String>,
    /// Ask rules.
    #[serde(default)]
    pub ask: Vec<String>,
}

/// A shared context document: a markdown file under the documents folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HarnessDocument {
    /// Path under the documents folder, without `.md` (`commit-messages`).
    pub name: String,
    /// Full markdown document, verbatim.
    #[serde(default)]
    pub body: String,
}

fn model_version() -> String {
    HARNESS_MODEL_VERSION.to_owned()
}

fn check_version<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    let v = String::deserialize(d)?;
    if v == HARNESS_MODEL_VERSION {
        Ok(v)
    } else {
        Err(serde::de::Error::custom(format!(
            "modelVersion must be \"{HARNESS_MODEL_VERSION}\", not \"{v}\""
        )))
    }
}

/// The typed model of one plugin folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessModel {
    /// See [`HARNESS_MODEL_VERSION`].
    #[serde(default = "model_version", deserialize_with = "check_version")]
    pub model_version: String,
    /// Plugin identity.
    pub metadata: HarnessMetadata,
    /// Capabilities, sorted by `name` for a deterministic emit.
    #[serde(default)]
    pub capabilities: Vec<HarnessCapability>,
    /// Lifecycle hooks.
    #[serde(default)]
    pub hooks: Vec<HarnessHook>,
    /// MCP servers, sorted by `name`.
    #[serde(default)]
    pub mcp_servers: Vec<HarnessMcpServer>,
    /// Tool permissions.
    #[serde(default)]
    pub permissions: HarnessPermissions,
    /// Shared context documents, sorted by `name`.
    #[serde(default)]
    pub documents: Vec<HarnessDocument>,
}

/// What [`HarnessModel::validate`] found: a field the schema requires to be non-empty, by path.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{path}: must not be empty")]
pub struct ModelError {
    /// The field, as `capabilities.0.name`.
    pub path: String,
}

impl HarnessModel {
    /// Check what the TypeScript schema checks beyond the shape: every name,
    /// version, path, event and action is non-empty, and the version is
    /// [`HARNESS_MODEL_VERSION`].
    ///
    /// # Errors
    ///
    /// The first field that is empty.
    pub fn validate(&self) -> Result<(), ModelError> {
        let empty = |path: String, value: &str| {
            if value.is_empty() {
                Err(ModelError { path })
            } else {
                Ok(())
            }
        };
        if self.model_version != HARNESS_MODEL_VERSION {
            return Err(ModelError {
                path: "modelVersion".into(),
            });
        }
        empty("metadata.name".into(), &self.metadata.name)?;
        empty("metadata.version".into(), &self.metadata.version)?;
        for (i, c) in self.capabilities.iter().enumerate() {
            empty(format!("capabilities.{i}.name"), &c.name)?;
            for (j, r) in c.resources.iter().enumerate() {
                empty(format!("capabilities.{i}.resources.{j}.path"), &r.path)?;
            }
        }
        for (i, h) in self.hooks.iter().enumerate() {
            empty(format!("hooks.{i}.event"), &h.event)?;
            empty(format!("hooks.{i}.action"), &h.action)?;
        }
        for (i, s) in self.mcp_servers.iter().enumerate() {
            empty(format!("mcpServers.{i}.name"), &s.name)?;
        }
        for (i, d) in self.documents.iter().enumerate() {
            empty(format!("documents.{i}.name"), &d.name)?;
        }
        Ok(())
    }

    /// The total number of resource files across every capability.
    pub fn count_resources(&self) -> usize {
        self.capabilities.iter().map(|c| c.resources.len()).sum()
    }

    /// Capabilities of a given kind, in model order.
    pub fn capabilities_of_kind(&self, kind: CapabilityKind) -> Vec<&HarnessCapability> {
        self.capabilities
            .iter()
            .filter(|c| c.kind == kind)
            .collect()
    }
}
