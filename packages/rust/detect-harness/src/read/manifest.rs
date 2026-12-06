//! Resolve the `hooks` and `mcpServers` fields of a Claude Code `plugin.json`.
//! Each may be an inline object, a path to a JSON file inside the plugin, or a
//! list of those. Both [`crate::detect`] and the [`crate::model`] plugin
//! reader use this, each with its own [`ManifestReader`].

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

/// The JSON object a `plugin.json` field points at: a path relative to the
/// plugin root. A path that does not resolve inside the root, by `..` or
/// through a symbolic link, is ignored. Both sides go through `realpath`
/// before the comparison, and the file is read from its real path. A name
/// that merely starts with two dots (`..x.json`) is inside the root.
pub fn load_referenced(reader: &dyn ManifestReader, root: &str, reference: &str) -> Option<Json> {
    let real_root = reader.realpath(root)?;
    let target = reader.realpath(&path::resolve_from(root, reference))?;
    if target == real_root || !contains(&real_root, &target) {
        return None;
    }
    match reader.read_json(&target) {
        JsonRead::Parsed(v) => Some(v),
        _ => None,
    }
}

/// The objects a `plugin.json` field stands for: inline objects and the files it names.
pub fn manifest_objects(
    reader: &dyn ManifestReader,
    root: &str,
    value: Option<&Value>,
) -> Vec<Json> {
    let items: Vec<&Value> = match value {
        None => Vec::new(),
        Some(Value::Array(items)) => items.iter().collect(),
        Some(v) => vec![v],
    };
    items
        .into_iter()
        .filter_map(|item| match item {
            Value::String(r) => load_referenced(reader, root, r),
            Value::Object(o) => Some(o.clone()),
            _ => None,
        })
        .collect()
}
