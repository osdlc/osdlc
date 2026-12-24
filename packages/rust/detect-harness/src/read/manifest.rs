//! Resolve the `hooks` and `mcpServers` fields of a Claude Code `plugin.json`.
//! Each may be an inline object, a path to a JSON file inside the plugin, or a
//! list of those. Both [`crate::detect`] and the [`crate::model`] plugin
//! reader use this, each with its own [`ManifestReader`].

use std::collections::HashSet;
use std::path::Path;

use path_guard::Guard;
use serde_json::Value;

use crate::contract::{JsonRead, ProviderContext};
use crate::json::Json;
use crate::path;

/// The two reads the resolver needs. [`ProviderContext`] is one.
pub trait ManifestReader {
    /// The real path, or `None` when it does not resolve.
    fn realpath(&self, path: &str) -> Option<String>;
    /// Read a JSON file that must hold an object.
    fn read_json(&self, path: &str) -> JsonRead;
}

impl ManifestReader for ProviderContext {
    fn realpath(&self, path: &str) -> Option<String> {
        ProviderContext::realpath(self, path)
    }
    fn read_json(&self, path: &str) -> JsonRead {
        ProviderContext::read_json(self, path)
    }
}

/// Whether `inner` is inside `outer`, both real paths.
pub(crate) fn contains(outer: &str, inner: &str) -> bool {
    Guard::std()
        .contains(
            Path::new(&path::resolve(outer)),
            Path::new(&path::resolve(inner)),
        )
        .unwrap_or(false)
}

/// The real path of the file a `plugin.json` field points at, by a path
/// relative to the plugin root. `None` for a path that does not resolve inside
/// the root, by `..` or through a symbolic link. Both sides go through
/// `realpath` before the comparison. A name that merely starts with two dots
/// (`..x.json`) is inside the root.
fn referenced_file(reader: &dyn ManifestReader, root: &str, reference: &str) -> Option<String> {
    let real_root = reader.realpath(root)?;
    let target = reader.realpath(&path::resolve_from(root, reference))?;
    (target != real_root && contains(&real_root, &target)).then_some(target)
}

/// The servers map of a plugin's own `.mcp.json`, read as `block` from `file`.
/// It may leave out the `mcpServers` wrapper, but only a file inside the
/// plugin: a link out of it can lead to a JSON file that is no servers map,
/// whose keys would then be listed as servers.
pub fn plugin_servers(
    reader: &dyn ManifestReader,
    root: &str,
    file: &str,
    block: &Json,
) -> Option<Value> {
    match block.get("mcpServers") {
        Some(v @ Value::Object(_)) => Some(v.clone()),
        _ => referenced_file(reader, root, &path::resolve(file))
            .map(|_| Value::Object(block.clone())),
    }
}

/// The JSON object a `plugin.json` field points at: a path relative to the
/// plugin root, ignored when it does not resolve inside the root. The file is
/// read from its real path.
pub fn load_referenced(reader: &dyn ManifestReader, root: &str, reference: &str) -> Option<Json> {
    match reader.read_json(&referenced_file(reader, root, reference)?) {
        JsonRead::Parsed(v) => Some(v),
        _ => None,
    }
}

/// A field's values: the items of a list, or the one value.
fn items_of(value: Option<&Value>) -> Vec<&Value> {
    match value {
        None => Vec::new(),
        Some(Value::Array(items)) => items.iter().collect(),
        Some(v) => vec![v],
    }
}

/// One value of a `plugin.json` field, from [`manifest_blocks`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManifestBlock {
    /// The file the field names, absolute, or `None` for an inline object.
    pub file: Option<String>,
    /// The object, or why the file gives none. Never [`JsonRead::Absent`].
    pub read: JsonRead,
}

/// The values of a `plugin.json` field, in order: inline objects and the files
/// it names. `default_file` is the file the harness reads without being told
/// (`hooks/hooks.json`, `.mcp.json`): naming it again, or naming one file
/// twice, adds nothing. Files are compared by real path. An MCP bundle
/// (`.mcpb`, `.dxt`) is an archive, not JSON, and is skipped.
pub fn manifest_blocks(
    reader: &dyn ManifestReader,
    root: &str,
    value: Option<&Value>,
    default_file: &str,
) -> Vec<ManifestBlock> {
    let mut seen: HashSet<String> = reader.realpath(default_file).into_iter().collect();
    items_of(value)
        .into_iter()
        .filter_map(|item| match item {
            Value::String(r) if [".mcpb", ".dxt"].iter().any(|ext| r.ends_with(ext)) => None,
            Value::String(reference) => {
                let target = referenced_file(reader, root, reference)?;
                let read = reader.read_json(&target);
                if read == JsonRead::Absent || !seen.insert(target) {
                    return None;
                }
                let file = Some(path::resolve_from(root, reference));
                Some(ManifestBlock { file, read })
            }
            Value::Object(o) => Some(ManifestBlock {
                file: None,
                read: JsonRead::Parsed(o.clone()),
            }),
            _ => None,
        })
        .collect()
}

/// The objects a `plugin.json` field stands for: inline objects and the files it names.
pub fn manifest_objects(
    reader: &dyn ManifestReader,
    root: &str,
    value: Option<&Value>,
) -> Vec<Json> {
    items_of(value)
        .into_iter()
        .filter_map(|item| match item {
            Value::String(r) => load_referenced(reader, root, r),
            Value::Object(o) => Some(o.clone()),
            _ => None,
        })
        .collect()
}
