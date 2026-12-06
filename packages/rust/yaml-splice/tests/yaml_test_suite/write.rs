//! Writes the yaml-splice family's imported sections, `load_accept.json` and
//! `load_value.json` in `packages/conformance/yaml-splice/`, from the pinned
//! copy of the YAML test suite beside them.
//!
//! ```sh
//! cargo run -p yaml-splice --example conformance-write
//! ```
//!
//! The expected values are the test suite's, not this crate's: a case loads or
//! is an error as `error` in the upstream folder says, and its value is the
//! upstream `in.json`. Two tables here change that. [`DEPARTURES`] holds the
//! cases where the family's SPEC.md departs from the suite on purpose, and
//! [`SKIPS`] the cases this crate fails today, each with the reason, written as
//! the case's Rust `skip`. Running it twice writes the same bytes. It is an
//! example target (see Cargo.toml) kept under `tests/`, so it is not published
//! with the crate.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use serde_json::{Map, Value, json};

#[path = "common.rs"]
#[allow(dead_code, reason = "shared with the runner, which uses all of it")]
mod common;

/// Cases the family's SPEC.md decides differently from the suite, by case id:
/// the error kind the family expects where the suite accepts the document.
///
/// The suite tests syntax, and these documents are well-formed:
///
/// - **`duplicate_key`.** The spec (YAML 1.2.2, 3.2.1.1) requires the keys of
///   a mapping to be unique. `2JQS` has two empty keys.
/// - **`collection_key`.** Keys here are strings, so a sequence or a mapping
///   as a key is refused (SPEC.md, "Keys are strings"). `X38W` also repeats a
///   key, through an alias, but its first key is a sequence, which is found
///   first.
const DEPARTURES: &[(&str, &str)] = &[
    ("2JQS", common::DUPLICATE_KEY),
    ("4FJ6", common::COLLECTION_KEY),
    ("6BFJ", common::COLLECTION_KEY),
    ("6PBE", common::COLLECTION_KEY),
    ("9MMW", common::COLLECTION_KEY),
    ("KK5P", common::COLLECTION_KEY),
    ("LX3P", common::COLLECTION_KEY),
    ("M2N8/00", common::COLLECTION_KEY),
    ("M2N8/01", common::COLLECTION_KEY),
    ("M5DY", common::COLLECTION_KEY),
    ("Q9WF", common::COLLECTION_KEY),
    ("RZP5", common::COLLECTION_KEY),
    ("SBG9", common::COLLECTION_KEY),
    ("V9D5", common::COLLECTION_KEY),
    ("X38W", common::COLLECTION_KEY),
    ("XW4D", common::COLLECTION_KEY),
];

/// Cases this crate fails today: `(case id, section, reason)`. Each becomes
/// the case's Rust skip. The runner fails on a skipped case that passes, so an
/// entry is removed when the crate is fixed.
const SKIPS: &[(&str, &str, &str)] = &[];

fn main() -> ExitCode {
    match write() {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("conformance-write: {err}");
            ExitCode::FAILURE
        }
    }
}

/// One case folder of the upstream suite.
struct Upstream {
    /// The folder's id, `229Q` or `2G84/01`.
    id: String,
    title: String,
    yaml: String,
    /// The upstream `error` file is present.
    error: bool,
    /// Documents in the stream, counted from `test.event`.
    documents: usize,
    /// The one value of `in.json`, when it holds exactly one.
    value: Option<Value>,
}

fn write() -> Result<(), String> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let upstream = root.join(common::UPSTREAM_DIR);
    let mut cases = Vec::new();
    collect(&upstream, &upstream, &mut cases)?;
    cases.sort_by(|a, b| a.id.cmp(&b.id));
    let known: BTreeMap<&str, &str> = DEPARTURES.iter().copied().collect();
    for (id, _) in DEPARTURES {
        if !cases.iter().any(|c| c.id == *id) {
            return Err(format!(
                "DEPARTURES names {id}, which is not an upstream case"
            ));
        }
    }
    for (id, section, _) in SKIPS {
        if !common::SECTIONS.contains(section) {
            return Err(format!("SKIPS names an unknown section {section} for {id}"));
        }
    }

    let mut accept = Vec::new();
    let mut value = Vec::new();
    for c in &cases {
        if c.documents > 1 {
            continue;
        }
        let name = format!("{}: {}", c.id, c.title);
        let input = json!({ "yaml": c.yaml });
        let mut a = Map::new();
        a.insert("name".into(), Value::from(name.clone()));
        a.insert("input".into(), input.clone());
        if let Some(kind) = known.get(c.id.as_str()) {
            a.insert("error".into(), json!({ "kind": kind }));
        } else if c.error {
            a.insert("error".into(), json!({ "kind": common::INVALID_YAML }));
        } else {
            a.insert("expect".into(), json!({ "loads": true }));
        }
        add_skip(&mut a, &c.id, "load_accept");
        accept.push(Value::Object(a));

        // A value case: one valid document the suite gives a JSON value for.
        let loads = !c.error && c.documents == 1 && !known.contains_key(c.id.as_str());
        if let (true, Some(v)) = (loads, &c.value) {
            let mut m = Map::new();
            m.insert("name".into(), Value::from(name));
            m.insert("input".into(), input);
            m.insert("expect".into(), json!({ "value": v }));
            add_skip(&mut m, &c.id, "load_value");
            value.push(Value::Object(m));
        }
    }
    for (id, section, _) in SKIPS {
        let list = if *section == "load_accept" {
            &accept
        } else {
            &value
        };
        if !list.iter().any(|c| case_id(c) == Some(id)) {
            return Err(format!(
                "SKIPS names {id} in {section}, which has no such case"
            ));
        }
    }

    let out = root.join(common::SUITE_DIR);
    write_section(&out, "load_accept", common::ACCEPT_DESCRIPTION, accept)?;
    write_section(&out, "load_value", common::VALUE_DESCRIPTION, value)
}

/// The upstream id at the start of a case's name.
fn case_id(case: &Value) -> Option<&str> {
    case["name"].as_str()?.split(": ").next()
}

fn add_skip(case: &mut Map<String, Value>, id: &str, section: &str) {
    if let Some((_, _, reason)) = SKIPS.iter().find(|(i, s, _)| *i == id && *s == section) {
        case.insert("skip".into(), json!({ "rust": reason }));
    }
}

fn write_section(
    dir: &Path,
    section: &str,
    description: &str,
    cases: Vec<Value>,
) -> Result<(), String> {
    let mut sections = Map::new();
    sections.insert(
        section.into(),
        json!({ "description": description, "cases": cases }),
    );
    let suite = json!({
        "family": "yaml-splice",
        "reference": "rust",
        "referenceVersion": env!("CARGO_PKG_VERSION"),
        "sections": sections,
    });
    let path = dir.join(format!("{section}.json"));
    let text = serde_json::to_string_pretty(&suite).map_err(|e| e.to_string())?;
    std::fs::write(&path, format!("{text}\n")).map_err(|e| format!("{}: {e}", path.display()))
}

/// Every case folder under `dir`: one holding `in.yaml`, or a folder of
/// numbered sub-cases.
fn collect(base: &Path, dir: &Path, out: &mut Vec<Upstream>) -> Result<(), String> {
    let mut entries: Vec<PathBuf> = std::fs::read_dir(dir)
        .map_err(|e| format!("{}: {e}", dir.display()))?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.is_dir())
        .collect();
    entries.sort();
    for path in entries {
        if path.join("in.yaml").is_file() {
            out.push(read_case(base, &path)?);
        } else {
            collect(base, &path, out)?;
        }
    }
    Ok(())
}

fn read_case(base: &Path, dir: &Path) -> Result<Upstream, String> {
    let read = |name: &str| -> Result<Option<String>, String> {
        let path = dir.join(name);
        if !path.exists() {
            return Ok(None);
        }
        std::fs::read_to_string(&path)
            .map(Some)
            .map_err(|e| format!("{}: {e}", path.display()))
    };
    let id = dir
        .strip_prefix(base)
        .map_err(|e| e.to_string())?
        .to_string_lossy()
        .replace('\\', "/");
    // A sub-case's title is its parent's.
    let title = match read("===")? {
        Some(t) => t,
        None => std::fs::read_to_string(dir.parent().ok_or("no parent")?.join("==="))
            .map_err(|e| format!("{id}: no title: {e}"))?,
    };
    let yaml = read("in.yaml")?.ok_or_else(|| format!("{id}: no in.yaml"))?;
    let events = read("test.event")?.ok_or_else(|| format!("{id}: no test.event"))?;
    let documents = events.lines().filter(|l| l.starts_with("+DOC")).count();
    let value = match read("in.json")? {
        None => None,
        Some(text) => {
            let values: Vec<Value> = serde_json::Deserializer::from_str(&text)
                .into_iter::<Value>()
                .collect::<Result<_, _>>()
                .map_err(|e| format!("{id}: in.json: {e}"))?;
            (values.len() == 1)
                .then(|| values.into_iter().next())
                .flatten()
        }
    };
    Ok(Upstream {
        id,
        title: title.trim().to_owned(),
        yaml,
        error: dir.join("error").exists(),
        documents,
        value,
    })
}
