//! What the generator (`write.rs`) and the runner (`tests/family.rs`) share
//! for the yaml-splice family's sections. Both include it with `#[path]`, so
//! it is not a test of its own.

use serde_json::{Value as Json, json};
use yaml_splice::parse::{ParseError, parse};
use yaml_splice::{EditError, EditOptions, FieldEdit, PathSegment, Value, edit_yaml_with};

/// The pinned copy of the YAML test suite, from the crate's directory.
pub const UPSTREAM_DIR: &str = "../../conformance/yaml-splice/upstream/yaml-test-suite";

/// The family's suite directory, from the crate's directory.
pub const SUITE_DIR: &str = "../../conformance/yaml-splice";

/// The sections imported from the YAML test suite.
pub const IMPORTED: [&str; 2] = ["load_accept", "load_value"];

/// The sections whose inputs are written by hand in their files.
pub const WRITTEN: [&str; 2] = ["edit", "edit_path"];

/// Every section, one file each.
pub const SECTIONS: [&str; 4] = ["load_accept", "load_value", "edit", "edit_path"];

/// The keys a case may have.
pub const CASE_KEYS: [&str; 5] = ["name", "input", "expect", "error", "skip"];

/// `error.kind` for a document that is not YAML.
pub const INVALID_YAML: &str = "invalid_yaml";

/// `error.kind` for a mapping that repeats a key.
pub const DUPLICATE_KEY: &str = "duplicate_key";

/// `error.kind` for a mapping with a sequence or a mapping as a key.
pub const COLLECTION_KEY: &str = "collection_key";

/// `error.kind` for a mapping with two different keys of the same text.
pub const KEY_COLLISION: &str = "key_collision";

pub const ACCEPT_DESCRIPTION: &str = "Whether one YAML document loads. Imported from the YAML test suite (data-2022-01-17): every case whose stream holds at most one document. `input.yaml` is the document; `expect` is `{\"loads\": true}`, or `error.kind` is `invalid_yaml` (the suite marks it an error), or `duplicate_key`, `collection_key` or `key_collision` (departures the family's SPEC.md lists).";

pub const VALUE_DESCRIPTION: &str = "The value one YAML document loads to. Imported from the YAML test suite (data-2022-01-17): every valid case with exactly one document and an `in.json`. `expect.value` is that JSON. Numbers compare by value, because JSON does not say whether `1.0` was an integer or a float; mapping keys compare as strings, in any order.";

/// The `expect` this crate gives for `input` in `section`, or the error kind.
pub fn run(section: &str, input: &Json) -> Result<Json, String> {
    match section {
        "load_accept" | "load_value" => load(section, input),
        "edit" | "edit_path" => edit(input),
        other => Err(format!("unknown section {other}")),
    }
}

fn load(section: &str, input: &Json) -> Result<Json, String> {
    let yaml = input["yaml"].as_str().ok_or("input.yaml is not a string")?;
    let loaded = parse(yaml).map_err(|e| {
        match e {
            ParseError::DuplicateKey(_) => DUPLICATE_KEY,
            ParseError::CollectionKey(_) => COLLECTION_KEY,
            ParseError::KeyCollision(_) => KEY_COLLISION,
            _ => INVALID_YAML,
        }
        .to_owned()
    });
    if section == "load_accept" {
        loaded.map(|_| json!({ "loads": true }))
    } else {
        loaded.map(|v| json!({ "value": to_json(&v) }))
    }
}

/// An edit case: `input` is `{source, edits, caseSensitive?}`, where `source`
/// is a string or `{"hex": …}` for bytes that are not UTF-8.
fn edit(input: &Json) -> Result<Json, String> {
    let source = source_bytes(&input["source"]).map_err(|e| format!("input.source: {e}"))?;
    let edits = parse_edits(&input["edits"]).map_err(|e| format!("input.edits: {e}"))?;
    let opts =
        EditOptions::default().case_sensitive(input["caseSensitive"].as_bool() == Some(true));
    match edit_yaml_with(&source, &edits, &opts) {
        Ok(out) => {
            let bytes = String::from_utf8(out.bytes).map_err(|_| "the output is not UTF-8")?;
            Ok(json!({ "changed": out.changed, "bytes": bytes }))
        }
        Err(e) => Err(error_kind(&e).to_owned()),
    }
}

/// The source bytes of an edit case.
pub fn source_bytes(source: &Json) -> Result<Vec<u8>, String> {
    if let Some(text) = source.as_str() {
        return Ok(text.as_bytes().to_vec());
    }
    let hex = source["hex"]
        .as_str()
        .ok_or("neither a string nor {\"hex\": …}")?;
    if hex.len() % 2 != 0 {
        return Err("hex has an odd length".into());
    }
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).map_err(|e| e.to_string()))
        .collect()
}

/// `EditError`'s variant in snake_case, as a case's `error.kind`.
pub fn error_kind(e: &EditError) -> &'static str {
    match e {
        EditError::InvalidUtf8 { .. } => "invalid_utf8",
        EditError::MalformedYaml { .. } => "malformed_yaml",
        EditError::UnsupportedDocument { .. } => "unsupported_document",
        EditError::RootNotMapping { .. } => "root_not_mapping",
        EditError::AmbiguousKey { .. } => "ambiguous_key",
        EditError::MissingKey { .. } => "missing_key",
        EditError::KeyConflict { .. } => "key_conflict",
        EditError::UnrenderableValue { .. } => "unrenderable_value",
        EditError::PathNotFound { .. } => "path_not_found",
        EditError::PathTypeMismatch { .. } => "path_type_mismatch",
        EditError::UnsupportedPath { .. } => "unsupported_path",
        EditError::InvalidResult { .. } => "invalid_result",
        _ => "unknown",
    }
}

/// The externally tagged edit JSON as `FieldEdit`s, each value through the
/// crate's own `From<&serde_json::Value>` bridge.
pub fn parse_edits(edits: &Json) -> Result<Vec<FieldEdit>, String> {
    let arr = edits.as_array().ok_or("not an array")?;
    let mut out = Vec::with_capacity(arr.len());
    for (i, item) in arr.iter().enumerate() {
        let (tag, body) = item
            .as_object()
            .filter(|o| o.len() == 1)
            .and_then(|o| o.iter().next())
            .ok_or_else(|| format!("edits[{i}] is not an object with one tag"))?;
        let text = |field: &str| -> Result<String, String> {
            body[field]
                .as_str()
                .map(str::to_string)
                .ok_or_else(|| format!("edits[{i}].{tag}.{field} must be a string"))
        };
        let value = || -> Result<Value, String> {
            body.get("value")
                .map(Value::from)
                .ok_or_else(|| format!("edits[{i}].{tag}.value is required"))
        };
        let path = || -> Result<Vec<PathSegment>, String> {
            body["path"]
                .as_array()
                .ok_or_else(|| format!("edits[{i}].{tag}.path must be an array"))?
                .iter()
                .map(|s| match s {
                    Json::String(k) => Ok(PathSegment::Key(k.clone())),
                    Json::Number(n) => n
                        .as_u64()
                        .and_then(|n| usize::try_from(n).ok())
                        .map(PathSegment::Index)
                        .ok_or_else(|| format!("edits[{i}].{tag}.path has index {n}")),
                    other => Err(format!("edits[{i}].{tag}.path has segment {other}")),
                })
                .collect()
        };
        out.push(match tag.as_str() {
            "Set" => FieldEdit::Set {
                key: text("key")?,
                value: value()?,
            },
            "Remove" => FieldEdit::Remove { key: text("key")? },
            "Rename" => FieldEdit::Rename {
                from: text("from")?,
                to: text("to")?,
            },
            "SetPath" => FieldEdit::SetPath {
                path: path()?,
                value: value()?,
            },
            "RemovePath" => FieldEdit::RemovePath { path: path()? },
            "RenamePath" => FieldEdit::RenamePath {
                path: path()?,
                to: text("to")?,
            },
            other => return Err(format!("edits[{i}] has unknown tag {other:?}")),
        });
    }
    Ok(out)
}

/// `v` as JSON, for comparing with `in.json` and for printing a mismatch.
pub fn to_json(v: &Value) -> Json {
    match v {
        Value::Null => Json::Null,
        Value::Bool(b) => Json::Bool(*b),
        Value::Int(i) => Json::from(*i),
        // JSON numbers compare by value here, so the nearest float will do.
        Value::BigInt(n) => {
            serde_json::Number::from_f64(n.to_f64()).map_or(Json::Null, Json::Number)
        }
        Value::Float(f) => {
            serde_json::Number::from_f64(*f).map_or_else(|| Json::from(f.to_string()), Json::Number)
        }
        Value::Str(s) => Json::from(s.as_str()),
        Value::Seq(items) => Json::Array(items.iter().map(to_json).collect()),
        Value::Map(m) => Json::Object(m.iter().map(|(k, v)| (k.to_owned(), to_json(v))).collect()),
    }
}

/// Whether two JSON values are equal, numbers by value and objects in any
/// order.
pub fn same(a: &Json, b: &Json) -> bool {
    match (a, b) {
        (Json::Number(x), Json::Number(y)) => match (x.as_i64(), y.as_i64()) {
            (Some(i), Some(j)) => i == j,
            _ => x.as_f64() == y.as_f64(),
        },
        (Json::Array(x), Json::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(p, q)| same(p, q))
        }
        (Json::Object(x), Json::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w)))
        }
        _ => a == b,
    }
}
