//! [`read_plugin`]: read a Claude Code plugin folder into the [`HarnessModel`].
//!
//! Sources under `<plugin_root>/`:
//!   - `.claude-plugin/plugin.json` → `metadata`, and its inline or referenced
//!     `hooks` and `mcpServers`
//!   - `skills/<name>/SKILL.md` → one `skill` each (front matter normalized,
//!     body kept, other non-test files in the folder kept as `resources`)
//!   - `commands/<name>/SKILL.md` and flat `commands/<name>.md` → one `command` each
//!   - `<documents_dir>/**/*.md` → one `document` each (default `conventions`)
//!   - `hooks/hooks.json`, `.claude/settings{,.local}.json`, `.mcp.json` →
//!     hooks, MCP servers and permissions (see [`super::read_plugin_control_plane`])
//!
//! Skills and commands are found and named by the reader [`crate::detect`]
//! uses for an installed plugin, so both list the same ones.

use std::cell::RefCell;
use std::collections::HashMap;
use std::io::ErrorKind;
use std::path::Path;

use indexmap::IndexMap;
use serde_json::Value;

use super::control_plane::{ControlPlaneOptions, load_json, read_plugin_control_plane};
use super::schema::{
    CapabilityKind, HARNESS_MODEL_VERSION, HarnessCapability, HarnessDocument, HarnessMetadata,
    HarnessModel, HarnessResource, ModelError,
};
use crate::collate::locale_cmp;
use crate::contract::{DirEntry, TextRead, list_dir, realpath};
use crate::frontmatter::{
    argument_hint_of, frontmatter_string, parse_frontmatter, split_frontmatter,
};
use crate::json::{Json, js_string};
use crate::locations::Scope;
use crate::path;
use crate::read::artifacts::{ArtifactReader, Provenance, scan_plugin_artifacts};

/// Front matter keys the model turns into fields of their own.
const NORMALIZED_KEYS: [&str; 3] = ["description", "allowed-tools", "argument-hint"];

/// Options for [`read_plugin`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ReadPluginOptions {
    /// Keep MCP values as written.
    pub include_values: bool,
    /// Folder under the plugin root whose `.md` files become the model's
    /// documents, each named by its path under the folder without `.md`.
    /// Default `conventions`.
    pub documents_dir: Option<String>,
}

/// Why [`read_plugin`] failed.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum ReadPluginError {
    /// A file or folder exists but cannot be read.
    #[error("{path}: {source}")]
    Io {
        /// The path.
        path: String,
        /// The error.
        source: std::io::Error,
    },
    /// The derived model fails the schema.
    #[error(transparent)]
    Invalid(#[from] ModelError),
}

impl ReadPluginError {
    /// The error kind the conformance suite names: `io` or `invalid_model`.
    pub fn kind(&self) -> &'static str {
        match self {
            ReadPluginError::Io { .. } => "io",
            ReadPluginError::Invalid(_) => "invalid_model",
        }
    }
}

fn io(path: &str, source: std::io::Error) -> ReadPluginError {
    ReadPluginError::Io {
        path: path.to_owned(),
        source,
    }
}

/// An error code that means the path is not there to read.
fn is_absent(err: &std::io::Error) -> bool {
    matches!(
        err.kind(),
        ErrorKind::NotFound | ErrorKind::NotADirectory | ErrorKind::IsADirectory
    )
}

/// Coerce a front matter `allowed-tools` value to a list.
fn as_tool_list(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::Array(items)) => items.iter().map(js_string).collect(),
        // Also accept a single string separated by commas or newlines.
        Some(Value::String(s)) => s
            .split([',', '\n'])
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect(),
        _ => Vec::new(),
    }
}

/// Every regular file under `dir` as `/`-joined paths relative to `dir`,
/// sorted. A symbolic link is neither walked nor listed.
fn walk_files(dir: &str) -> Vec<String> {
    fn rec(root: &str, d: &str, out: &mut Vec<String>) {
        let Ok(entries) = std::fs::read_dir(d) else {
            return;
        };
        let mut entries: Vec<(String, std::fs::FileType)> = entries
            .filter_map(Result::ok)
            .filter_map(|e| {
                Some((
                    e.file_name().to_string_lossy().into_owned(),
                    e.file_type().ok()?,
                ))
            })
            .collect();
        entries.sort_by(|a, b| locale_cmp(&a.0, &b.0));
        for (name, ft) in entries {
            let abs = path::join(d, &[&name]);
            if ft.is_dir() {
                rec(root, &abs, out);
            } else if ft.is_file() {
                out.push(path::relative_inside(root, &abs));
            }
        }
    }
    let mut out = Vec::new();
    rec(dir, dir, &mut out);
    out
}

/// True when a path relative to the skill is a resource file (not SKILL.md or a test).
fn is_resource_path(rel: &str) -> bool {
    if rel == "SKILL.md" {
        return false;
    }
    !rel.split('/')
        .any(|s| s == "tests" || s.ends_with(".test.ts") || s.ends_with(".test.js"))
}

/// Build a [`HarnessCapability`] from a SKILL.md or command file's text.
fn capability_from_text(
    text: &str,
    name: &str,
    kind: CapabilityKind,
    resources: Vec<HarnessResource>,
) -> HarnessCapability {
    let (_, body) = split_frontmatter(text);
    let fm = parse_frontmatter(text).unwrap_or_default();
    let annotations: IndexMap<String, Value> = fm
        .iter()
        .filter(|(k, _)| !NORMALIZED_KEYS.contains(&k.as_str()))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    HarnessCapability {
        name: name.to_owned(),
        kind,
        description: frontmatter_string(fm.get("description")),
        instructions: body.trim_start_matches('\n').to_owned(),
        allowed_tools: as_tool_list(fm.get("allowed-tools")),
        argument_hint: argument_hint_of(&fm),
        resources,
        annotations,
    }
}

#[cfg(unix)]
fn is_executable(meta: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::PermissionsExt;
    meta.permissions().mode() & 0o100 != 0
}

#[cfg(not(unix))]
fn is_executable(_meta: &std::fs::Metadata) -> bool {
    false
}

/// The resource files of the skill or command folder `dir`.
fn resources_of(dir: &str) -> Result<Vec<HarnessResource>, ReadPluginError> {
    let mut out = Vec::new();
    for rel in walk_files(dir) {
        if !is_resource_path(&rel) {
            continue;
        }
        let abs = path::join(dir, &[&rel]);
        let bytes = std::fs::read(&abs).map_err(|e| io(&abs, e))?;
        let meta = std::fs::metadata(&abs).map_err(|e| io(&abs, e))?;
        out.push(HarnessResource {
            path: rel,
            contents: String::from_utf8_lossy(&bytes).into_owned(),
            executable: is_executable(&meta),
        });
    }
    Ok(out)
}

/// An [`ArtifactReader`] over the file system. Unlike [`crate::detect`]'s
/// context it fails on a file or folder that exists but cannot be read, so a
/// plugin is never read with a capability silently missing. Reads are memoized.
#[derive(Default)]
struct FsReader {
    texts: RefCell<HashMap<String, TextRead>>,
    failure: RefCell<Option<ReadPluginError>>,
}

impl FsReader {
    fn fail(&self, path: &str, err: std::io::Error) {
        self.failure
            .borrow_mut()
            .get_or_insert_with(|| io(path, err));
    }
}

impl ArtifactReader for FsReader {
    fn read_text(&self, p: &str) -> TextRead {
        if let Some(hit) = self.texts.borrow().get(p) {
            return hit.clone();
        }
        let read = match std::fs::read(p) {
            Ok(bytes) => TextRead::Parsed(String::from_utf8_lossy(&bytes).into_owned()),
            Err(e) if is_absent(&e) => TextRead::Absent,
            Err(e) => {
                self.fail(p, e);
                TextRead::Absent
            }
        };
        self.texts.borrow_mut().insert(p.to_owned(), read.clone());
        read
    }
    fn list_dir(&self, p: &str) -> Vec<DirEntry> {
        match list_dir(p) {
            Ok(entries) => entries,
            Err(e) if is_absent(&e) => Vec::new(),
            Err(e) => {
                self.fail(p, e);
                Vec::new()
            }
        }
    }
    fn realpath(&self, p: &str) -> Option<String> {
        realpath(p)
    }
    fn read_contents(&self) -> bool {
        false
    }
}

/// Read a documents folder into [`HarnessDocument`]s named by their path under it.
fn derive_documents(documents_dir: &str) -> Result<Vec<HarnessDocument>, ReadPluginError> {
    if !Path::new(documents_dir).exists() {
        return Ok(Vec::new());
    }
    let mut docs = Vec::new();
    for rel in walk_files(documents_dir) {
        let Some(name) = rel.strip_suffix(".md") else {
            continue;
        };
        let abs = path::join(documents_dir, &[&rel]);
        let bytes = std::fs::read(&abs).map_err(|e| io(&abs, e))?;
        docs.push(HarnessDocument {
            name: name.to_owned(),
            body: String::from_utf8_lossy(&bytes).into_owned(),
        });
    }
    Ok(docs)
}

/// `.claude-plugin/plugin.json` (or a bare `plugin.json`) as an object; empty when there is none.
fn load_manifest(plugin_root: &str) -> Json {
    load_json(&path::join(plugin_root, &[".claude-plugin", "plugin.json"]))
        .or_else(|| load_json(&path::join(plugin_root, &["plugin.json"])))
        .unwrap_or_default()
}

/// A manifest field as text, `fallback` when it is missing or `null`.
fn text_or(manifest: &Json, key: &str, fallback: &str) -> String {
    match manifest.get(key) {
        None | Some(Value::Null) => fallback.to_owned(),
        Some(v) => js_string(v),
    }
}

/// Derive the [`HarnessModel`] from the Claude Code plugin folder at
/// `plugin_root`. Capabilities, documents, hooks and servers are sorted, so
/// the output is stable and easy to diff. The result is checked with
/// [`HarnessModel::validate`].
///
/// A missing or unreadable `plugin.json` is not an error: the metadata then
/// reads `harness` and `unknown`.
///
/// # Errors
///
/// [`ReadPluginError::Io`] for a folder or file that exists but cannot be
/// read, and [`ReadPluginError::Invalid`] when the model fails validation.
pub fn read_plugin(
    plugin_root: &str,
    options: &ReadPluginOptions,
) -> Result<HarnessModel, ReadPluginError> {
    let manifest = load_manifest(plugin_root);
    let author = match manifest.get("author") {
        Some(Value::Object(a)) if a.contains_key("name") => Some(js_string(&a["name"])),
        Some(Value::String(s)) => Some(s.clone()),
        _ => None,
    }
    .filter(|a| !a.is_empty());

    // Skills (model-invoked) live under `skills/`, commands (user-invoked)
    // under `commands/`. A skill is a folder holding SKILL.md. A command is
    // either such a folder or a flat `<name>.md`; the folder wins when both
    // have one name.
    let reader = FsReader::default();
    let found = scan_plugin_artifacts(
        &reader,
        plugin_root,
        &Provenance {
            scope: Scope::User,
            origin: "plugin".into(),
            manager_owned: true,
        },
    );
    if let Some(err) = reader.failure.borrow_mut().take() {
        return Err(err);
    }
    let mut capabilities = Vec::new();
    for (dir, kind, artifacts) in [
        ("skills", CapabilityKind::Skill, found.skills),
        ("commands", CapabilityKind::Command, found.commands),
    ] {
        for a in artifacts {
            let TextRead::Parsed(text) = reader.read_text(&a.path) else {
                continue;
            };
            // A flat command sits in the kind folder itself and has no resources.
            let folder = path::dirname(&a.path);
            let resources = if folder == path::join(plugin_root, &[dir]) {
                Vec::new()
            } else {
                resources_of(&folder)?
            };
            capabilities.push(capability_from_text(&text, &a.name, kind, resources));
        }
    }
    capabilities.sort_by(|a, b| locale_cmp(&a.name, &b.name));

    let documents = derive_documents(&path::join(
        plugin_root,
        &[options.documents_dir.as_deref().unwrap_or("conventions")],
    ))?;

    // Hooks, MCP servers and permissions come from the plugin's own files and
    // from the root's Claude settings. A root with none contributes nothing.
    let control_plane = read_plugin_control_plane(
        plugin_root,
        &manifest,
        ControlPlaneOptions {
            include_values: options.include_values,
        },
    );

    let model = HarnessModel {
        model_version: HARNESS_MODEL_VERSION.into(),
        metadata: HarnessMetadata {
            name: text_or(&manifest, "name", "harness"),
            version: text_or(&manifest, "version", "unknown"),
            description: text_or(&manifest, "description", ""),
            author,
            homepage: manifest
                .get("homepage")
                .and_then(Value::as_str)
                .map(str::to_owned),
        },
        capabilities,
        hooks: control_plane.hooks,
        mcp_servers: control_plane.mcp_servers,
        permissions: control_plane.permissions,
        documents,
    };
    model.validate()?;
    Ok(model)
}
