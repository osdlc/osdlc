//! Checks the family's edit cases against a model of what an edit means, and
//! the top-level edits against their one-segment paths.
//!
//! The cases are the yaml-splice conformance family's `edit_path` section,
//! `packages/conformance/yaml-splice/edit_path.json` (edits by path), and its
//! `edit` section, `packages/conformance/yaml-splice/edit.json` (top-level
//! edits). `tests/family.rs` runs them; this file checks them:
//!
//! - [`the_corpus_is_consistent`] checks the expectations themselves: each
//!   expected output of `edit_path` must parse to the source with the edit
//!   applied in memory. It does not call the edit functions.
//! - [`one_segment_paths_match_the_conformance_corpus`] runs every `edit`
//!   case with each top-level edit re-stated as a one-segment path, which
//!   must give the same result.

mod model;

use model::{PathEdit, Seg, apply, read, to_field_edit};

use serde_json::Value as Json;
use yaml_splice::{EditError, EditOptions, FieldEdit, Value, edit_yaml_with};

const CORPUS: &str = include_str!("../../../conformance/yaml-splice/edit_path.json");
const CONFORMANCE: &str = include_str!("../../../conformance/yaml-splice/edit.json");

struct Case {
    name: String,
    source: String,
    edits: Vec<PathEdit>,
    case_sensitive: bool,
    expect: Expect,
}

enum Expect {
    Bytes { changed: bool, bytes: String },
    Error(String),
}

/// The cases of one section file.
fn cases(text: &str, section: &str) -> Vec<Json> {
    let root: Json = serde_json::from_str(text).expect("a section file is valid JSON");
    root["sections"][section]["cases"]
        .as_array()
        .expect("cases is a list")
        .clone()
}

fn corpus() -> Vec<Case> {
    cases(CORPUS, "edit_path")
        .iter()
        .map(|fx| decode_case(fx).unwrap_or_else(|e| panic!("{e}: {fx}")))
        .collect()
}

/// Every expected output parses to the source with the edits applied in
/// memory, and every refusal case's source parses. This checks the corpus,
/// not the crate.
///
/// A mapping value in a case lists its keys in sorted order, so an
/// implementation that sorts an object's keys and one that keeps their order
/// write the same bytes.
#[test]
fn the_corpus_is_consistent() {
    let mut failures = Vec::new();
    for c in corpus() {
        if let Err(msg) = check_expectation(&c) {
            failures.push(format!("  [{}] {msg}", c.name));
        }
    }
    assert!(
        failures.is_empty(),
        "inconsistent corpus cases:\n{}",
        failures.join("\n")
    );
}

fn check_expectation(c: &Case) -> Result<(), String> {
    let before = read(&c.source).map_err(|e| format!("source does not parse: {e}"))?;
    let Expect::Bytes { changed, bytes } = &c.expect else {
        return Ok(());
    };
    if *changed == (bytes == &c.source) {
        return Err(format!("`changed: {changed}` disagrees with the bytes"));
    }
    let mut want = before;
    for edit in &c.edits {
        apply(&mut want, edit, c.case_sensitive)?;
    }
    let got = read(bytes).map_err(|e| format!("expected bytes do not parse: {e}"))?;
    if got != want {
        return Err(format!(
            "expected bytes read as {got:?}, the edit asks for {want:?}"
        ));
    }
    Ok(())
}

/// Every case of `edit`, with each top-level edit re-stated as a one-segment
/// path, gives the same result.
#[test]
fn one_segment_paths_match_the_conformance_corpus() {
    let mut failures = Vec::new();
    for fx in cases(CONFORMANCE, "edit") {
        let name = fx["name"].as_str().unwrap_or("<unnamed>");
        let input = &fx["input"];
        let Some(source) = input["source"].as_str() else {
            continue;
        };
        let as_path = |item: &Json| -> Json {
            let (tag, body) = item.as_object().unwrap().iter().next().unwrap();
            let key = |f: &str| Json::Array(vec![body[f].clone()]);
            match tag.as_str() {
                "Set" => {
                    serde_json::json!({"SetPath": {"path": key("key"), "value": body["value"]}})
                }
                "Remove" => serde_json::json!({"RemovePath": {"path": key("key")}}),
                "Rename" => {
                    serde_json::json!({"RenamePath": {"path": key("from"), "to": body["to"]}})
                }
                _ => item.clone(),
            }
        };
        let edits: Vec<Json> = input["edits"]
            .as_array()
            .unwrap()
            .iter()
            .map(as_path)
            .collect();
        let case = Case {
            name: name.to_string(),
            source: source.to_string(),
            edits: decode_edits(&Json::Array(edits)).unwrap(),
            case_sensitive: input["caseSensitive"].as_bool() == Some(true),
            expect: decode_expect(&fx).unwrap(),
        };
        if let Err(msg) = run_case(&case) {
            failures.push(format!("  [{name}] {msg}"));
        }
    }
    assert!(
        failures.is_empty(),
        "one-segment path failures:\n{}",
        failures.join("\n")
    );
}

/// Runs one case through the edit functions.
fn run_case(c: &Case) -> Result<(), String> {
    let edits: Vec<FieldEdit> = c.edits.iter().map(to_field_edit).collect();
    let opts = EditOptions::default().case_sensitive(c.case_sensitive);
    let got = edit_yaml_with(c.source.as_bytes(), &edits, &opts);
    match (&c.expect, got) {
        (Expect::Bytes { changed, bytes }, Ok(out)) => {
            if out.changed != *changed {
                return Err(format!("changed: got {}, want {changed}", out.changed));
            }
            let got = String::from_utf8(out.bytes).map_err(|e| e.to_string())?;
            if got != *bytes {
                return Err(format!("bytes:\n  got  {got:?}\n  want {bytes:?}"));
            }
            Ok(())
        }
        (Expect::Error(code), Err(e)) => {
            let name = error_name(&e);
            if name == code {
                Ok(())
            } else {
                Err(format!("error: got {name} ({e}), want {code}"))
            }
        }
        (Expect::Bytes { .. }, Err(e)) => Err(format!("unexpected error: {e}")),
        (Expect::Error(code), Ok(out)) => Err(format!(
            "want error {code}, got {:?}",
            String::from_utf8_lossy(&out.bytes)
        )),
    }
}

/// The variant in snake_case, as a case's `error.kind` spells a refusal.
fn error_name(e: &EditError) -> &'static str {
    match e {
        EditError::InvalidUtf8 { .. } => "invalid_utf8",
        EditError::MalformedYaml { .. } => "malformed_yaml",
        EditError::UnsupportedDocument { .. } => "unsupported_document",
        EditError::RootNotMapping { .. } => "root_not_mapping",
        EditError::AmbiguousKey { .. } => "ambiguous_key",
        EditError::MissingKey { .. } => "missing_key",
        EditError::KeyConflict { .. } => "key_conflict",
        EditError::UnrenderableValue { .. } => "unrenderable_value",
        EditError::InvalidResult { .. } => "invalid_result",
        EditError::PathNotFound { .. } => "path_not_found",
        EditError::PathTypeMismatch { .. } => "path_type_mismatch",
        EditError::UnsupportedPath { .. } => "unsupported_path",
        _ => "other",
    }
}

// --- fixture decoding ------------------------------------------------------

fn decode_case(fx: &Json) -> Result<Case, String> {
    let input = &fx["input"];
    Ok(Case {
        name: fx["name"]
            .as_str()
            .ok_or("`name` is not a string")?
            .to_string(),
        source: input["source"]
            .as_str()
            .ok_or("`input.source` is not a string")?
            .to_string(),
        edits: decode_edits(&input["edits"])?,
        case_sensitive: input["caseSensitive"].as_bool() == Some(true),
        expect: decode_expect(fx)?,
    })
}

/// A case's `expect` (`changed`, `bytes`) or `error.kind`.
fn decode_expect(case: &Json) -> Result<Expect, String> {
    if let Some(kind) = case["error"]["kind"].as_str() {
        return Ok(Expect::Error(kind.to_string()));
    }
    let expect = &case["expect"];
    Ok(Expect::Bytes {
        changed: expect["changed"]
            .as_bool()
            .ok_or("`expect` needs `changed`")?,
        bytes: expect["bytes"]
            .as_str()
            .ok_or("`expect` needs `bytes`")?
            .to_string(),
    })
}

fn decode_edits(edits: &Json) -> Result<Vec<PathEdit>, String> {
    let arr = edits.as_array().ok_or("`edits` is not an array")?;
    arr.iter()
        .enumerate()
        .map(|(i, item)| {
            let (tag, body) = item
                .as_object()
                .and_then(|o| o.iter().next())
                .ok_or_else(|| format!("edits[{i}] is not a tagged object"))?;
            let text = |f: &str| {
                body.get(f)
                    .and_then(Json::as_str)
                    .map(str::to_string)
                    .ok_or_else(|| format!("edits[{i}].{tag}.{f} must be a string"))
            };
            let path = || decode_path(body.get("path"), i);
            let value = || {
                body.get("value")
                    .map(Value::from)
                    .ok_or_else(|| format!("edits[{i}].{tag}.value is required"))
            };
            Ok(match tag.as_str() {
                "SetPath" => PathEdit::Set(path()?, value()?),
                "RemovePath" => PathEdit::Remove(path()?),
                "RenamePath" => PathEdit::Rename(path()?, text("to")?),
                "Set" => PathEdit::Set(vec![Seg::Key(text("key")?)], value()?),
                "Remove" => PathEdit::Remove(vec![Seg::Key(text("key")?)]),
                "Rename" => PathEdit::Rename(vec![Seg::Key(text("from")?)], text("to")?),
                other => return Err(format!("edits[{i}] has unknown tag {other:?}")),
            })
        })
        .collect()
}

fn decode_path(path: Option<&Json>, i: usize) -> Result<Vec<Seg>, String> {
    path.and_then(Json::as_array)
        .ok_or_else(|| format!("edits[{i}].path must be an array"))?
        .iter()
        .map(|s| match s {
            Json::String(k) => Ok(Seg::Key(k.clone())),
            Json::Number(n) => n
                .as_u64()
                .map(|n| Seg::Index(n as usize))
                .ok_or_else(|| format!("edits[{i}].path has a bad index {n}")),
            other => Err(format!("edits[{i}].path has a bad segment {other}")),
        })
        .collect()
}

#[test]
fn a_set_creates_a_sequence_partway_down_the_path() {
    use yaml_splice::PathSegment::{Index, Key};
    let path = vec![Key("a".into()), Key("c".into()), Index(0), Key("d".into())];
    let edit = FieldEdit::SetPath {
        path,
        value: Value::Int(1),
    };
    let out = edit_yaml_with(b"a:\n  b: 1\n", &[edit], &EditOptions::default());
    let out = out.expect("the sequence is created");
    assert_eq!(
        String::from_utf8(out.bytes).unwrap(),
        "a:\n  b: 1\n  c:\n    - d: 1\n"
    );
}

fn set_path(
    src: &str,
    path: Vec<yaml_splice::PathSegment>,
    value: Value,
) -> Result<String, EditError> {
    let edit = FieldEdit::SetPath { path, value };
    edit_yaml_with(src.as_bytes(), &[edit], &EditOptions::default())
        .map(|out| String::from_utf8(out.bytes).unwrap())
}

fn mapping_xy() -> Value {
    let mut m = yaml_splice::Mapping::new();
    m.insert("x", Value::Int(1));
    m.insert("y", Value::Int(2));
    Value::Map(m)
}

#[test]
fn an_item_set_to_a_collection_follows_the_values_own_column() {
    use yaml_splice::PathSegment::{Index, Key};
    let got = set_path(
        "s:\n  -   a\n",
        vec![Key("s".into()), Index(0)],
        mapping_xy(),
    );
    assert_eq!(got.unwrap(), "s:\n  -   x: 1\n      y: 2\n");
}

#[test]
fn an_item_whose_value_is_on_the_next_line_is_edited() {
    use yaml_splice::PathSegment::{Index, Key};
    let path = vec![Key("s".into()), Index(0), Index(0)];
    let got = set_path("s:\n  -\n    - a\n", path, Value::Int(1));
    assert_eq!(got.unwrap(), "s:\n  -\n    - 1\n");
}

#[test]
fn an_item_sharing_its_line_with_another_dash_is_refused() {
    use yaml_splice::PathSegment::{Index, Key};
    let path = vec![Key("s".into()), Index(0), Index(0)];
    let got = edit_yaml_with(
        b"s:\n  - - a\n",
        &[FieldEdit::RemovePath { path }],
        &EditOptions::default(),
    );
    assert!(
        matches!(got, Err(EditError::UnsupportedPath { .. })),
        "{got:?}"
    );
}
