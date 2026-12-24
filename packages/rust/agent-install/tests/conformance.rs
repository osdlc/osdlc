//! Runs the agent-install conformance suite,
//! `packages/conformance/agent-install/suite.json`.
//!
//! The suite holds the cases this crate and the TypeScript
//! `@osdlc/agent-install` package must agree on: same input, same result or
//! the same error kind and message. The TypeScript package is the family's
//! reference: its generator writes every `expect` and `error`. A case added on
//! either side goes in the suite, never in one package's own tests. The
//! suite's sections must be exactly the ones run here, and a case key or input
//! key this test does not know fails it.
//!
//! Error kinds are the snake_case form of [`ErrorKind::as_str`]
//! (`no-checksum` is `no_checksum`).
//!
//! An integration test, not a unit test, so it uses only the public API.

use std::collections::BTreeMap;

use agent_install::cli::{CliOptions, run as run_cli};
use agent_install::{
    CURSOR_CHECKSUMS, ErrorKind, HARNESSES, Harness, InstallOptions, InstallStep, describe_step,
    is_harness, plan_install,
};
use cli_tool::{CapturedIo, Context};
use command_seam::CommandRunner;
use serde::Deserialize;
use serde_json::{Map, Value, json};

/// Compiled in rather than read at runtime: a moved or deleted suite is a
/// build error, not a late panic.
const SUITE_JSON: &str = include_str!("../../../conformance/agent-install/suite.json");

const SECTIONS: [&str; 6] = [
    "cli",
    "describe_step",
    "is_harness",
    "plan_install",
    "tables",
    "version_pattern",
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
    expect: Option<Value>,
    error: Option<Value>,
    platforms: Option<Vec<String>>,
    skip: Option<BTreeMap<String, String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TableInput {
    table: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NameInput {
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PatternInput {
    harness: Harness,
    version: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StepInput {
    step: InstallStep,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CliInput {
    argv: Vec<String>,
    env: BTreeMap<String, String>,
    home: String,
    version: String,
}

fn input<T: serde::de::DeserializeOwned>(case: &Case) -> T {
    serde_json::from_value(case.input.clone())
        .unwrap_or_else(|err| panic!("{}: input: {err}", case.name))
}

/// What a case gives: `Ok(expect)` or `Err(error)`.
fn run(section: &str, case: &Case) -> Result<Value, Value> {
    match section {
        "tables" => {
            let i: TableInput = input(case);
            Ok(match i.table.as_str() {
                "harnesses" => json!(HARNESSES),
                "default_versions" => Value::Object(
                    HARNESSES
                        .iter()
                        .map(|h| (h.as_str().to_owned(), json!(h.default_version())))
                        .collect(),
                ),
                "version_patterns" => Value::Object(
                    HARNESSES
                        .iter()
                        .map(|h| (h.as_str().to_owned(), json!(h.version_pattern())))
                        .collect(),
                ),
                "cursor_checksums" => {
                    let mut out = Map::new();
                    for c in CURSOR_CHECKSUMS {
                        let by_platform = out
                            .entry(c.version)
                            .or_insert_with(|| Value::Object(Map::new()));
                        by_platform[format!("{}-{}", c.platform, c.arch)] = json!(c.sha256);
                    }
                    Value::Object(out)
                }
                other => panic!("{}: unknown table {other}", case.name),
            })
        }
        "is_harness" => {
            let i: NameInput = input(case);
            Ok(json!({ "isHarness": is_harness(&i.name) }))
        }
        "version_pattern" => {
            let i: PatternInput = input(case);
            Ok(json!({ "matches": i.harness.accepts_version(&i.version) }))
        }
        "plan_install" => {
            let options: InstallOptions = input(case);
            plan_install(&options)
                .map(|plan| serde_json::to_value(plan).expect("a plan serializes"))
                .map_err(|err| {
                    assert_ne!(err.kind(), ErrorKind::Io, "{}", case.name);
                    json!({
                        "kind": err.kind().as_str().replace('-', "_"),
                        "message": err.message(),
                    })
                })
        }
        "describe_step" => {
            let i: StepInput = input(case);
            Ok(json!({ "line": describe_step(&i.step) }))
        }
        "cli" => {
            let i: CliInput = input(case);
            let nothing = |binary: &str| -> Box<dyn CommandRunner> {
                panic!("a cli case runs nothing, not {binary}")
            };
            let mut io = CapturedIo::default();
            let exit = {
                let mut ctx = Context::new(&mut io.out, &mut io.err).with_env(i.env);
                let argv = std::iter::once("agent-install".to_owned()).chain(i.argv);
                let options = CliOptions {
                    home: Some(i.home.into()),
                    runner: Some(&nothing),
                    ..CliOptions::default()
                };
                run_cli(argv, &mut ctx, options, &i.version)
            };
            Ok(json!({ "exit": exit, "stdout": io.out_text(), "stderr": io.err_text() }))
        }
        other => panic!("unknown section {other}"),
    }
}

fn this_platform() -> &'static str {
    if cfg!(windows) { "windows" } else { "unix" }
}

#[test]
fn the_suite_is_the_agent_install_suite_with_the_ts_package_as_reference() {
    let suite: Suite = serde_json::from_str(SUITE_JSON).expect("the suite parses");
    assert_eq!(
        (suite.family.as_str(), suite.reference.as_str()),
        ("agent-install", "ts")
    );
}

#[test]
fn the_suite_has_exactly_the_sections_this_crate_runs() {
    let suite: Suite = serde_json::from_str(SUITE_JSON).expect("the suite parses");
    let names: Vec<&str> = suite.sections.keys().map(String::as_str).collect();
    assert_eq!(names, SECTIONS);
}

#[test]
fn every_case_gives_what_the_reference_wrote() {
    let suite: Suite = serde_json::from_str(SUITE_JSON).expect("the suite parses");
    let mut ran = 0;
    for (name, section) in &suite.sections {
        assert!(!section.cases.is_empty(), "{name}: no cases");
        for case in &section.cases {
            let want = match (&case.expect, &case.error) {
                (Some(expect), None) => Ok(expect.clone()),
                (None, Some(error)) => Err(error.clone()),
                _ => panic!("{name}: {}: a case has expect or error", case.name),
            };
            if let Some(skip) = case.skip.as_ref().and_then(|s| s.get("rust")) {
                assert!(
                    !skip.is_empty(),
                    "{name}: {}: a skip needs a reason",
                    case.name
                );
                continue;
            }
            if let Some(platforms) = &case.platforms
                && !platforms.iter().any(|p| p == this_platform())
            {
                continue;
            }
            assert_eq!(run(name, case), want, "{name}: {}", case.name);
            ran += 1;
        }
    }
    assert!(ran > 0);
}
