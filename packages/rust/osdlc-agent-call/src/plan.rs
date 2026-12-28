//! A translated call as plain data, and how faithfully each field survived.

use std::path::PathBuf;

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::adapters::{AgentAdapter, PlanError};
use crate::locked::held_lock;
use crate::spec::{AgentCallSpec, OutputFormat};

/// How faithfully a spec field survived translation to a concrete CLI call.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Support {
    /// The CLI has a flag for it.
    Native,
    /// Mapped to the closest available behaviour.
    Approximated,
    /// Reproduced in the prompt.
    Emulated,
    /// The CLI cannot express it. The field was ignored.
    Dropped,
}

impl Support {
    /// `native`, `approximated`, `emulated` or `dropped`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Native => "native",
            Self::Approximated => "approximated",
            Self::Emulated => "emulated",
            Self::Dropped => "dropped",
        }
    }
}

/// How one spec field was translated for one CLI, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CapabilityNote {
    /// Dotted path into the spec, such as `permissions.mode`.
    pub field: String,
    /// How faithfully it was translated.
    pub support: Support,
    /// What was done.
    pub detail: String,
}

/// Placeholder that adapters put in argv and env values where a temp-file
/// path is needed. The runner writes [`PlannedCall::temp_files`] to a
/// per-call temp directory, then replaces the placeholder with that
/// directory's path. It replaces every occurrence in argv and env values, so
/// one in a prompt that travels in argv is replaced too, when the plan has temp
/// files.
pub const TMP_TOKEN: &str = "__AGENT_CALL_TMP__";

/// A file the runner writes into the per-call temp directory before the spawn.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TempFile {
    /// File name inside the per-call temp directory.
    pub name: String,
    /// Content written before the spawn. Empty makes an empty file, for a CLI to
    /// write to.
    pub content: String,
    /// Read the file back after the run (as [`RawProcessOutput::files`](crate::RawProcessOutput::files)).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub read_back: bool,
}

/// Combines a project file key's existing value (`None` when absent) with the
/// call's value.
pub type MergeFn = fn(Option<&Value>, &Value) -> Value;

/// An edit to a JSON file in the call's working directory, held for the
/// length of the call: `key` is set to `value`, other keys stay, and the
/// original bytes are put back afterwards (the file is deleted if it did not
/// exist).
///
/// Two edits are equal when their data is, and both have a `merge` or both
/// have none: function identity is not compared.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectFileEdit {
    /// Path relative to the working directory, such as `.cursor/cli.json`.
    pub path: String,
    /// Top-level key to replace.
    pub key: String,
    /// The key's new value.
    pub value: Value,
    /// Combines the key's existing value with `value`; `None` replaces it.
    /// Not serialized, as `JSON.stringify` drops the TypeScript function.
    #[serde(skip)]
    pub merge: Option<MergeFn>,
    /// The file's content during the call when it did not exist before, for a
    /// caller that shows the plan.
    pub preview: String,
}

impl PartialEq for ProjectFileEdit {
    fn eq(&self, other: &Self) -> bool {
        self.path == other.path
            && self.key == other.key
            && self.value == other.value
            && self.merge.is_some() == other.merge.is_some()
            && self.preview == other.preview
    }
}

/// Why a project file's text cannot take an edit.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{path} exists but is not a JSON object; not touching it")]
pub struct NotAJsonObject {
    /// The edit's path.
    pub path: String,
}

impl ProjectFileEdit {
    /// The file's text after the edit, from its text before (`None` when it
    /// does not exist): the other keys stay in place, and the result is
    /// written as `JSON.stringify(_, null, 2)` with a final newline.
    ///
    /// # Errors
    /// [`NotAJsonObject`] when the existing text is not a JSON object.
    pub fn edited(&self, original: Option<&str>) -> Result<String, NotAJsonObject> {
        let mut json = serde_json::Map::new();
        if let Some(text) = original {
            match serde_json::from_str::<Value>(text) {
                Ok(Value::Object(map)) => json = map,
                _ => {
                    return Err(NotAJsonObject {
                        path: self.path.clone(),
                    });
                }
            }
        }
        let value = match self.merge {
            Some(merge) => merge(json.get(&self.key), &self.value),
            None => self.value.clone(),
        };
        json.insert(self.key.clone(), value);
        Ok(crate::js::stringify_pretty(&Value::Object(json)) + "\n")
    }
}

/// A translated call, as plain data. [`plan_call`] returns one without
/// running anything, so you can inspect, log or snapshot-test the exact
/// command an adapter would run.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedCall {
    /// The adapter's name.
    pub agent: String,
    /// `argv[0]` is the binary.
    pub argv: Vec<String>,
    /// Written to the child's stdin when set (how most prompts travel).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stdin: Option<String>,
    /// The prompt when it travels in argv rather than stdin, kept so a
    /// conversation can report it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    /// Environment additions, merged over the parent's by the runner.
    pub env: IndexMap<String, String>,
    /// The working directory.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<PathBuf>,
    /// The output format actually requested from the CLI.
    pub output_format: OutputFormat,
    /// Files written to the per-call temp directory.
    pub temp_files: Vec<TempFile>,
    /// Project files edited for the length of the call. `None` when none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_files: Option<Vec<ProjectFileEdit>>,
    /// One note per spec field that did not map one to one.
    pub notes: Vec<CapabilityNote>,
    /// The spec this call was planned from.
    pub spec: AgentCallSpec,
}

impl PlannedCall {
    /// A plan with only what every plan has; the adapters fill in the rest.
    pub(crate) fn new(agent: &str, spec: &AgentCallSpec, output_format: OutputFormat) -> Self {
        Self {
            agent: agent.to_string(),
            argv: Vec::new(),
            stdin: None,
            prompt: None,
            env: spec.env_map(),
            cwd: spec.cwd.clone(),
            output_format,
            temp_files: Vec::new(),
            project_files: None,
            notes: Vec::new(),
            spec: spec.clone(),
        }
    }
}

/// Plans a call without running it: the exact argv, stdin, env, temp files
/// and capability notes the adapter would use. It has no side effects.
///
/// # Errors
/// Whatever the adapter's `plan` returns: a [`template_adapter`](crate::template_adapter)
/// whose slots do not fit the spec's model or effort, or a
/// [`custom_adapter`](crate::custom_adapter) whose `args` failed. Also
/// [`PlanError::LockedRefused`] when `spec.permissions.locked` is set and the
/// adapter cannot hold to it, or another field of the spec would loosen it.
pub fn plan_call(
    adapter: &dyn AgentAdapter,
    spec: &AgentCallSpec,
) -> Result<PlannedCall, PlanError> {
    held_lock(adapter.plan(spec)?, spec)
}

pub(crate) fn note(
    notes: &mut Vec<CapabilityNote>,
    field: &str,
    support: Support,
    detail: impl Into<String>,
) {
    notes.push(CapabilityNote {
        field: field.to_string(),
        support,
        detail: detail.into(),
    });
}
