//! What the generator (`write.rs`) and the runner (`tests/yaml_test_suite.rs`)
//! share for the family's imported sections. Both include it with `#[path]`,
//! so it is not a test of its own.

use serde_json::{Value as Json, json};
use yaml_splice::Value;
use yaml_splice::parse::{ParseError, parse};

/// The pinned copy of the YAML test suite, from the crate's directory.
pub const UPSTREAM_DIR: &str = "../../conformance/yaml-splice/upstream/yaml-test-suite";

/// The family's suite directory, from the crate's directory.
pub const SUITE_DIR: &str = "../../conformance/yaml-splice";

/// The imported sections, one file each.
pub const SECTIONS: [&str; 2] = ["load_accept", "load_value"];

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
    match section {
        "load_accept" => loaded.map(|_| json!({ "loads": true })),
        "load_value" => loaded.map(|v| json!({ "value": to_json(&v) })),
        other => Err(format!("unknown section {other}")),
    }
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
