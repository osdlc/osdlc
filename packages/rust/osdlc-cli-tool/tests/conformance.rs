//! Runs the cli-tool conformance suite, `packages/conformance/cli-tool/suite.json`.
//!
//! The suite holds the cases this crate and the TypeScript `@osdlc/cli-tool`
//! package must agree on: same input, same result. The TypeScript package is
//! the family's reference: its generator writes every `expect`. A case added
//! on either side goes in the suite, never in one package's own tests. The
//! suite's sections must be exactly the ones run here, and a case key or input
//! key this test does not know fails it. A case that skips `rust` must fail
//! here, so the skip goes with the fix.
//!
//! An integration test, not a unit test, so it uses only the public API.

use std::collections::BTreeMap;

use cli_tool::{
    ErrorDocument, Failure, FailureClass, render_error, reveal, reveal_line, safe, safe_line,
};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

/// Compiled in rather than read at runtime: a moved or deleted suite is a
/// build error, not a late panic.
const SUITE_JSON: &str = include_str!("../../../conformance/cli-tool/suite.json");

const SECTIONS: [&str; 8] = [
    "error_document",
    "failure_table",
    "render_error",
    "render_failure",
    "reveal",
    "reveal_line",
    "safe",
    "safe_line",
];

/// Each class with the name the suite gives it: a key of the TypeScript
/// `EXIT_FAILURE`. Any other class is `null`.
const CLASSES: [(FailureClass, &str); 4] = [
    (FailureClass::MissingTool, "missingTool"),
    (FailureClass::Service, "service"),
    (FailureClass::Repository, "repository"),
    (FailureClass::Unreachable, "unreachable"),
];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Suite {
    family: String,
    reference: String,
    #[serde(rename = "referenceVersion")]
    #[allow(
        dead_code,
        reason = "the suite format carries it; this test reads none"
    )]
    reference_version: String,
    sections: BTreeMap<String, Section>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Section {
    #[allow(dead_code, reason = "prose for the reader")]
    description: String,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Case {
    name: String,
    input: Value,
    expect: Value,
    #[serde(default)]
    skip: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct KindInput {
    kind: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TextInput {
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ErrorInput {
    message: String,
    name: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FailureInput {
    kind: String,
    message: String,
    hint: Option<String>,
    name: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DocumentInput {
    code: String,
    message: String,
    exit: i32,
    hint: Option<String>,
}

fn input<T: DeserializeOwned>(case: &Case) -> T {
    serde_json::from_value(case.input.clone())
        .unwrap_or_else(|err| panic!("{}: input: {err}", case.name))
}

fn run(section: &str, case: &Case) -> Value {
    match section {
        "failure_table" => {
            let i: KindInput = input(case);
            let class = FailureClass::of_kind(&i.kind);
            let name = CLASSES.iter().find(|(c, _)| *c == class).map(|(_, n)| *n);
            json!({ "class": name, "exit": class.exit_code() })
        }
        "safe" => {
            let i: TextInput = input(case);
            json!({ "text": safe(&i.text) })
        }
        "safe_line" => {
            let i: TextInput = input(case);
            json!({ "text": safe_line(&i.text) })
        }
        "reveal" => {
            let i: TextInput = input(case);
            json!({ "text": reveal(&i.text) })
        }
        "reveal_line" => {
            let i: TextInput = input(case);
            json!({ "text": reveal_line(&i.text) })
        }
        "render_error" => {
            let i: ErrorInput = input(case);
            json!({ "line": render_error(&i.message, i.name.as_deref()) })
        }
        "render_failure" => {
            let i: FailureInput = input(case);
            let mut failure = Failure::new(i.kind, i.message);
            if let Some(hint) = i.hint {
                failure = failure.with_hint(hint);
            }
            json!({ "line": failure.render(i.name.as_deref()) })
        }
        "error_document" => {
            let i: DocumentInput = input(case);
            let doc = ErrorDocument::new(&i.code, &i.message, i.exit, i.hint.as_deref());
            json!({ "json": doc.to_json() })
        }
        other => panic!("unknown section {other}"),
    }
}

fn suite() -> Suite {
    serde_json::from_str(SUITE_JSON).expect("the suite parses")
}

#[test]
fn the_suite_is_the_cli_tool_suite_with_the_ts_package_as_reference() {
    let suite = suite();
    assert_eq!(
        (suite.family.as_str(), suite.reference.as_str()),
        ("cli-tool", "ts")
    );
}

#[test]
fn the_suite_has_exactly_the_sections_this_crate_runs() {
    let suite = suite();
    let names: Vec<&str> = suite.sections.keys().map(String::as_str).collect();
    assert_eq!(names, SECTIONS);
}

#[test]
fn every_case_gives_what_the_reference_wrote() {
    let suite = suite();
    let mut failures = Vec::new();
    let mut ran = 0;
    for (name, section) in &suite.sections {
        assert!(!section.cases.is_empty(), "{name}: no cases");
        for case in &section.cases {
            for (language, reason) in &case.skip {
                assert!(
                    !reason.is_empty(),
                    "{name}: {}: a skip has no reason",
                    case.name
                );
                assert_ne!(
                    language, "ts",
                    "{name}: {}: the reference skips nothing",
                    case.name
                );
            }
            let got = run(name, case);
            ran += 1;
            match (case.skip.get("rust"), got == case.expect) {
                (None, true) => {}
                (None, false) => failures.push(format!(
                    "{name}: {}: got {got}, want {}",
                    case.name, case.expect
                )),
                (Some(_), true) => failures.push(format!(
                    "{name}: {}: passes, so its rust skip goes",
                    case.name
                )),
                (Some(_), false) => {}
            }
        }
    }
    assert!(ran > 0, "no case ran");
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
