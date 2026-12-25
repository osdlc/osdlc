//! The spec file `agent-call run` reads: its `run:` section, validated, and
//! the library call spec built from it.

use std::path::Path;
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::UsageError;
use super::contain::contained_path;
use super::inputs::{InputValue, Inputs, read_text};
use crate::js;
use crate::spec::{AgentCallSpec, ContextSpec, Limits, PermissionMode, PermissionSpec};

/// One part of `run.prompt`, joined with blank lines.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PromptPart {
    /// A file under `--root`, read as is.
    File(String),
    /// Literal text; `{{name}}` is replaced with an input's value.
    Text(String),
    /// An input's value.
    Input(String),
}

/// One part of `run.context`: a file the agent should consider.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ContextPart {
    /// A file under `--root`.
    File(String),
    /// An input given as `name=@path`.
    Input(String),
}

/// The `run:` section of a spec file, plus the one `setup:` field the CLI
/// reads.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunFile {
    /// `setup.harness`, the default agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setup_harness: Option<String>,
    /// `run.agent`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// `run.model`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// `run.maxTurns`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_turns: Option<u32>,
    /// `run.strict`: refuse a call with approximated or dropped fields.
    pub strict: bool,
    /// `run.permissions`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permissions: Option<PermissionSpec>,
    /// `run.prompt`, at least one part.
    pub prompt: Vec<PromptPart>,
    /// `run.context`.
    pub context: Vec<ContextPart>,
}

const MODES: [&str; 5] = ["read-only", "default", "edits", "full-auto", "bypass"];
const RUN_KEYS: [&str; 7] = [
    "agent",
    "model",
    "maxTurns",
    "strict",
    "permissions",
    "prompt",
    "context",
];
const PERMISSION_KEYS: [&str; 5] = ["mode", "allowTools", "denyTools", "tools", "locked"];

fn usage(message: impl Into<String>) -> UsageError {
    UsageError::new(message)
}

fn string_list(v: &Value, place: &str) -> Result<Vec<String>, UsageError> {
    let list = v
        .as_array()
        .filter(|items| items.iter().all(Value::is_string))
        .ok_or_else(|| usage(format!("{place} must be a list of strings")))?;
    Ok(list
        .iter()
        .filter_map(|x| x.as_str().map(str::to_string))
        .collect())
}

fn parts(
    v: Option<&Value>,
    place: &str,
    keys: &[&str],
) -> Result<Vec<(String, String)>, UsageError> {
    let Some(items) = v.and_then(Value::as_array) else {
        return Err(usage(format!("{place} must be a list")));
    };
    items
        .iter()
        .enumerate()
        .map(|(i, item)| {
            let Some(item) = item.as_object() else {
                return Err(usage(format!("{place}[{i}] must be a mapping")));
            };
            let present = js::entries(item);
            let key = match present.as_slice() {
                [(key, _)] if keys.contains(&key.as_str()) => key.as_str(),
                _ => {
                    return Err(usage(format!(
                        "{place}[{i}] must have exactly one key of: {}",
                        keys.join(", ")
                    )));
                }
            };
            let Some(value) = item[key].as_str() else {
                return Err(usage(format!("{place}[{i}].{key} must be a string")));
            };
            Ok((key.to_string(), value.to_string()))
        })
        .collect()
}

/// A YAML value as the TypeScript twin's `yaml` package gives it: mapping
/// keys become strings.
fn yaml_to_json(value: serde_yaml::Value) -> Result<Value, String> {
    use serde_yaml::Value as Y;
    Ok(match value {
        Y::Null => Value::Null,
        Y::Bool(b) => Value::Bool(b),
        Y::Number(n) => {
            if let Some(i) = n.as_i64() {
                Value::from(i)
            } else if let Some(u) = n.as_u64() {
                Value::from(u)
            } else {
                n.as_f64()
                    .and_then(serde_json::Number::from_f64)
                    .map_or(Value::Null, Value::Number)
            }
        }
        Y::String(s) => Value::String(s),
        Y::Sequence(items) => Value::Array(
            items
                .into_iter()
                .map(yaml_to_json)
                .collect::<Result<_, _>>()?,
        ),
        Y::Mapping(mapping) => {
            let mut out = Map::new();
            for (key, value) in mapping {
                let key = match key {
                    Y::String(s) => s,
                    Y::Bool(b) => b.to_string(),
                    Y::Null => String::new(),
                    Y::Number(n) => match yaml_to_json(Y::Number(n))? {
                        Value::Number(n) => js::stringify(&Value::Number(n)),
                        _ => return Err("unsupported mapping key".into()),
                    },
                    _ => return Err("unsupported mapping key".into()),
                };
                out.insert(key, yaml_to_json(value)?);
            }
            Value::Object(out)
        }
        Y::Tagged(tagged) => yaml_to_json(tagged.value)?,
    })
}

/// One YAML document. A source with no content (empty, or blank and
/// comment lines only) reads as null, as the `yaml` package's `parse` does;
/// the oldest serde_yaml 0.9 releases refuse it with an end-of-input error.
fn read_yaml(text: &str) -> Result<serde_yaml::Value, String> {
    let no_content = text.lines().all(|line| {
        let line = line.trim();
        line.is_empty() || line.starts_with('#')
    });
    if no_content {
        return Ok(serde_yaml::Value::Null);
    }
    serde_yaml::from_str(text).map_err(|e| e.to_string())
}

/// Parses YAML or JSON text (JSON when `ext` is `.json`, else YAML) into a
/// validated [`RunFile`].
///
/// # Errors
/// A [`UsageError`] naming the first problem, in the order the TypeScript
/// twin checks. The text after `cannot parse spec: ` is the parser's own
/// message and differs between the twins.
pub fn parse_spec_text(text: &str, ext: &str) -> Result<RunFile, UsageError> {
    let doc: Value = if ext == ".json" {
        serde_json::from_str(text).map_err(|e| e.to_string())
    } else {
        read_yaml(text).and_then(yaml_to_json)
    }
    .map_err(|e| usage(format!("cannot parse spec: {e}")))?;
    let Some(doc) = doc.as_object() else {
        return Err(usage("spec must be a mapping"));
    };
    let Some(run) = doc.get("run").and_then(Value::as_object) else {
        return Err(usage("spec has no run: section"));
    };
    for (key, _) in js::entries(run) {
        if !RUN_KEYS.contains(&key.as_str()) {
            return Err(usage(format!("unknown run.{key}")));
        }
    }

    let mut out = RunFile::default();
    if let Some(harness) = doc
        .get("setup")
        .and_then(Value::as_object)
        .and_then(|setup| setup.get("harness"))
        .and_then(Value::as_str)
    {
        out.setup_harness = Some(harness.to_string());
    }
    if let Some(agent) = run.get("agent") {
        let agent = agent
            .as_str()
            .ok_or_else(|| usage("run.agent must be a string"))?;
        out.agent = Some(agent.to_string());
    }
    if let Some(model) = run.get("model") {
        let model = model
            .as_str()
            .ok_or_else(|| usage("run.model must be a string"))?;
        out.model = Some(model.to_string());
    }
    if let Some(turns) = run.get("maxTurns") {
        let turns = turns
            .as_f64()
            .filter(|n| n.fract() == 0.0 && *n >= 1.0 && *n <= f64::from(u32::MAX))
            .ok_or_else(|| usage("run.maxTurns must be a positive integer"))?;
        #[allow(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a whole number in u32's range"
        )]
        let turns = turns as u32;
        out.max_turns = Some(turns);
    }
    if let Some(strict) = run.get("strict") {
        out.strict = strict
            .as_bool()
            .ok_or_else(|| usage("run.strict must be true or false"))?;
    }
    if let Some(p) = run.get("permissions") {
        let p = p
            .as_object()
            .ok_or_else(|| usage("run.permissions must be a mapping"))?;
        for (key, _) in js::entries(p) {
            if !PERMISSION_KEYS.contains(&key.as_str()) {
                return Err(usage(format!("unknown run.permissions.{key}")));
            }
        }
        let mut permissions = PermissionSpec::default();
        if let Some(mode) = p.get("mode") {
            permissions.mode = Some(
                mode.as_str()
                    .filter(|m| MODES.contains(m))
                    .and_then(|m| serde_json::from_value::<PermissionMode>(Value::from(m)).ok())
                    .ok_or_else(|| {
                        usage(format!(
                            "run.permissions.mode must be one of: {}",
                            MODES.join(", ")
                        ))
                    })?,
            );
        }
        if let Some(v) = p.get("allowTools") {
            permissions.allow_tools = Some(string_list(v, "run.permissions.allowTools")?);
        }
        if let Some(v) = p.get("denyTools") {
            permissions.deny_tools = Some(string_list(v, "run.permissions.denyTools")?);
        }
        if let Some(v) = p.get("tools") {
            permissions.tools = Some(string_list(v, "run.permissions.tools")?);
        }
        if let Some(v) = p.get("locked") {
            permissions.locked = Some(
                v.as_bool()
                    .ok_or_else(|| usage("run.permissions.locked must be true or false"))?,
            );
        }
        out.permissions = Some(permissions);
    }
    out.prompt = parts(run.get("prompt"), "run.prompt", &["file", "text", "input"])?
        .into_iter()
        .map(|(key, value)| match key.as_str() {
            "file" => PromptPart::File(value),
            "text" => PromptPart::Text(value),
            _ => PromptPart::Input(value),
        })
        .collect();
    if out.prompt.is_empty() {
        return Err(usage("run.prompt needs at least one part"));
    }
    if run.contains_key("context") {
        out.context = parts(run.get("context"), "run.context", &["file", "input"])?
            .into_iter()
            .map(|(key, value)| match key.as_str() {
                "file" => ContextPart::File(value),
                _ => ContextPart::Input(value),
            })
            .collect();
    }
    Ok(out)
}

/// `path.extname(path).toLowerCase()`: the last `.` of the base name and
/// what follows, unless the name starts with it.
pub(crate) fn extname(path: &Path) -> String {
    let base = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    match base.rfind('.') {
        Some(i) if i > 0 => base[i..].to_lowercase(),
        _ => String::new(),
    }
}

/// Reads and parses a spec file: JSON by a `.json` extension, else YAML.
///
/// # Errors
/// A [`UsageError`] when the file cannot be read or does not validate.
pub fn load_spec_file(path: &Path) -> Result<RunFile, UsageError> {
    let text =
        read_text(path).map_err(|e| usage(format!("cannot read spec {}: {e}", path.display())))?;
    parse_spec_text(&text, &extname(path))
}

static SLOT: LazyLock<Regex> =
    LazyLock::new(|| crate::adapters::failure::re(r"\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}"));

/// Replaces `{{name}}` with the input's value.
///
/// # Errors
/// A [`UsageError`] for the first name no input gives.
pub fn substitute(text: &str, inputs: &Inputs) -> Result<String, UsageError> {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for caps in SLOT.captures_iter(text) {
        let whole = caps.get(0).expect("group 0");
        let name = &caps[1];
        let Some(input) = inputs.get(name) else {
            return Err(usage(format!(
                "text part uses {{{{{name}}}}} but no --input {name}=... was given"
            )));
        };
        out.push_str(&text[last..whole.start()]);
        out.push_str(&input.value);
        last = whole.end();
    }
    out.push_str(&text[last..]);
    Ok(out)
}

/// The library call spec built from a run section, and the fields it cannot
/// express.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedCall {
    /// The call spec.
    pub spec: AgentCallSpec,
    /// Fields of the run section the library's spec cannot express, each
    /// reported as dropped.
    pub unsupported: Vec<Unsupported>,
}

/// A run-section field the library's spec cannot express.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Unsupported {
    /// The field.
    pub field: String,
    /// Why.
    pub detail: String,
}

fn require_input<'a>(inputs: &'a Inputs, name: &str) -> Result<&'a InputValue, UsageError> {
    inputs.get(name).ok_or_else(|| {
        usage(format!(
            "missing required input \"{name}\" (--input {name}=...)"
        ))
    })
}

/// Builds the library call spec from a parsed run section. Reads `file:`
/// parts under `root`.
///
/// The spec sets no `cwd`: the agent runs in the current directory (in CI,
/// the pull request's checkout), while `root` is the trusted checkout the
/// spec and prompts come from.
///
/// # Errors
/// A [`UsageError`] for a path outside `root`, a file that cannot be read,
/// or a missing input.
pub fn resolve_call(
    run: &RunFile,
    root: &Path,
    inputs: &Inputs,
) -> Result<ResolvedCall, UsageError> {
    let prompt = run
        .prompt
        .iter()
        .map(|part| match part {
            PromptPart::File(rel) => {
                let path = contained_path(root, rel)?;
                read_text(&path).map_err(|e| usage(format!("cannot read {rel}: {e}")))
            }
            PromptPart::Text(text) => substitute(text, inputs),
            PromptPart::Input(name) => Ok(require_input(inputs, name)?.value.clone()),
        })
        .collect::<Result<Vec<_>, _>>()?
        .join("\n\n");

    let files = run
        .context
        .iter()
        .map(|part| match part {
            ContextPart::File(rel) => {
                let path = contained_path(root, rel)?;
                std::fs::metadata(&path).map_err(|e| usage(format!("cannot read {rel}: {e}")))?;
                Ok(path.to_string_lossy().into_owned())
            }
            ContextPart::Input(name) => {
                let input = require_input(inputs, name)?;
                input
                    .path
                    .as_ref()
                    .map(|p| p.to_string_lossy().into_owned())
                    .ok_or_else(|| {
                        usage(format!(
                            "context input \"{name}\" must be a file: pass --input {name}=@path"
                        ))
                    })
            }
        })
        .collect::<Result<Vec<_>, UsageError>>()?;

    let mut spec = AgentCallSpec::new(prompt);
    spec.model.clone_from(&run.model);
    spec.permissions.clone_from(&run.permissions);
    if !files.is_empty() {
        spec.context = Some(ContextSpec {
            files: Some(files),
            ..ContextSpec::default()
        });
    }
    if let Some(max_turns) = run.max_turns {
        spec.limits = Some(Limits {
            max_turns: Some(max_turns),
        });
    }
    Ok(ResolvedCall {
        spec,
        unsupported: Vec::new(),
    })
}
