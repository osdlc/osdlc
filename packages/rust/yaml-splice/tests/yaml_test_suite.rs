//! Runs the yaml-splice family's imported sections,
//! `packages/conformance/yaml-splice/load_accept.json` and
//! `packages/conformance/yaml-splice/load_value.json`.
//!
//! Their cases come from the YAML test suite, written by
//! `tests/yaml_test_suite/write.rs`. A case with a Rust `skip` is one this
//! crate fails today: it still runs, and the test fails if it passes, so the
//! skip is removed with the fix. Every other case must pass. An unknown
//! section or case key fails the test.

use serde_json::Value;

#[path = "yaml_test_suite/common.rs"]
#[allow(dead_code, reason = "shared with the generator, which uses all of it")]
mod common;

/// Compiled in, so a moved or deleted suite is a build error.
const FILES: [(&str, &str); 2] = [
    (
        "load_accept",
        include_str!("../../../conformance/yaml-splice/load_accept.json"),
    ),
    (
        "load_value",
        include_str!("../../../conformance/yaml-splice/load_value.json"),
    ),
];

#[test]
fn yaml_test_suite() {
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
        "these cases pass now; remove their entries from SKIPS in tests/yaml_test_suite/write.rs and run the generator:\n{}",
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
