//! Text-constraint builders: [`requires`] and [`forbids`] (section rules) and
//! [`text_rule`] (a document rule), ported from the TS `text-constraints.ts`.
//!
//! Each builder runs the text-match core ([`crate::text_match`]) over its scope's text.
//! The text is rebuilt from the projected tree with every block (prose, list items,
//! table cells, code, each paragraph of a quote) on its source line, so a `forbids` hit
//! reports its true line. It reports no column, since the rebuilt text has none of the
//! markup. [`text_rule`] also reads each paragraph of a footnote definition; the section
//! rules do not, since footnote definitions are usually written at the end of the document,
//! which puts them in its last section. Nested list items, heading text, HTML and thematic
//! breaks are not matched. A section scope's key is the heading's lowerCamelCase key; the
//! document's is `"doc"`.
//!
//! A builder panics on an authoring error, as the TS builders throw: a `requires` entry
//! whose bound means absence (`max: 0`, or `max` below the minimum), a `forbids` entry
//! with a negative `max`, an entry with no needle, or a `regex` the `regex` crate
//! rejects. The declarative compiler screens the same errors out first as a
//! `DeclarativeError`.

use std::collections::HashMap;

use regex::Regex;

use crate::camel::to_camel_key;
use crate::contract::{DocRule, Rule};
use crate::finding::{Finding, SourcePos};
use crate::registry::Ctx;
use crate::text_match::{
    TextFindingInput, TextKind, TextMatchResult, TextMatchSpec, build_regex_or_panic,
    build_text_findings, count_bound_problem, match_text,
};
use crate::tree::{BlockNode, DocTree, SectionNode};

// ── Count bounds that can never be met ─────────────────────────────────────────────

/// Reject the first entry whose count bound [`count_bound_problem`] refuses: a
/// `requires` whose bound means absence (`max: 0`, or any `max` below the entry's
/// minimum), or a `forbids` with a negative `max`. Panics, as the TS builders throw
/// `ContractBuildError`.
fn assert_count_bounds(kind: TextKind, specs: &[TextMatchSpec]) {
    for spec in specs {
        if let Some(problem) = count_bound_problem(kind, spec) {
            panic!("{}: {}", problem.id, problem.message);
        }
    }
}

// ── Line-faithful scope-text reconstruction ───────────────────────────────────────────

/// Accumulates text fragments at their 1-based source lines and renders them into one
/// string whose newline structure follows the source. A multi-line fragment places each
/// of its lines on a consecutive source line; two fragments on one line space-join.
///
/// Some fragments hold fewer line breaks than their source, such as a paragraph with a hard
/// break or a list item with two paragraphs. The rendered text keeps them as they are, and
/// [`LineBuffer::place_on_source_lines`] finds the real line of a hit in one.
struct LineBuffer<'a> {
    lines: Vec<String>,
    /// each paragraph's and list item's text, and the source line it is placed on
    prose: Vec<(u32, &'a str)>,
    parts: Vec<Part>,
}

/// One line of a text, as placed in a [`LineBuffer`].
struct Part {
    /// the buffer line it is on, and the byte in that line where it starts
    at: (usize, usize),
    /// the index of the whole text in [`LineBuffer::prose`], if it is prose
    prose: Option<usize>,
    /// which line of that text it is, from 0, and the byte in the text where it starts
    line: u32,
    offset: usize,
}

impl<'a> LineBuffer<'a> {
    fn new() -> Self {
        Self {
            lines: Vec::new(),
            prose: Vec::new(),
            parts: Vec::new(),
        }
    }

    /// Place the text of a paragraph or list item, whose real lines [`Ctx::text_lines`] has.
    fn place_prose(&mut self, line: u32, text: &'a str) {
        self.prose.push((line, text));
        self.place_text(line, text, Some(self.prose.len() - 1));
    }

    fn place(&mut self, line: u32, text: &str) {
        self.place_text(line, text, None);
    }

    fn place_text(&mut self, line: u32, text: &str, prose: Option<usize>) {
        if text.is_empty() {
            return;
        }
        let mut offset = 0;
        for (i, part) in text.split('\n').enumerate() {
            if let Some(idx) = (line as usize + i).checked_sub(1) {
                if self.lines.len() <= idx {
                    self.lines.resize_with(idx + 1, String::new);
                }
                let existing = &mut self.lines[idx];
                if !existing.is_empty() {
                    existing.push(' ');
                }
                self.parts.push(Part {
                    at: (idx, existing.len()),
                    prose,
                    line: i as u32,
                    offset,
                });
                existing.push_str(part);
            }
            offset += part.len() + 1;
        }
    }

    /// Turn each hit's position in the rendered text into the source line its text is on. The
    /// buffer places each text from column 1, without list markers, table pipes, indentation
    /// or inline markup, so a column in it is not a source column and is left out.
    fn place_on_source_lines(&mut self, hits: &mut TextMatchResult, ctx: &Ctx) {
        self.parts.sort_by_key(|p| p.at);
        let mut shifts = HashMap::new();
        for (pos, &byte) in hits.positions.iter_mut().zip(&hits.line_bytes) {
            let line = self.source_line(pos.line as usize - 1, byte, &mut shifts, ctx);
            *pos = SourcePos::line(line.unwrap_or(pos.line));
        }
    }

    /// The source line of a byte in a line of the rendered text, or `None` where nothing shows
    /// that it is another than the line's own. `shifts` keeps [`line_shifts`] by text.
    fn source_line(
        &self,
        idx: usize,
        byte: usize,
        shifts: &mut HashMap<usize, Vec<(usize, i64)>>,
        ctx: &Ctx,
    ) -> Option<u32> {
        let after = self.parts.partition_point(|p| p.at <= (idx, byte));
        let part = self.parts[..after].last().filter(|p| p.at.0 == idx)?;
        let prose = part.prose?;
        let shifts = shifts.entry(prose).or_insert_with(|| {
            let (line, text) = self.prose[prose];
            line_shifts(line, text, ctx).unwrap_or_default()
        });
        let offset = part.offset + byte - part.at.1;
        let mark = shifts
            .partition_point(|(at, _)| *at <= offset)
            .checked_sub(1)?;
        u32::try_from(shifts[mark].1 + i64::from(part.line)).ok()
    }

    fn render(&self) -> String {
        self.lines.join("\n")
    }
}

/// For the text placed on source line `line`, what to add to the number of line breaks before a
/// byte of it to get that byte's source line, as `(byte, shift)` in ascending order. `None`
/// when the source is not known or has another text there, as in a tree changed since it was
/// parsed.
fn line_shifts(line: u32, text: &str, ctx: &Ctx) -> Option<Vec<(usize, i64)>> {
    let (source, marks) = ctx.text_lines()?.get(&line)?;
    if !source.starts_with(text) {
        return None;
    }
    let (mut breaks, mut from) = (0, 0);
    let shift = |&(at, line): &(usize, u32)| {
        breaks += source[from..at].matches('\n').count() as i64;
        from = at;
        (at, i64::from(line) - breaks)
    };
    Some(marks.iter().map(shift).collect())
}

/// Place one projected block's text at its real source line(s). A footnote definition is
/// placed only when `footnotes` is set.
fn place_block<'a>(buf: &mut LineBuffer<'a>, block: &'a BlockNode, footnotes: bool) {
    match block {
        BlockNode::Paragraph { text, pos, .. } => buf.place_prose(pos.line, text),
        BlockNode::List { items, .. } => {
            for item in items {
                buf.place_prose(item.pos.line, &item.text);
            }
        }
        BlockNode::Code {
            value, fenced, pos, ..
        } => buf.place(pos.line + u32::from(*fenced), value),
        BlockNode::Table {
            columns,
            rows,
            row_pos,
            pos,
            ..
        } => {
            buf.place(pos.line, &columns.join(" "));
            for (i, row) in rows.iter().enumerate() {
                if let Some(rp) = row_pos.get(i) {
                    buf.place(rp.line, &row.join(" "));
                }
            }
        }
        BlockNode::Quote { paragraphs, .. } => {
            for (line, text) in paragraphs {
                buf.place_prose(*line, text);
            }
        }
        BlockNode::FootnoteDefinition { paragraphs, .. } => {
            if footnotes {
                for (line, text) in paragraphs {
                    buf.place_prose(*line, text);
                }
            }
        }
        BlockNode::Html { .. } | BlockNode::ThematicBreak { .. } => {}
    }
}

/// The section's subtree text, reconstructed line-faithfully: every block of this
/// section and every descendant, placed at its real source line. Footnote definitions
/// are left out.
fn section_scope(node: &SectionNode) -> LineBuffer<'_> {
    subtree_text(node, false)
}

/// The whole-document scope text, reconstructed line-faithfully from the projected tree,
/// footnote definitions included.
fn doc_scope(tree: &DocTree) -> LineBuffer<'_> {
    subtree_text(&tree.root, true)
}

/// The text of `node` and every descendant, each block at its real source line.
fn subtree_text(node: &SectionNode, footnotes: bool) -> LineBuffer<'_> {
    fn walk<'a>(n: &'a SectionNode, buf: &mut LineBuffer<'a>, footnotes: bool) {
        for block in &n.blocks {
            place_block(buf, block, footnotes);
        }
        for child in &n.sections {
            walk(child, buf, footnotes);
        }
    }
    let mut buf = LineBuffer::new();
    walk(node, &mut buf, footnotes);
    buf
}

/// Every occurrence of an entry's needle in the scope's `text`, which `buf` rendered. The
/// hits that become findings of their own, those of a `forbids` with no `max` above 0, get
/// their real source lines.
fn find(
    kind: TextKind,
    (spec, re): &CompiledSpec,
    buf: &mut LineBuffer,
    text: &str,
    ctx: &Ctx,
) -> TextMatchResult {
    let mut hits = match_text(text, re.as_ref());
    if kind == TextKind::Forbids && hits.count > 0 && spec.max.unwrap_or(0.0) == 0.0 {
        buf.place_on_source_lines(&mut hits, ctx);
    }
    hits
}

// ── The builders ──────────────────────────────────────────────────────────────────────

/// A spec with its needle compiled.
pub(crate) type CompiledSpec = (TextMatchSpec, Option<Regex>);

type Compiled = Vec<CompiledSpec>;

/// # Panics
/// When a spec has no needle or its `regex` does not compile.
fn compile(specs: Vec<TextMatchSpec>) -> Compiled {
    specs
        .into_iter()
        .map(|spec| {
            let re = build_regex_or_panic(&spec);
            (spec, re)
        })
        .collect()
}

struct TextNodeRule {
    kind: TextKind,
    id: &'static str,
    specs: Compiled,
}

impl Rule for TextNodeRule {
    fn id(&self) -> &str {
        self.id
    }

    fn run(&self, node: &SectionNode, ctx: &Ctx) -> Vec<Finding> {
        let scope_key = to_camel_key(&node.name);
        let mut buf = section_scope(node);
        let text = buf.render();
        let mut out = Vec::new();
        for entry in &self.specs {
            out.extend(build_text_findings(
                TextFindingInput {
                    kind: self.kind,
                    spec: &entry.0,
                    result: find(self.kind, entry, &mut buf, &text, ctx),
                    scope_key: &scope_key,
                    scope: Some(&node.name),
                    scope_pos: Some(node.pos),
                },
                ctx,
            ));
        }
        out
    }
}

/// Require each listed phrase to be PRESENT in the bound section's subtree text — a
/// node-local [`Rule`] for a section's `rules` slot. Each entry emits its own
/// `text/requires` finding at the section heading when its phrase is absent (or
/// `text/count` when a `min` / `max` bound is violated).
///
/// # Panics
/// On an absence-form entry (`max: 0` or `max < min`; use [`forbids`]), an entry with
/// no needle, or a `regex` the `regex` crate rejects.
pub fn requires(specs: Vec<TextMatchSpec>) -> Box<dyn Rule> {
    assert_count_bounds(TextKind::Requires, &specs);
    requires_compiled(compile(specs))
}

/// [`requires`] over specs the declarative loader has already screened and compiled.
pub(crate) fn requires_compiled(specs: Compiled) -> Box<dyn Rule> {
    Box::new(TextNodeRule {
        kind: TextKind::Requires,
        id: "text/requires",
        specs,
    })
}

/// Forbid each listed phrase from appearing in the bound section's subtree text — a
/// node-local [`Rule`]. Each entry emits a `text/forbids` finding at the offending line
/// for every hit (or `text/count` at the heading when a positive `max` cap is exceeded).
///
/// # Panics
/// On an entry with a negative `max`, an entry with no needle, or a `regex` the `regex`
/// crate rejects.
pub fn forbids(specs: Vec<TextMatchSpec>) -> Box<dyn Rule> {
    assert_count_bounds(TextKind::Forbids, &specs);
    forbids_compiled(compile(specs))
}

/// [`forbids`] over specs the declarative loader has already compiled.
pub(crate) fn forbids_compiled(specs: Compiled) -> Box<dyn Rule> {
    Box::new(TextNodeRule {
        kind: TextKind::Forbids,
        id: "text/forbids",
        specs,
    })
}

/// The document-scoped options for [`text_rule`] — `requires` / `forbids` lists, each a
/// set of independent whole-document checks.
#[derive(Default)]
pub struct TextRuleSpec {
    /// entries that must be found
    pub requires: Vec<TextMatchSpec>,
    /// entries that must not be found
    pub forbids: Vec<TextMatchSpec>,
}

struct TextDocRule {
    requires: Compiled,
    forbids: Compiled,
}

impl DocRule for TextDocRule {
    fn id(&self) -> &str {
        "text/doc"
    }

    fn run(&self, tree: &DocTree, ctx: &Ctx) -> Vec<Finding> {
        let mut buf = doc_scope(tree);
        let text = buf.render();
        let mut out = Vec::new();
        for entry in &self.requires {
            out.extend(build_text_findings(
                TextFindingInput {
                    kind: TextKind::Requires,
                    spec: &entry.0,
                    result: find(TextKind::Requires, entry, &mut buf, &text, ctx),
                    scope_key: "doc",
                    scope: None,
                    scope_pos: None,
                },
                ctx,
            ));
        }
        for entry in &self.forbids {
            out.extend(build_text_findings(
                TextFindingInput {
                    kind: TextKind::Forbids,
                    spec: &entry.0,
                    result: find(TextKind::Forbids, entry, &mut buf, &text, ctx),
                    scope_key: "doc",
                    scope: None,
                    scope_pos: None,
                },
                ctx,
            ));
        }
        out
    }
}

/// Attach required / forbidden phrase checks to the WHOLE document — a cross-plane
/// [`DocRule`] for a contract's `rules` slot. A `requires` miss is document-level (no
/// position); each `forbids` hit anchors at the exact offending source line.
///
/// # Panics
/// As [`requires`] and [`forbids`] do.
pub fn text_rule(spec: TextRuleSpec) -> Box<dyn DocRule> {
    assert_count_bounds(TextKind::Requires, &spec.requires);
    assert_count_bounds(TextKind::Forbids, &spec.forbids);
    text_rule_compiled(compile(spec.requires), compile(spec.forbids))
}

/// [`text_rule`] over specs the declarative loader has already screened and compiled.
pub(crate) fn text_rule_compiled(requires: Compiled, forbids: Compiled) -> Box<dyn DocRule> {
    Box::new(TextDocRule { requires, forbids })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::{Contract, LevelOpts, SectionOpts, section, section_with, sections};
    use crate::finding::FindingLevel;
    use crate::validate::validate;

    fn pattern(p: &str) -> TextMatchSpec {
        TextMatchSpec {
            pattern: Some(p.into()),
            ..Default::default()
        }
    }

    fn brief(findings: &[Finding]) -> Vec<(&str, FindingLevel, Option<u32>)> {
        findings
            .iter()
            .map(|f| (f.id.as_str(), f.level, f.pos.map(|p| p.line)))
            .collect()
    }

    // Contract first — the v22 fixture shape: a section-scoped requires misses and pins
    // the section heading with the synthesized id the goldens pin.
    #[test]
    fn section_requires_miss_pins_the_heading() {
        let build = || {
            Contract::new().body(sections(
                LevelOpts::default(),
                vec![section_with(
                    "Summary",
                    SectionOpts {
                        rules: vec![requires(vec![pattern("outcome")])],
                        ..Default::default()
                    },
                )],
            ))
        };
        let pass = "## Summary\n\nThe outcome is recorded here.\n";
        assert_eq!(validate(pass, &build(), "d.md"), vec![]);
        let fail = "## Summary\n\nThis decision records the chosen direction.\n";
        assert_eq!(
            brief(&validate(fail, &build(), "d.md")),
            vec![(
                "text/requires/summary/1tc7itx",
                FindingLevel::Error,
                Some(1)
            )]
        );
    }

    // The v23 shape: a document-scoped forbids hit anchors at the offending line.
    #[test]
    fn doc_forbids_hit_anchors_the_offending_line() {
        let build = || {
            Contract::new()
                .body(sections(LevelOpts::default(), vec![section("Summary")]))
                .doc_rule(text_rule(TextRuleSpec {
                    forbids: vec![TextMatchSpec {
                        normalize: Some(false),
                        ..pattern("}scripts/")
                    }],
                    ..Default::default()
                }))
        };
        let fail = "## Summary\n\nCallers reach into }scripts/legacy.sh directly.\n";
        assert_eq!(
            brief(&validate(fail, &build(), "d.md")),
            vec![("text/forbids/doc/o9pijh", FindingLevel::Error, Some(3))]
        );
    }

    // Scope text is the SUBTREE: a child section's list items are in scope, at their
    // real source lines.
    #[test]
    fn scope_text_reconstruction_is_line_faithful() {
        let tree = crate::parse::parse_document(
            "## Top\n\nintro prose\n\n### Child\n\n- item one\n- item two\n\n| A | B |\n| - | - |\n| x | y |\n",
        );
        let text = section_scope(&tree.root.sections[0]).render();
        let lines: Vec<&str> = text.split('\n').collect();
        assert_eq!(lines[2], "intro prose"); // line 3
        assert_eq!(lines[6], "item one"); // line 7
        assert_eq!(lines[9], "A B"); // line 10 (table header)
        assert_eq!(lines[11], "x y"); // line 12 (data row; separator line stays empty)
    }

    // The text of a paragraph or item can have fewer line breaks than its source.
    #[test]
    fn a_forbids_hit_is_on_its_source_line_and_has_no_column() {
        let positions = |src: &str| {
            let contract = Contract::new().body(sections(
                LevelOpts::default(),
                vec![section_with(
                    "N",
                    SectionOpts {
                        rules: vec![forbids(vec![pattern("TODO")])],
                        ..Default::default()
                    },
                )],
            ));
            validate(&format!("---\na: 1\n---\n## N\n{src}"), &contract, "d.md")
                .iter()
                .map(|f| f.pos.unwrap())
                .collect::<Vec<_>>()
        };
        for (src, lines) in [
            ("a TODO\n", vec![5]),
            ("a  \nTODO\nTODO\n", vec![6, 7]),
            ("a\\\n**b\nTODO** `TODO`\n", vec![7, 7]),
            ("é `x\ny`  \nz\\\nTODO\n", vec![8]),
            ("![i](u)\nTODO\n", vec![6]),
            ("<b\nc>  \nTODO\n", vec![7]),
            (
                "[a](u
'title') TODO
TODO
",
                vec![6, 7],
            ),
            ("[l](u\n't') `b\nc` x\nTODO\n", vec![8]),
            ("[l](u\n't') <b\nc> x\nTODO\n", vec![8]),
            ("[r]: http://y\na\\\nTODO\n", vec![7]),
            (" [r]: http://y\na\nTODO [l](u\n't') TODO\n", vec![7, 8]),
            // Which of two links is broken is not known, so neither moves the text.
            ("[a](a.md), TODO, [b](\nu)\n", vec![5]),
            ("- [r]: http://y\n  [x] TODO\n", vec![6]),
            ("1)\t[r]: http://y\n  [x] TODO\n", vec![6]),
            ("-\n  [r]: http://y\n  [x] TODO\n", vec![7]),
            ("> -\n>   [r]: http://y\n>   [x] TODO\n", vec![7]),
            // Not definitions, though the text starts like one.
            ("[x]: [TODO](u\n't') TODO\n", vec![5, 6]),
            ("[a]: u\n[TODO](u\n't')\n| a |\n| - |\n", vec![6]),
            // Marks in the end that is trimmed off.
            ("TODO  \n![a](a.png)\n![b](b.png)\n", vec![5]),
            ("TODO  \n&nbsp;\n", vec![5]),
            // Code on a line that the text above reaches into.
            ("a&#10;b&#10;c&#10;dddddddddd\n```\nTODO\n```\n", vec![7]),
            ("- [x] [r]: http://y\n  TODO [l](u\n  't')\n", vec![6]),
            ("&#10;TODO\n\na&#10;b\nTODO\n", vec![5, 8]),
            ("[l][a\nb] TODO\n\n[a b]: http://y\n", vec![6]),
            ("- a\n\n  TODO\n", vec![7]),
            ("-\n  TODO\n", vec![6]),
            ("-\n  [ ] TODO\n- [x]\n  TODO\n", vec![6, 8]),
            // Two items: the second one's text is placed on the line of the first one's last
            // paragraph.
            ("- a\n\n  b\n- TODO\n", vec![8]),
            ("> a  \n> TODO ^id\n>\n> - b\\\n>   TODO\n", vec![6, 9]),
        ] {
            let lines: Vec<_> = lines.into_iter().map(SourcePos::line).collect();
            assert_eq!(positions(src), lines, "{src:?}");
        }
    }

    // A match that starts on a line break is on the line that ends there.
    #[test]
    fn a_hit_on_a_line_break_is_on_the_line_it_ends() {
        let contract = Contract::new().doc_rule(text_rule(TextRuleSpec {
            forbids: vec![TextMatchSpec {
                regex: Some(r"\s+TODO".into()),
                ..Default::default()
            }],
            ..Default::default()
        }));
        let line = |src: &str| validate(src, &contract, "d.md")[0].pos;
        assert_eq!(line("[l](u \"t\nt\")\nTODO\n"), Some(SourcePos::line(2)));
        assert_eq!(line("a\\\nb\nTODO\n"), Some(SourcePos::line(2)));
    }

    #[test]
    fn a_hit_in_a_block_changed_after_parsing_has_the_line_of_the_scope_text() {
        let mut tree = crate::parse::parse_document("a  \nb\n");
        let BlockNode::Paragraph { text, .. } = &mut tree.root.blocks[0] else {
            panic!("expected a paragraph");
        };
        *text = "ok\nTODO".into();
        let contract = Contract::new().doc_rule(text_rule(TextRuleSpec {
            forbids: vec![pattern("TODO")],
            ..Default::default()
        }));
        let findings = crate::validate::validate_tree(&tree, &contract, "d.md");
        assert_eq!(findings[0].pos, Some(SourcePos::line(2)));
    }

    #[test]
    fn code_text_starts_after_the_fence_and_on_the_line_of_indented_code() {
        let line_of_todo = |src: &str| {
            let tree = crate::parse::parse_document(src);
            let text = section_scope(&tree.root.sections[0]).render();
            text.split('\n').position(|l| l == "TODO").map(|i| i + 1)
        };
        assert_eq!(line_of_todo("## N\n\n```sh\nok\nTODO\n```\n"), Some(5));
        assert_eq!(line_of_todo("## N\n\n~~~\nTODO\n~~~\n"), Some(4));
        assert_eq!(line_of_todo("## N\n\n    ok\n    TODO\n"), Some(4));
    }

    #[test]
    fn quotes_and_document_wide_footnotes_are_read_paragraph_by_paragraph_and_html_is_not() {
        let todo_lines = |text: String| {
            text.split('\n')
                .enumerate()
                .filter(|(_, l)| l.contains("TODO"))
                .map(|(i, _)| i + 1)
                .collect::<Vec<_>>()
        };
        let lines_of_todo = |src: &str| {
            let tree = crate::parse::parse_document(src);
            todo_lines(section_scope(&tree.root.sections[0]).render())
        };
        assert_eq!(
            lines_of_todo("## N\n\n> ok\n> TODO\n>\n> - TODO\n"),
            vec![4, 6]
        );
        // A footnote definition is the document's: only the document-wide text reads it.
        let footnote = "## N\n\nSee[^1].\n\n[^1]: ok\n\n    TODO\n";
        assert_eq!(lines_of_todo(footnote), Vec::<usize>::new());
        assert_eq!(
            todo_lines(doc_scope(&crate::parse::parse_document(footnote)).render()),
            vec![7]
        );
        assert_eq!(
            lines_of_todo("## N\n\n<!-- TODO -->\n\n---\n\n[TODO]: https://example.com/TODO\n"),
            Vec::<usize>::new()
        );
    }

    #[test]
    #[should_panic(expected = "text-requires-purity")]
    fn requires_rejects_the_absence_form() {
        requires(vec![TextMatchSpec {
            max: Some(0.0),
            ..pattern("x")
        }]);
    }

    #[test]
    #[should_panic(expected = "contract/text-count-bound")]
    fn forbids_rejects_a_negative_max() {
        forbids(vec![TextMatchSpec {
            max: Some(-1.0),
            ..pattern("x")
        }]);
    }

    #[test]
    #[should_panic(expected = "invalid regex /(/")]
    fn a_bad_regex_panics_at_construction() {
        forbids(vec![TextMatchSpec {
            regex: Some("(".into()),
            ..Default::default()
        }]);
    }
}
