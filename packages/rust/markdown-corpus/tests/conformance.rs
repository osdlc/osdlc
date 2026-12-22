//! Runs the markdown-corpus conformance suite,
//! `packages/conformance/markdown-corpus/suite.json`.
//!
//! The suite holds the cases this crate and the TypeScript
//! `@osdlc/markdown-corpus` package share. The TypeScript package is the
//! family's reference: its generator writes every `expect`. A case with a
//! `skip.rust` records a known difference between the two, with the reason,
//! and is not run here. Every section and case key this test does not know
//! fails it.

use markdown_corpus::vfs_seam::MemVfs;
use markdown_corpus::{Corpus, LoadOptions};
use serde_json::{Value, json};

/// Compiled in rather than read at runtime: a moved or deleted suite is a
/// build error, not a late panic.
const SUITE_JSON: &str = include_str!("../../../conformance/markdown-corpus/suite.json");

const SECTIONS: [&str; 3] = ["backlinks", "paths", "resolve"];

fn corpus_of(input: &Value) -> Corpus {
    let fs = MemVfs::new();
    for (path, text) in input["files"].as_object().expect("files is an object") {
        fs.insert(format!("/v/{path}"), text.as_str().expect("file text"))
            .expect("insert");
    }
    Corpus::load(&fs, "/v", LoadOptions::default())
}

fn run(section: &str, input: &Value) -> Value {
    let corpus = corpus_of(input);
    match section {
        "paths" => {
            let mut paths = corpus.paths();
            paths.sort();
            json!({ "paths": paths })
        }
        "resolve" => {
            let from = input["from"].as_str().expect("from");
            let target = input["target"].as_str().expect("target");
            json!({ "path": corpus.resolve(target, from) })
        }
        "backlinks" => {
            let note = input["note"].as_str().expect("note");
            let mut sources: Vec<String> = corpus
                .backlinks(note)
                .backlinks
                .into_iter()
                .map(|b| b.source_path)
                .collect();
            sources.sort();
            json!({ "backlinks": sources })
        }
        other => panic!("unknown section {other}"),
    }
}

#[test]
fn conformance_suite() {
    let suite: Value = serde_json::from_str(SUITE_JSON).expect("suite.json is valid JSON");
    assert_eq!(suite["family"], "markdown-corpus");
    assert_eq!(suite["reference"], "ts");
    let sections = suite["sections"]
        .as_object()
        .expect("sections is an object");
    let mut found: Vec<&str> = sections.keys().map(String::as_str).collect();
    found.sort_unstable();
    assert_eq!(
        found, SECTIONS,
        "the suite's sections are not the ones run here"
    );
    let mut failures = Vec::new();
    for (section, body) in sections {
        for case in body["cases"].as_array().expect("cases is a list") {
            let name = case["name"].as_str().expect("a case has a name");
            for key in case.as_object().expect("case is an object").keys() {
                if !["name", "input", "expect", "skip"].contains(&key.as_str()) {
                    failures.push(format!("  {section} [{name}] unknown case key {key}"));
                }
            }
            if case["skip"]["rust"].is_string() {
                continue;
            }
            let got = run(section, &case["input"]);
            if got != case["expect"] {
                failures.push(format!(
                    "  {section} [{name}] expected {}, got {got}",
                    case["expect"]
                ));
            }
        }
    }
    assert!(
        failures.is_empty(),
        "conformance suite failures:\n{}",
        failures.join("\n")
    );
}
