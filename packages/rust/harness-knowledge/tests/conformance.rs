//! Runs the harness-knowledge conformance suite,
//! `packages/conformance/harness-knowledge/suite.json`.
//!
//! The suite holds the cases this crate and the TypeScript
//! `@osdlc/harness-knowledge` package must agree on: same input, same result.
//! The TypeScript package is the family's reference: its generator writes every
//! `expect` and `error`. The suite's sections must be exactly the ones run
//! here, and a case key or input key this test does not know fails it.
//!
//! Lookups over the shipped file run on this crate's copy of it, so a copy
//! that has fallen behind the corpus fails here too.

use std::collections::BTreeMap;

use harness_knowledge::versions::{compare_versions, is_calendar_date, valid_version};
use harness_knowledge::{
    Knowledge, LookupError, LookupQuery, Versioning, config_dir_env, credential_env, fact, id_for,
    load_knowledge, lookup, slug_for,
};
use serde::Deserialize;
use serde_json::{Value, json};

/// Compiled in rather than read at runtime: a moved or deleted suite is a
/// build error, not a late panic.
const SUITE_JSON: &str = include_str!("../../../conformance/harness-knowledge/suite.json");

const SECTIONS: [&str; 9] = [
    "compare_versions",
    "config_dir_env",
    "credential_env",
    "fact",
    "harness_ids",
    "is_calendar_date",
    "lookup",
    "lookup_in",
    "valid_version",
];

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Suite {
    family: String,
    reference: String,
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
    expect: Option<Value>,
    error: Option<CaseError>,
}

#[derive(Deserialize, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
struct CaseError {
    kind: String,
    message: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LookupInput {
    knowledge: Option<Knowledge>,
    harness: String,
    subject: String,
    #[serde(default)]
    query: LookupQuery,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NameInput {
    name: Option<String>,
    harness: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct VersionInput {
    version: Option<String>,
    a: Option<String>,
    b: Option<String>,
    value: Option<String>,
    versioning: Option<Versioning>,
}

fn input<T: serde::de::DeserializeOwned>(case: &Case) -> T {
    serde_json::from_value(case.input.clone())
        .unwrap_or_else(|err| panic!("{}: input: {err}", case.name))
}

fn relative_basis(k: &Knowledge, basis: &str) -> String {
    basis
        .strip_prefix(&k.basis_prefix())
        .unwrap_or(basis)
        .to_owned()
}

fn run(section: &str, case: &Case) -> Result<Value, LookupError> {
    Ok(match section {
        "lookup" | "lookup_in" | "fact" => {
            let i: LookupInput = input(case);
            assert_eq!(
                i.knowledge.is_some(),
                section == "lookup_in",
                "{}: knowledge",
                case.name
            );
            match section {
                "fact" => json!({ "value": fact(&i.harness, &i.subject, &i.query)? }),
                "lookup" => {
                    let k = load_knowledge();
                    let found = lookup(k, &i.harness, &i.subject, &i.query)?.map(|mut f| {
                        f.basis = relative_basis(k, &f.basis);
                        f
                    });
                    json!({ "found": found })
                }
                _ => {
                    let k = i.knowledge.as_ref().expect("checked above");
                    json!({ "found": lookup(k, &i.harness, &i.subject, &i.query)? })
                }
            }
        }
        "harness_ids" => {
            let i: NameInput = input(case);
            let name = i.name.expect("name");
            json!({ "slug": slug_for(&name), "id": id_for(&name) })
        }
        "credential_env" => {
            let i: NameInput = input(case);
            json!({ "vars": credential_env(&i.harness.expect("harness"))? })
        }
        "config_dir_env" => {
            let i: NameInput = input(case);
            json!({ "var": config_dir_env(&i.harness.expect("harness"))? })
        }
        "valid_version" => {
            let i: VersionInput = input(case);
            json!({ "valid": valid_version(&i.version.expect("version"), i.versioning.expect("versioning")) })
        }
        "compare_versions" => {
            let i: VersionInput = input(case);
            let order = compare_versions(
                &i.a.expect("a"),
                &i.b.expect("b"),
                i.versioning.expect("versioning"),
            ) as i8;
            json!({ "order": order })
        }
        "is_calendar_date" => {
            let i: VersionInput = input(case);
            json!({ "date": is_calendar_date(&i.value.expect("value")) })
        }
        other => panic!("unknown section {other}"),
    })
}

#[test]
fn the_suite_is_the_harness_knowledge_suite_with_the_ts_package_as_reference() {
    let suite: Suite = serde_json::from_str(SUITE_JSON).expect("the suite parses");
    assert_eq!(suite.family, "harness-knowledge");
    assert_eq!(suite.reference, "ts");
    let names: Vec<&str> = suite.sections.keys().map(String::as_str).collect();
    assert_eq!(
        names, SECTIONS,
        "the suite's sections are the ones run here"
    );
}

#[test]
fn every_case_passes() {
    let suite: Suite = serde_json::from_str(SUITE_JSON).expect("the suite parses");
    let mut ran = 0;
    let mut failures = Vec::new();
    for (section, s) in &suite.sections {
        for case in &s.cases {
            assert!(
                case.expect.is_some() != case.error.is_some(),
                "{}: a case has expect or error",
                case.name
            );
            let got = run(section, case);
            let ok = match (&got, &case.expect, &case.error) {
                (Ok(v), Some(want), None) => v == want,
                (Err(e), None, Some(want)) => {
                    e.kind() == want.kind
                        && want.message.as_ref().is_none_or(|m| *m == e.to_string())
                }
                _ => false,
            };
            if !ok {
                failures.push(format!(
                    "{section} / {}: got {:?}, want expect {:?} error {:?}",
                    case.name,
                    got.map_err(|e| (e.kind(), e.to_string())),
                    case.expect,
                    case.error
                ));
            }
            ran += 1;
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
    let total: usize = suite.sections.values().map(|s| s.cases.len()).sum();
    assert_eq!(ran, total, "every case ran");
}
