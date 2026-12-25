//! Runs the markdown-contract conformance suite,
//! `packages/conformance/markdown-contract/suite.json`.
//!
//! The suite holds the cases this crate and the TypeScript
//! `@osdlc/markdown-contract` package must agree on. The TypeScript package is
//! the family's reference: its generator writes every `expect`. A case added on
//! either side goes in the suite, never in one package's own tests. Every
//! section and every case runs here, unless the case names another platform or
//! skips Rust with a reason. The suite's sections must be exactly
//! [`SECTIONS`], and a case key or input key this test does not know fails it,
//! whether or not the case runs.
//!
//! A `validate` case compiles its `contract` text, validates its `source` with
//! the path `fixture.md`, and compares every finding's `id`, `level`, `line`,
//! `section` and `hint`, in order. Message text, columns and `fix` edits are not
//! compared. A `scaffold` case compares the document its contract gives, and that document's
//! findings. The other sections check the read helpers over the parse tree, the
//! views over findings and [`markdown_contract::select`]; each section's
//! `description` in the suite says what its input and `expect` hold. A `range`
//! is in UTF-8 bytes, as this crate reports it.
//!
//! It needs no `native` feature, so it also runs under `--no-default-features`.

use std::collections::BTreeMap;

use markdown_contract::{
    BlockNode, Contract, ContractError, DocTree, FindSectionOpts, Finding, FindingFilter,
    FindingLevel, FindingStyle, LocationOpts, SectionNode, SourcePos, TablePad, count_by_level,
    filter_findings, has_errors, load_contract, parse_document, scaffold, select, validate,
};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

/// Compiled in rather than read at runtime: the test binary then carries the
/// suite, and a moved or deleted suite is a build error, not a late panic.
const SUITE_JSON: &str = include_str!("../../../conformance/markdown-contract/suite.json");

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
    expect: Value,
    #[serde(default)]
    platforms: Option<Vec<String>>,
    #[serde(default)]
    skip: BTreeMap<String, String>,
}

const HOST: &str = if cfg!(windows) { "windows" } else { "unix" };

/// Every section this test runs.
const SECTIONS: [&str; 17] = [
    "atx_heading",
    "block_by_id",
    "blocks_of_kind",
    "code_block_lines",
    "count_findings",
    "filter_findings",
    "find_section",
    "format_finding",
    "raw_table_rows",
    "scaffold",
    "section_for_line",
    "section_spans",
    "sections_at",
    "select_fragment",
    "select_heading_path",
    "table_row_lines",
    "validate",
];

/// The path every `validate` case validates with.
const PATH: &str = "fixture.md";

impl Case {
    /// Whether the case names this host, or names no platform.
    fn for_this_host(&self) -> bool {
        self.platforms
            .as_ref()
            .is_none_or(|platforms| platforms.iter().any(|p| p == HOST))
    }
}

// ── Inputs, one shape per section ─────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ValidateInput {
    contract: String,
    source: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScaffoldInput {
    contract: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct FindSectionInput {
    source: String,
    names: Vec<String>,
    depth: Option<u8>,
    #[serde(default)]
    ignore_case: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SectionsAtInput {
    source: String,
    depth: u8,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SectionForLineInput {
    source: String,
    line: u32,
    depth: Option<u8>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SectionSpansInput {
    source: String,
    depth: Option<u8>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BlocksOfKindInput {
    source: String,
    kind: String,
    section: Option<String>,
    #[serde(default)]
    recursive: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BlockByIdInput {
    source: String,
    id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SourceInput {
    source: String,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Pad {
    Named(PadName),
    Cells(usize),
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum PadName {
    Header,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawTableRowsInput {
    source: String,
    pad: Option<Pad>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FindingInput {
    id: String,
    level: FindingLevel,
    path: String,
    message: String,
    line: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FormatFindingInput {
    finding: FindingInput,
    root: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BareFinding {
    id: String,
    level: FindingLevel,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FilterFindingsInput {
    findings: Vec<BareFinding>,
    area: Option<String>,
    ids: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CountFindingsInput {
    findings: Vec<BareFinding>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AtxHeadingInput {
    line: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SelectFragmentInput {
    body: String,
    fragment: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SelectHeadingPathInput {
    body: String,
    path: Vec<String>,
}

// ── Spelling results as the suite does ────────────────────────────────────────────────

/// One finding as the `validate` section spells it: `line`, `section` and `hint` are
/// left out when the finding has none.
fn spell(finding: &Finding) -> Value {
    let mut out = json!({ "id": finding.id, "level": finding.level });
    if let Some(pos) = finding.pos {
        out["line"] = json!(pos.line);
    }
    if let Some(section) = &finding.section {
        out["section"] = json!(section);
    }
    if let Some(hint) = &finding.hint {
        out["hint"] = json!(hint);
    }
    out
}

fn spell_section(section: Option<&SectionNode>) -> Value {
    section.map_or(
        Value::Null,
        |s| json!({ "name": s.name, "line": s.pos.line }),
    )
}

fn spell_block(block: Option<&BlockNode>) -> Value {
    block.map_or(
        Value::Null,
        |b| json!({ "kind": b.kind_name(), "line": b.pos().line }),
    )
}

fn spell_selection(body: &str, range: Option<std::ops::Range<usize>>) -> Value {
    match range {
        None => json!({ "text": null, "range": null }),
        Some(r) => json!({
            "text": body[r.clone()].replace("\r\n", "\n"),
            "range": [r.start, r.end],
        }),
    }
}

fn finding(f: FindingInput) -> Finding {
    Finding {
        id: f.id,
        level: f.level,
        path: f.path,
        pos: f.line.map(SourcePos::line),
        section: None,
        message: f.message,
        hint: None,
        fix: None,
    }
}

/// The finding a `filter_findings` or `count_findings` input names.
fn bare_finding(f: BareFinding) -> Finding {
    finding(FindingInput {
        id: f.id,
        level: f.level,
        path: String::new(),
        message: String::new(),
        line: None,
    })
}

/// The top-level section a case names, or the root.
fn section_named<'a>(tree: &'a DocTree, name: Option<&str>) -> &'a SectionNode {
    match name {
        None => &tree.root,
        Some(name) => tree
            .root
            .find_section(&[name], FindSectionOpts::default())
            .unwrap_or_else(|| panic!("no section {name}")),
    }
}

fn input<T: DeserializeOwned>(case: &Case) -> T {
    serde_json::from_value(case.input.clone())
        .unwrap_or_else(|err| panic!("{}: an input this test does not know: {err}", case.name))
}

/// Fails unless the case's input has only the keys and types its section takes.
fn check_input(section: &str, case: &Case) {
    match section {
        "validate" => drop(input::<ValidateInput>(case)),
        "scaffold" => drop(input::<ScaffoldInput>(case)),
        "find_section" => drop(input::<FindSectionInput>(case)),
        "sections_at" => drop(input::<SectionsAtInput>(case)),
        "section_for_line" => drop(input::<SectionForLineInput>(case)),
        "section_spans" => drop(input::<SectionSpansInput>(case)),
        "blocks_of_kind" => drop(input::<BlocksOfKindInput>(case)),
        "block_by_id" => drop(input::<BlockByIdInput>(case)),
        "code_block_lines" | "table_row_lines" => drop(input::<SourceInput>(case)),
        "raw_table_rows" => drop(input::<RawTableRowsInput>(case)),
        "format_finding" => drop(input::<FormatFindingInput>(case)),
        "filter_findings" => drop(input::<FilterFindingsInput>(case)),
        "count_findings" => drop(input::<CountFindingsInput>(case)),
        "atx_heading" => drop(input::<AtxHeadingInput>(case)),
        "select_fragment" => drop(input::<SelectFragmentInput>(case)),
        "select_heading_path" => drop(input::<SelectHeadingPathInput>(case)),
        other => panic!("{other}: a section this test does not know"),
    }
}

/// A case's compiled contract.
fn contract(case: &Case, yaml: &str) -> Contract {
    load_contract(yaml)
        .unwrap_or_else(|err| panic!("{}: the contract does not compile: {err}", case.name))
}

/// The findings of `source` against `contract`, as the suite spells them.
fn spell_findings(source: &str, contract: &Contract) -> Vec<Value> {
    validate(source, contract, PATH).iter().map(spell).collect()
}

/// The `expect` a case's input gives here.
fn run(section: &str, case: &Case) -> Value {
    match section {
        "validate" => {
            let i: ValidateInput = input(case);
            let contract = contract(case, &i.contract);
            json!({ "findings": spell_findings(&i.source, &contract) })
        }
        "scaffold" => {
            let i: ScaffoldInput = input(case);
            let contract = contract(case, &i.contract);
            let source = scaffold(&contract);
            json!({ "findings": spell_findings(&source, &contract), "source": source })
        }
        "find_section" => {
            let i: FindSectionInput = input(case);
            let tree = parse_document(&i.source);
            let names: Vec<&str> = i.names.iter().map(String::as_str).collect();
            let opts = FindSectionOpts {
                depth: i.depth,
                ignore_case: i.ignore_case,
            };
            json!({ "section": spell_section(tree.root.find_section(&names, opts)) })
        }
        "sections_at" => {
            let i: SectionsAtInput = input(case);
            let tree = parse_document(&i.source);
            let sections: Vec<Value> = tree
                .root
                .sections_at(i.depth)
                .into_iter()
                .map(|s| spell_section(Some(s)))
                .collect();
            json!({ "sections": sections })
        }
        "section_for_line" => {
            let i: SectionForLineInput = input(case);
            let tree = parse_document(&i.source);
            json!({ "section": spell_section(tree.root.section_for_line(i.line, i.depth)) })
        }
        "section_spans" => {
            let i: SectionSpansInput = input(case);
            let tree = parse_document(&i.source);
            let line_count = tree.source.split('\n').count() as u32;
            let spans: Vec<Value> = tree
                .root
                .section_spans(line_count, i.depth.unwrap_or(2))
                .iter()
                .map(|s| json!({ "name": s.section.name, "start": s.start, "end": s.end }))
                .collect();
            json!({ "spans": spans })
        }
        "blocks_of_kind" => {
            let i: BlocksOfKindInput = input(case);
            let tree = parse_document(&i.source);
            let section = section_named(&tree, i.section.as_deref());
            let blocks: Vec<Value> = section
                .blocks_of_kind(&i.kind, i.recursive)
                .into_iter()
                .map(|b| spell_block(Some(b)))
                .collect();
            json!({ "blocks": blocks })
        }
        "block_by_id" => {
            let i: BlockByIdInput = input(case);
            let tree = parse_document(&i.source);
            json!({ "block": spell_block(tree.block_by_id(&i.id)) })
        }
        "code_block_lines" => {
            let i: SourceInput = input(case);
            let lines: Vec<u32> = parse_document(&i.source)
                .code_block_lines()
                .into_iter()
                .collect();
            json!({ "lines": lines })
        }
        "table_row_lines" => {
            let i: SourceInput = input(case);
            let lines: Vec<u32> = parse_document(&i.source)
                .root
                .table_row_lines()
                .into_iter()
                .collect();
            json!({ "lines": lines })
        }
        "raw_table_rows" => {
            let i: RawTableRowsInput = input(case);
            let tree = parse_document(&i.source);
            let pad = i.pad.map(|pad| match pad {
                Pad::Named(PadName::Header) => TablePad::Header,
                Pad::Cells(n) => TablePad::Cells(n),
            });
            let tables: Vec<Value> = tree
                .root
                .blocks_of_kind("table", true)
                .into_iter()
                .map(|table| {
                    let BlockNode::Table { rows, .. } = table else {
                        unreachable!("blocks_of_kind gave a table")
                    };
                    let split = table.raw_table_rows(&tree.source, pad).expect("a table");
                    let raw_rows: Vec<Vec<String>> = (0..rows.len())
                        .map(|row| table.raw_table_row(&tree.source, row).expect("a row"))
                        .collect();
                    json!({ "header": split.header, "rows": split.rows, "rawRows": raw_rows })
                })
                .collect();
            json!({ "tables": tables })
        }
        "format_finding" => {
            let i: FormatFindingInput = input(case);
            let f = finding(i.finding);
            let at = LocationOpts {
                root: i.root.as_deref().unwrap_or(LocationOpts::default().root),
                with_path: false,
            };
            let with_path = LocationOpts {
                with_path: true,
                ..at
            };
            json!({
                "full": f.format(FindingStyle::Full),
                "line": f.format(FindingStyle::Line),
                "location": f.location(at),
                "locationWithPath": f.location(with_path),
            })
        }
        "filter_findings" => {
            let i: FilterFindingsInput = input(case);
            let findings: Vec<Finding> = i.findings.into_iter().map(bare_finding).collect();
            let ids: Option<Vec<&str>> = i
                .ids
                .as_ref()
                .map(|ids| ids.iter().map(String::as_str).collect());
            let filter = FindingFilter {
                area: i.area.as_deref(),
                ids: ids.as_deref(),
            };
            let kept: Vec<&str> = filter_findings(&findings, filter)
                .into_iter()
                .map(|f| f.id.as_str())
                .collect();
            json!({ "ids": kept })
        }
        "count_findings" => {
            let i: CountFindingsInput = input(case);
            let findings: Vec<Finding> = i.findings.into_iter().map(bare_finding).collect();
            let counts = count_by_level(&findings);
            json!({
                "hasErrors": has_errors(&findings),
                "error": counts.error,
                "warn": counts.warn,
                "report": counts.report,
            })
        }
        "atx_heading" => {
            let i: AtxHeadingInput = input(case);
            let heading = select::atx_heading(&i.line).map_or(
                Value::Null,
                |(depth, text)| json!({ "depth": depth, "text": text }),
            );
            json!({ "heading": heading })
        }
        "select_fragment" => {
            let i: SelectFragmentInput = input(case);
            spell_selection(
                &i.body,
                select::fragment_range(&i.body, i.fragment.as_deref()),
            )
        }
        "select_heading_path" => {
            let i: SelectHeadingPathInput = input(case);
            let path: Vec<&str> = i.path.iter().map(String::as_str).collect();
            spell_selection(&i.body, select::heading_path_range(&i.body, &path))
        }
        other => panic!("the suite has a section this test does not know: {other}"),
    }
}

fn suite() -> Suite {
    serde_json::from_str(SUITE_JSON).expect("the suite parses, with only keys this test knows")
}

#[test]
fn the_suite_is_this_family_with_the_typescript_package_as_reference() {
    let suite = suite();
    assert_eq!(suite.family, "markdown-contract");
    assert_eq!(suite.reference, "ts");
}

#[test]
fn the_suite_has_exactly_the_sections_this_test_runs() {
    let suite = suite();
    let names: Vec<&str> = suite.sections.keys().map(String::as_str).collect();
    assert_eq!(names, SECTIONS);
}

#[test]
fn case_names_are_unique() {
    let suite = suite();
    let mut seen = std::collections::BTreeSet::new();
    for section in suite.sections.values() {
        for case in &section.cases {
            assert!(seen.insert(&case.name), "{}: named twice", case.name);
        }
    }
}

#[test]
fn every_case_gives_what_the_suite_expects() {
    let suite = suite();
    let mut failures = Vec::new();
    for (name, section) in &suite.sections {
        assert!(!section.cases.is_empty(), "{name}: no cases");
        let mut run_count = 0usize;
        for case in &section.cases {
            check_input(name, case);
            if let Some(reason) = case.skip.get("rust") {
                assert!(!reason.is_empty(), "{}: a skip needs a reason", case.name);
                continue;
            }
            if !case.for_this_host() {
                continue;
            }
            let got = run(name, case);
            if got != case.expect {
                failures.push(format!(
                    "{name}: {}\n  expected {}\n  got      {got}",
                    case.name, case.expect
                ));
            }
            run_count += 1;
        }
        assert!(run_count > 0, "{name}: no case ran");
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn contract_error_message_is_the_typescript_one() {
    // ContractError has no case in the suite, which compares inputs with outputs; this
    // pins its default message to the TypeScript one.
    let err = ContractError::new(Vec::new());
    assert_eq!(
        err.to_string(),
        "contract validation failed with 0 finding(s)"
    );
}
