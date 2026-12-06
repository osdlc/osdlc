//! Runs every section of the yaml-splice conformance family, in
//! `packages/conformance/yaml-splice/`:
//!
//! - `packages/conformance/yaml-splice/load_accept.json` and
//!   `packages/conformance/yaml-splice/load_value.json`, imported from the
//!   YAML test suite;
//! - `packages/conformance/yaml-splice/edit.json`, top-level edits, and
//!   `packages/conformance/yaml-splice/edit_path.json`, edits by path.
//!
//! `tests/conformance_suite/write.rs` writes their expected values. A case
//! with a Rust `skip` is one this crate fails today: it still runs, and the
//! test fails if it passes, so the skip is removed with the fix. Every other
//! case must pass. An unknown section or case key fails the test.
//!
//! [`rust_only_checks`] adds what the family's JSON cannot say: that an edit
//! changed the source within one line, and the offset or span an error
//! carries. [`no_panic_on_hostile_input`] feeds the edit functions documents
//! they must refuse or read without a panic.

use serde_json::Value;
use yaml_splice::{
    EditError, EditOptions, FieldEdit, Value as YamlValue, edit_yaml, edit_yaml_with,
};

#[path = "conformance_suite/common.rs"]
#[allow(dead_code, reason = "shared with the generator, which uses all of it")]
mod common;

/// Compiled in, so a moved or deleted suite is a build error.
const FILES: [(&str, &str); 4] = [
    (
        "load_accept",
        include_str!("../../../conformance/yaml-splice/load_accept.json"),
    ),
    (
        "load_value",
        include_str!("../../../conformance/yaml-splice/load_value.json"),
    ),
    (
        "edit",
        include_str!("../../../conformance/yaml-splice/edit.json"),
    ),
    (
        "edit_path",
        include_str!("../../../conformance/yaml-splice/edit_path.json"),
    ),
];

/// The suite directory holds exactly the sections [`FILES`] runs, so a new
/// section file fails here until this runner knows it.
#[test]
fn every_section_file_is_run() {
    let dir =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../conformance/yaml-splice");
    let mut on_disk: Vec<String> = std::fs::read_dir(&dir)
        .expect("the suite directory")
        .map(|e| {
            e.expect("a directory entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .filter_map(|name| name.strip_suffix(".json").map(str::to_owned))
        .collect();
    on_disk.sort();
    let mut known: Vec<String> = FILES.iter().map(|(s, _)| (*s).to_owned()).collect();
    known.sort();
    assert_eq!(on_disk, known, "the section files in {}", dir.display());
    let mut sections: Vec<&str> = common::SECTIONS.to_vec();
    sections.sort_unstable();
    assert_eq!(known, sections, "FILES and common::SECTIONS");
}

#[test]
fn every_section_of_the_family() {
    let mut failures = Vec::new();
    let mut stale = Vec::new();
    let mut total = 0;
    for (section, text) in FILES {
        let suite: Value = serde_json::from_str(text).expect("the section file is JSON");
        assert_eq!(suite["family"], "yaml-splice");
        let sections = suite["sections"]
            .as_object()
            .expect("sections is an object");
        assert_eq!(
            sections.keys().collect::<Vec<_>>(),
            [section],
            "{section}.json holds only its own section"
        );
        for case in sections[section]["cases"]
            .as_array()
            .expect("cases is a list")
        {
            total += 1;
            let map = case.as_object().expect("a case is an object");
            if let Some(k) = map
                .keys()
                .find(|k| !common::CASE_KEYS.contains(&k.as_str()))
            {
                failures.push(format!("  {section}: unknown case key {k}"));
                continue;
            }
            let name = case["name"].as_str().expect("a case has a name");
            let outcome = check(section, case);
            match (outcome, case["skip"]["rust"].as_str()) {
                (Ok(()), Some(reason)) => {
                    stale.push(format!("  {section} [{name}] skipped as \"{reason}\""))
                }
                (Ok(()), None) | (Err(_), Some(_)) => {}
                (Err(msg), None) => failures.push(format!("  {section} [{name}] {msg}")),
            }
        }
    }
    assert!(total > 0, "no cases ran");
    assert!(
        stale.is_empty(),
        "these cases pass now; remove their Rust skips (SKIPS in tests/conformance_suite/write.rs for an imported section) and run the generator:\n{}",
        stale.join("\n")
    );
    assert!(
        failures.is_empty(),
        "{} of {total} cases fail:\n{}",
        failures.len(),
        failures.join("\n")
    );
}

/// Whether this crate gives the case's `expect` or `error`.
fn check(section: &str, case: &Value) -> Result<(), String> {
    let got = common::run(section, &case["input"]);
    match (&case["error"]["kind"], got) {
        (Value::String(want), Err(kind)) if *want == kind => Ok(()),
        (Value::String(want), Err(kind)) => Err(format!("error {kind}, want {want}")),
        (Value::String(want), Ok(v)) => Err(format!("gave {v}, want error {want}")),
        (_, Err(kind)) => Err(format!("error {kind}")),
        (_, Ok(v)) if common::same(&v, &case["expect"]) => Ok(()),
        (_, Ok(v)) => Err(format!("gave {v}, want {}", case["expect"])),
    }
}

/// The `edit` cases whose output differs from the source within one line of
/// the source.
const SINGLE_SPAN: [&str; 5] = [
    "a_changed_value_keeps_comments_key_order_and_quoting",
    "a_bom_is_preserved_and_outside_every_span",
    "a_block_scalar_neighbour_is_left_byte_for_byte",
    "an_anchor_alias_neighbour_is_preserved",
    "unicode_keys_and_values_are_edited_without_disturbing_neighbours",
];

/// Checks on `edit` cases that the family's JSON does not hold: the output
/// changes the source within one line, `InvalidUtf8` carries the offset of the first bad byte,
/// and `AmbiguousKey` carries a span inside the source.
#[test]
fn rust_only_checks() {
    let suite: Value = serde_json::from_str(FILES[2].1).expect("edit.json is JSON");
    let cases = suite["sections"]["edit"]["cases"]
        .as_array()
        .expect("cases is a list");
    let run = |name: &str| {
        let case = cases
            .iter()
            .find(|c| c["name"] == name)
            .unwrap_or_else(|| panic!("edit.json has no case {name}"));
        let source = common::source_bytes(&case["input"]["source"]).expect("a source");
        let edits = common::parse_edits(&case["input"]["edits"]).expect("edits");
        let opts = EditOptions::default()
            .case_sensitive(case["input"]["caseSensitive"].as_bool() == Some(true));
        (source.clone(), edit_yaml_with(&source, &edits, &opts))
    };
    for name in SINGLE_SPAN {
        let (source, got) = run(name);
        let out = got.unwrap_or_else(|e| panic!("{name}: {e}"));
        let prefix = source
            .iter()
            .zip(&out.bytes)
            .take_while(|(a, b)| a == b)
            .count();
        let suffix = source[prefix..]
            .iter()
            .rev()
            .zip(out.bytes[prefix..].iter().rev())
            .take_while(|(a, b)| a == b)
            .count();
        // Bytes outside the common prefix and suffix are the one changed
        // span. Inside one line, it is the value and nothing around it.
        let changed = &source[prefix..source.len() - suffix];
        assert!(
            !changed.contains(&b'\n'),
            "{name}: the change runs across lines: {:?}",
            String::from_utf8_lossy(changed)
        );
    }
    let (_, got) = run("invalid_utf8_is_a_structured_refusal_with_the_offset");
    assert!(matches!(
        got,
        Err(EditError::InvalidUtf8 { valid_up_to: 3 })
    ));
    let (source, got) = run("two_keys_that_fold_to_one_identity_are_an_ambiguous_key_refusal");
    match got {
        Err(EditError::AmbiguousKey { at, .. }) => {
            assert!(at.start < at.end && at.end <= source.len(), "{at:?}");
        }
        other => panic!("want AmbiguousKey, got {other:?}"),
    }
}

#[test]
fn no_panic_on_hostile_input() {
    let set = FieldEdit::Set {
        key: "k".to_string(),
        value: YamlValue::Str("v".to_string()),
    };
    let remove = FieldEdit::Remove {
        key: "k".to_string(),
    };
    let rename = FieldEdit::Rename {
        from: "a".to_string(),
        to: "b".to_string(),
    };
    // None of these may panic; each is Ok or a typed Err.
    for src in [
        "",
        "\u{feff}",
        "\n\n\n",
        "# only a comment\n",
        "a:\n",
        "?: complex\n",
        "a: &x [*x]\n", // recursive alias
        ": : :\n",
        "\t\t\t",
        "a: 1\r\n\r\nb: 2",
        "{}",
        "[]",
    ] {
        let _ = edit_yaml(src.as_bytes(), std::slice::from_ref(&set));
        let _ = edit_yaml(src.as_bytes(), std::slice::from_ref(&remove));
        let _ = edit_yaml(src.as_bytes(), std::slice::from_ref(&rename));
    }
}
