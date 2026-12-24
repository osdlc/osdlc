//! Reading the section tree: find a section by name, list the sections at a depth, map a
//! source line to its section, compute each section's body lines, collect the blocks of
//! one kind, and list the lines of code blocks and table rows. The methods of the
//! TypeScript package's `navigate.ts` and `block-lines.ts`, on [`SectionNode`] and
//! [`DocTree`].
//!
//! Nothing here changes the tree. Lines are 1-based and count lines of
//! [`DocTree::source`], frontmatter included, as every `pos.line` does.
//!
//! ```
//! use markdown_contract::{FindSectionOpts, parse_document};
//!
//! let source = "# Title\n\n## Operations\n\n| Name |\n| ---- |\n| foo |\n\n## Notes\n\nprose\n";
//! let tree = parse_document(source);
//! let ops = tree.root.find_section(&["Operations"], FindSectionOpts::default()).unwrap();
//! assert_eq!(ops.blocks_of_kind("table", false).len(), 1);
//! assert_eq!(tree.root.section_for_line(11, None).map(|s| s.name.as_str()), Some("Notes"));
//!
//! let line_count = tree.source.split('\n').count() as u32;
//! let spans = tree.root.section_spans(line_count, 2);
//! assert_eq!((spans[0].start, spans[0].end), (4, 8));
//! assert_eq!(tree.root.table_row_lines().into_iter().collect::<Vec<_>>(), [5, 7]);
//! ```

use std::collections::BTreeSet;

use crate::tree::{BlockNode, DocTree, SectionNode};

/// How [`SectionNode::find_section`] matches a name.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FindSectionOpts {
    /// Only a section at this heading depth matches. `None` matches any depth.
    pub depth: Option<u8>,
    /// Compare names lowercased by Unicode's rules, as JavaScript's `toLowerCase` does.
    /// Otherwise names match exactly, case included.
    pub ignore_case: bool,
}

/// A section and its body lines, 1-based, both bounds included: the result of
/// [`SectionNode::section_spans`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SectionSpan<'a> {
    /// the section
    pub section: &'a SectionNode,
    /// the first body line: the line after the heading (`pos.line + 1`)
    pub start: u32,
    /// the last body line: the line before the next sibling at the same depth, or the
    /// line count
    pub end: u32,
}

impl SectionNode {
    /// The first section in [`Self::sections`] whose `name` is one of `names`, at
    /// `opts.depth` when it is set. `name` is the trimmed heading text.
    ///
    /// ```
    /// use markdown_contract::{FindSectionOpts, parse_document};
    ///
    /// let tree = parse_document("## Operations\n\n## Notes\n");
    /// let opts = FindSectionOpts { depth: Some(2), ignore_case: true };
    /// let found = tree.root.find_section(&["Changelog", "notes"], opts);
    /// assert_eq!(found.map(|s| s.name.as_str()), Some("Notes"));
    /// ```
    pub fn find_section(&self, names: &[&str], opts: FindSectionOpts) -> Option<&SectionNode> {
        let norm = |s: &str| {
            if opts.ignore_case {
                s.to_lowercase()
            } else {
                s.to_owned()
            }
        };
        let targets: Vec<String> = names.iter().map(|n| norm(n)).collect();
        self.sections
            .iter()
            .find(|s| opts.depth.is_none_or(|d| s.depth == d) && targets.contains(&norm(&s.name)))
    }

    /// The sections in [`Self::sections`] at heading depth `depth`.
    pub fn sections_at(&self, depth: u8) -> Vec<&SectionNode> {
        self.sections.iter().filter(|s| s.depth == depth).collect()
    }

    /// The section that holds source line `line`: the last section in
    /// [`Self::sections`] (at `depth`, or any depth for `None`) whose heading is on or
    /// before `line`. The sections are in document order, so this is the section whose
    /// body runs up to the next sibling. Use it to map a finding's line back to its
    /// section. `None` for a line before the first section.
    pub fn section_for_line(&self, line: u32, depth: Option<u8>) -> Option<&SectionNode> {
        self.sections
            .iter()
            .filter(|s| depth.is_none_or(|d| s.depth == d))
            .take_while(|s| s.pos.line <= line)
            .last()
    }

    /// The body lines of every section in [`Self::sections`] at heading depth `depth`
    /// (the TypeScript `sectionSpans` defaults to 2). A body runs from the line after its
    /// heading to the line before the next sibling at the same depth, or to `line_count`
    /// for the last one.
    ///
    /// `line_count` is the line count of [`DocTree::source`]:
    /// `tree.source.split('\n').count()`. The line count of [`DocTree::body`] is short by
    /// the frontmatter's lines.
    pub fn section_spans(&self, line_count: u32, depth: u8) -> Vec<SectionSpan<'_>> {
        let secs = self.sections_at(depth);
        secs.iter()
            .enumerate()
            .map(|(i, section)| SectionSpan {
                section,
                start: section.pos.line + 1,
                end: secs
                    .get(i + 1)
                    .map_or(line_count, |next| next.pos.line.saturating_sub(1)),
            })
            .collect()
    }

    /// The section's blocks whose [`BlockNode::kind_name`] is `kind` (`"table"`,
    /// `"list"`, `"code"`, `"paragraph"`, `"quote"`, `"html"`, `"thematicBreak"` or
    /// `"footnoteDefinition"`). With `recursive`, the subsections' blocks follow this
    /// section's own, depth first. Another `kind` gives none.
    pub fn blocks_of_kind(&self, kind: &str, recursive: bool) -> Vec<&BlockNode> {
        let mut out = Vec::new();
        self.collect_blocks(kind, recursive, &mut out);
        out
    }

    fn collect_blocks<'a>(&'a self, kind: &str, recursive: bool, out: &mut Vec<&'a BlockNode>) {
        out.extend(self.blocks.iter().filter(|b| b.kind_name() == kind));
        if recursive {
            for child in &self.sections {
                child.collect_blocks(kind, recursive, out);
            }
        }
    }

    /// Every table row line: each table's header line and each data row line, for the
    /// tables directly under this section and under every section below it. The
    /// delimiter row is not a data row, so it is left out. A raw-line scan uses the set
    /// to find table rows.
    pub fn table_row_lines(&self) -> BTreeSet<u32> {
        let mut lines = BTreeSet::new();
        self.collect_table_rows(&mut lines);
        lines
    }

    fn collect_table_rows(&self, lines: &mut BTreeSet<u32>) {
        for block in &self.blocks {
            if let BlockNode::Table { pos, row_pos, .. } = block {
                lines.insert(pos.line);
                lines.extend(row_pos.iter().map(|p| p.line));
            }
        }
        for child in &self.sections {
            child.collect_table_rows(lines);
        }
    }
}

impl DocTree {
    /// Every source line of a code block, from the opening fence to the closing fence.
    /// Code nested in lists, block quotes and footnotes is included, which a section's
    /// [`SectionNode::blocks`] leave out. A raw-line scan uses the set to ignore a `##`
    /// or `|` line inside code.
    ///
    /// It parses [`Self::source`] again, since the tree does not keep nested code.
    pub fn code_block_lines(&self) -> BTreeSet<u32> {
        crate::parse::code_block_lines(&self.source)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parse_document;

    // Ported from the TypeScript package's tests/core/navigate.test.ts and
    // block-lines.test.ts.

    const DOC: &str = "# Title\n\n## Operations\n\n| Name | Description |\n| ---- | ----------- |\n| foo | does foo |\n\n## Notes\n\nSome prose.\n\n### Sub\n\nnested prose";

    fn names(sections: &[&SectionNode]) -> Vec<String> {
        sections.iter().map(|s| s.name.clone()).collect()
    }

    #[test]
    fn find_section_matches_names_depth_and_case() {
        let tree = parse_document(DOC);
        let any = FindSectionOpts::default();
        let found = |names: &[&str], opts| tree.root.find_section(names, opts).map(|s| &s.name);
        assert_eq!(found(&["Operations"], any).unwrap(), "Operations");
        let depth2 = FindSectionOpts {
            depth: Some(2),
            ignore_case: false,
        };
        assert!(found(&["Sub"], depth2).is_none());
        assert_eq!(found(&["Operations"], depth2).unwrap(), "Operations");
        assert_eq!(found(&["Changelog", "Notes"], any).unwrap(), "Notes");
        assert!(found(&["operations"], any).is_none());
        let ci = FindSectionOpts {
            depth: None,
            ignore_case: true,
        };
        assert_eq!(found(&["operations"], ci).unwrap(), "Operations");
        assert!(found(&["Nope"], any).is_none());
    }

    #[test]
    fn ignore_case_lowercases_by_unicode_rules() {
        let tree = parse_document("## ΟΔΟΣ\n\n## Été\n");
        let ci = FindSectionOpts {
            depth: None,
            ignore_case: true,
        };
        // A final capital sigma lowercases to ς, as JavaScript's toLowerCase gives it.
        assert!(tree.root.find_section(&["οδος"], ci).is_some());
        assert!(tree.root.find_section(&["ÉTÉ"], ci).is_some());
    }

    #[test]
    fn sections_at_lists_one_depth() {
        let tree = parse_document(DOC);
        assert_eq!(names(&tree.root.sections_at(2)), ["Operations", "Notes"]);
    }

    #[test]
    fn section_for_line_finds_the_enclosing_section() {
        let tree = parse_document(DOC);
        let at = |line| {
            tree.root
                .section_for_line(line, None)
                .map(|s| s.name.as_str())
        };
        assert_eq!(at(5), Some("Operations"));
        assert_eq!(at(11), Some("Notes"));
        assert_eq!(at(15), Some("Notes"));
        assert_eq!(at(1), None);
    }

    #[test]
    fn section_spans_run_to_the_next_sibling_or_the_line_count() {
        let tree = parse_document(DOC);
        let spans: Vec<_> = tree
            .root
            .section_spans(15, 2)
            .iter()
            .map(|s| (s.section.name.clone(), s.start, s.end))
            .collect();
        assert_eq!(
            spans,
            [("Operations".into(), 4, 8), ("Notes".to_string(), 10, 15)]
        );

        let tree = parse_document("---\na: 1\n---\n\n## A\n\nx");
        let count = tree.source.split('\n').count() as u32;
        let span = tree.root.section_spans(count, 2)[0];
        assert_eq!((span.section.pos.line, span.start, span.end), (5, 6, 7));
    }

    #[test]
    fn blocks_of_kind_reads_one_section_or_its_subsections_too() {
        let tree = parse_document(DOC);
        let ops = &tree.root.sections[0];
        let tables = ops.blocks_of_kind("table", false);
        assert_eq!(tables.len(), 1);
        let BlockNode::Table { columns, .. } = tables[0] else {
            unreachable!()
        };
        assert_eq!(columns, &["Name", "Description"]);
        let notes = &tree.root.sections[1];
        assert_eq!(notes.blocks_of_kind("paragraph", false).len(), 1);
        assert_eq!(notes.blocks_of_kind("paragraph", true).len(), 2);
        assert!(notes.blocks_of_kind("nope", true).is_empty());
    }

    #[test]
    fn code_block_lines_cover_every_fence_line_nested_ones_too() {
        let lines = |src: &str| -> Vec<u32> {
            parse_document(src).code_block_lines().into_iter().collect()
        };
        assert_eq!(
            lines("## Code\n\n```txt\nhello\nworld\n```\n\ndone"),
            [3, 4, 5, 6]
        );
        assert_eq!(
            lines("## List\n\n- item one\n\n  ```\n  nested code\n  ```"),
            [5, 6, 7]
        );
        assert!(lines("## A\n\nplain prose\n").is_empty());
        assert_eq!(lines("---\na: 1\n---\n```\nx\n```\n"), [4, 5, 6]);
    }

    #[test]
    fn table_row_lines_leave_out_the_delimiter_row() {
        let lines = |src: &str| -> Vec<u32> {
            parse_document(src)
                .root
                .table_row_lines()
                .into_iter()
                .collect()
        };
        assert_eq!(
            lines("## Table\n\n| A | B |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |"),
            [3, 5, 6]
        );
        assert_eq!(
            lines("## Table\n\nIntro prose, not a table.\n\n| A | B |\n| - | - |\n| 1 | 2 |"),
            [5, 7]
        );
        assert_eq!(
            lines("# Title\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n## S\n\n| C |\n| - |\n| 3 |"),
            [3, 5, 9, 11]
        );
    }
}
