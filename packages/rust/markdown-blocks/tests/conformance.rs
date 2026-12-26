//! Runs the markdown-blocks conformance suite, `packages/conformance/markdown-blocks/`.
//!
//! The suite holds the cases this crate and the TypeScript
//! `@osdlc/markdown-blocks` package must agree on: same input, same result.
//! The TypeScript package is the family's reference: its generator writes
//! every `expect`. A case added on either side goes in the suite, never in one
//! package's own tests. Every section and every case runs here, unless the
//! case names another platform. A case that skips this language still runs, and
//! fails when it passes, so the skip goes with the fix. The suite's files must
//! be exactly [`SECTIONS`], and a case key or input key this test does not
//! know fails it, whether or not the case runs.
//!
//! Offsets in the suite are UTF-8 byte offsets, this crate's own.
//! `content_start` counts ASCII characters, the same in both.
//!
//! Compiled in with `include_str!` rather than read at run time, so the test
//! binary carries the suite and a moved or deleted suite is a build error.

use markdown_blocks::{Container, LineInfo, LineKind, Options, Rules, classify_lines, lines};
use serde_json::{Value, json};

const SUITE_DIR: &str = "../../conformance/markdown-blocks";

/// Each section, its file's contents and the input keys it takes.
const SECTIONS: [(&str, &str, &[&str]); 3] = [
    (
        "commonmark",
        include_str!("../../../conformance/markdown-blocks/commonmark.json"),
        &["source", "tables", "frontmatter"],
    ),
    (
        "classify",
        include_str!("../../../conformance/markdown-blocks/classify.json"),
        &["source", "rules", "tables", "frontmatter"],
    ),
    (
        "lines",
        include_str!("../../../conformance/markdown-blocks/lines.json"),
        &["source", "rules", "tables", "frontmatter", "skip"],
    ),
];

const CASE_KEYS: [&str; 6] = ["name", "input", "expect", "error", "platforms", "skip"];

const HOST: &str = if cfg!(windows) { "windows" } else { "unix" };

fn options(input: &Value) -> Options {
    let mut options = Options::default();
    if let Some(rules) = input.get("rules") {
        options.rules = match rules.as_str().expect("rules is a string") {
            "commonmark" => Rules::CommonMark,
            "skill-export" => Rules::SkillExport,
            other => panic!("unknown rules {other}"),
        };
    }
    if let Some(tables) = input.get("tables") {
        options.tables = tables.as_bool().expect("tables is a boolean");
    }
    if let Some(frontmatter) = input.get("frontmatter") {
        options.frontmatter = frontmatter.as_bool().expect("frontmatter is a boolean");
    }
    options
}

fn container(c: &Container) -> Value {
    match c {
        Container::BlockQuote { line } => json!({ "kind": "block-quote", "line": line }),
        Container::ListItem(item) => json!({
            "kind": "list-item",
            "line": item.line,
            "marker": item.marker.to_string(),
            "start": item.start,
            "content_column": item.content_column,
        }),
    }
}

fn line_info(info: &LineInfo) -> Value {
    json!({
        "kind": info.kind.as_str(),
        "containers": info.containers().iter().map(container).collect::<Vec<_>>(),
        "content_start": info.content_start,
        "lazy": info.lazy,
    })
}

fn run(section: &str, input: &Value) -> Value {
    let source = input["source"].as_str().expect("source is a string");
    match section {
        "commonmark" | "classify" => classify_lines(source, &options(input))
            .iter()
            .map(line_info)
            .collect(),
        "lines" => {
            let skip: Vec<LineKind> = input
                .get("skip")
                .map(|s| {
                    s.as_array()
                        .expect("skip is an array")
                        .iter()
                        .map(|k| k.as_str().expect("a kind").parse().expect("a known kind"))
                        .collect()
                })
                .unwrap_or_default();
            lines(source, &options(input), &skip)
                .map(|l| {
                    json!({
                        "index": l.index,
                        "kind": l.info.kind.as_str(),
                        "text": l.text,
                        "start": l.range.start,
                        "end": l.range.end,
                    })
                })
                .collect()
        }
        other => panic!("unknown section {other}"),
    }
}

fn runs_here(case: &Value) -> bool {
    case.get("platforms").is_none_or(|p| {
        p.as_array()
            .expect("platforms is an array")
            .iter()
            .any(|x| x == HOST)
    })
}

#[test]
fn the_suite_has_exactly_the_section_files_this_crate_runs() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(SUITE_DIR);
    let mut files: Vec<String> = std::fs::read_dir(&dir)
        .expect("the suite directory")
        .map(|e| {
            e.expect("an entry")
                .file_name()
                .into_string()
                .expect("a UTF-8 name")
        })
        .filter(|n| n.ends_with(".json"))
        .collect();
    files.sort();
    let mut known: Vec<String> = SECTIONS
        .iter()
        .map(|(s, _, _)| format!("{s}.json"))
        .collect();
    known.sort();
    assert_eq!(files, known);
}

#[test]
fn every_case_conforms() {
    let mut ran = 0;
    let mut failures = Vec::new();
    for (section, text, input_keys) in SECTIONS {
        let suite: Value = serde_json::from_str(text).expect("the suite parses");
        assert_eq!(suite["family"], "markdown-blocks");
        assert_eq!(suite["reference"], "ts");
        let sections = suite["sections"].as_object().expect("sections");
        assert_eq!(
            sections.keys().collect::<Vec<_>>(),
            [section],
            "{section}.json holds the {section} section only"
        );
        let cases = sections[section]["cases"].as_array().expect("cases");
        assert!(!cases.is_empty(), "{section} has cases");
        for case in cases {
            let name = case["name"].as_str().expect("a name");
            for key in case.as_object().expect("a case").keys() {
                assert!(
                    CASE_KEYS.contains(&key.as_str()),
                    "{name}: unknown case key {key}"
                );
            }
            let input = &case["input"];
            for key in input.as_object().expect("an input").keys() {
                assert!(
                    input_keys.contains(&key.as_str()),
                    "{name}: unknown input key {key}"
                );
            }
            let expect = case.get("expect").expect("every case has expect");
            // A skip names a language and says why.
            let mut skipped = None;
            for (language, reason) in case
                .get("skip")
                .map(|s| s.as_object().expect("skip is an object").clone())
                .unwrap_or_default()
            {
                assert!(
                    language == "ts" || language == "rust",
                    "{name}: skip names {language}"
                );
                let reason = reason.as_str().unwrap_or_default().trim().to_owned();
                assert!(!reason.is_empty(), "{name}: a skip without a reason");
                if language == "rust" {
                    skipped = Some(reason);
                }
            }
            if !runs_here(case) {
                continue;
            }
            ran += 1;
            // A skipped case still runs, and fails when it passes, so the skip
            // goes with the fix. It may fail by a wrong value or by panicking.
            if skipped.is_some() {
                let got =
                    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run(section, input)));
                if got.is_ok_and(|got| &got == expect) {
                    failures.push(format!("{section}: {name} passes; remove its skip"));
                }
                continue;
            }
            let got = run(section, input);
            if &got != expect {
                failures.push(format!(
                    "{section}: {name}\n  expect {expect}\n  got    {got}"
                ));
            }
        }
    }
    assert!(ran > 0);
    assert!(
        failures.is_empty(),
        "{} cases failed:\n{}",
        failures.len(),
        failures.join("\n")
    );
}
