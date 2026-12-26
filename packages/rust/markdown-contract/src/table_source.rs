//! Table cells as written in the source. A table block's `columns` and `rows` flatten
//! inline markup (`` `tool x new` `` becomes `tool x new`). These methods split the raw
//! source lines again and keep the exact cell text. They find the lines through the
//! table's `pos` (header) and `row_pos` (data rows). The TypeScript package's
//! `table-source.ts`.
//!
//! Each line is split by the GFM rule: a backslash escapes the next character, so `\|`
//! stays inside its cell. Each cell is trimmed and the outer pipes are dropped. Empty
//! cells in the middle of a row are kept, and `\|` is not unescaped.
//!
//! ```
//! use markdown_contract::{BlockNode, RawTableRows, parse_document};
//!
//! let source = "## Ops\n\n| Name | CLI |\n| ---- | --- |\n| create | `tool x \\| y` |\n";
//! let tree = parse_document(source);
//! let table = &tree.root.sections[0].blocks[0];
//! let BlockNode::Table { rows, .. } = table else { unreachable!() };
//! assert_eq!(rows[0], ["create", "tool x | y"]);
//! assert_eq!(
//!     table.raw_table_rows(&tree.source, None),
//!     Some(RawTableRows {
//!         header: vec!["Name".into(), "CLI".into()],
//!         rows: vec![vec!["create".into(), "`tool x \\| y`".into()]],
//!     })
//! );
//! ```

use crate::js;
use crate::tree::BlockNode;

/// How [`BlockNode::raw_table_rows`] pads a data row that has fewer cells than wanted.
/// A longer row keeps all its cells.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TablePad {
    /// To the header's cell count.
    Header,
    /// To this many cells.
    Cells(usize),
}

/// A table's header and data rows, split from the source: the result of
/// [`BlockNode::raw_table_rows`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RawTableRows {
    /// the header line's cells
    pub header: Vec<String>,
    /// each data row's cells, in order; a row whose source line has no cells is left out
    pub rows: Vec<Vec<String>>,
}

impl BlockNode {
    /// The unpadded cells of a table's data row `i`, split from its line in `source`
    /// (the whole document, [`crate::DocTree::source`]). It returns exactly the cells the
    /// line carries, so a caller can find a row whose cell count differs from the
    /// header's. `None` when the block is not a table or has no row `i`.
    pub fn raw_table_row(&self, source: &str, i: usize) -> Option<Vec<String>> {
        let BlockNode::Table { row_pos, .. } = self else {
            return None;
        };
        let line = row_pos.get(i)?.line;
        Some(cells_on_line(&source_lines(source), line))
    }

    /// A table's header line and every data row, split from `source` (the whole
    /// document, [`crate::DocTree::source`]), keeping the exact cell text: backticks and
    /// other inline markup that parsing flattens. With `pad`, a short data row gets empty
    /// cells up to the width it names; rows are unpadded by default. `None` when the
    /// block is not a table.
    pub fn raw_table_rows(&self, source: &str, pad: Option<TablePad>) -> Option<RawTableRows> {
        let BlockNode::Table { pos, row_pos, .. } = self else {
            return None;
        };
        let lines = source_lines(source);
        let header = cells_on_line(&lines, pos.line);
        let width = pad.map(|pad| match pad {
            TablePad::Header => header.len(),
            TablePad::Cells(n) => n,
        });
        let rows = row_pos
            .iter()
            .map(|p| cells_on_line(&lines, p.line))
            .filter(|cells| !cells.is_empty())
            .map(|mut cells| {
                if let Some(width) = width
                    && cells.len() < width
                {
                    cells.resize(width, String::new());
                }
                cells
            })
            .collect();
        Some(RawTableRows { header, rows })
    }
}

/// The lines of `source`, split once so that each row looks its line up.
fn source_lines(source: &str) -> Vec<&str> {
    source.split('\n').collect()
}

/// The cells of the 1-based `line` of `lines`. A byte order mark before the first
/// line is not part of a cell.
fn cells_on_line(lines: &[&str], line: u32) -> Vec<String> {
    let text = (line as usize)
        .checked_sub(1)
        .and_then(|i| lines.get(i).copied())
        .unwrap_or("");
    let text = if line == 1 {
        text.strip_prefix('\u{feff}').unwrap_or(text)
    } else {
        text
    };
    row_cell_sources(text)
}

/// The source of each cell of one row line: trimmed as JavaScript trims, escapes as
/// written. The TypeScript package calls `rowCellSources` from `@osdlc/gfm-table` for
/// this; its Rust twin, `gfm-pipe-table`, has the same `row_cell_sources`. That crate
/// is not published (`publish = false`), so this published crate cannot depend on it;
/// once it is, call it instead.
fn row_cell_sources(line: &str) -> Vec<String> {
    let mut cells = Vec::new();
    let mut cursor = 0;
    let mut saw_pipe = false;
    let mut escaped = false;
    for (i, b) in line.bytes().enumerate() {
        if b == b'|' && !escaped {
            // A first pipe at the row start, or after 0-3 spaces, opens the row rather
            // than closing a cell.
            let opens = !saw_pipe && i <= 3 && line.as_bytes()[..i].iter().all(|&c| c == b' ');
            if !opens && (i > cursor || saw_pipe) {
                cells.push(js::trim(&line[cursor..i]).to_owned());
            }
            cursor = i + 1;
            saw_pipe = true;
        }
        // A backslash escapes the next character, which may be several bytes long; its
        // continuation bytes clear the flag, as the character itself would.
        escaped = !escaped && b == b'\\';
    }
    // Whitespace after the closing pipe is no cell.
    let rest = js::trim(&line[cursor..]);
    if !rest.is_empty() {
        cells.push(rest.to_owned());
    }
    cells
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parse_document;

    // Ported from the TypeScript package's tests/core/table-source.test.ts.

    const DOC: &str = "## Operations\n\n| Name | CLI | Description |\n| ---- | --- | ----------- |\n| create | `tool x new` | Make a thing |\n| list | `tool x ls` | List things |";

    fn first_table(tree: &crate::DocTree) -> &BlockNode {
        tree.root.blocks_of_kind("table", true)[0]
    }

    fn strings(cells: &[&str]) -> Vec<String> {
        cells.iter().map(|c| (*c).to_owned()).collect()
    }

    #[test]
    fn raw_rows_keep_the_backticks_parsing_flattens() {
        let tree = parse_document(DOC);
        let table = first_table(&tree);
        let BlockNode::Table { rows, .. } = table else {
            unreachable!()
        };
        assert_eq!(rows[0], ["create", "tool x new", "Make a thing"]);
        assert_eq!(
            table.raw_table_rows(DOC, None).unwrap(),
            RawTableRows {
                header: strings(&["Name", "CLI", "Description"]),
                rows: vec![
                    strings(&["create", "`tool x new`", "Make a thing"]),
                    strings(&["list", "`tool x ls`", "List things"]),
                ],
            }
        );
    }

    #[test]
    fn pad_fills_short_rows() {
        let doc = "## T\n\n| A | B | C |\n| - | - | - |\n| x | y |";
        let tree = parse_document(doc);
        let table = first_table(&tree);
        let padded = table.raw_table_rows(doc, Some(TablePad::Header)).unwrap();
        assert_eq!(padded.rows, [strings(&["x", "y", ""])]);
        let doc = "## T\n\n| A | B | C |\n| - | - | - |\n| x |";
        let tree = parse_document(doc);
        let padded = first_table(&tree)
            .raw_table_rows(doc, Some(TablePad::Cells(2)))
            .unwrap();
        assert_eq!(padded.rows, [strings(&["x", ""])]);
    }

    #[test]
    fn a_borderless_table_splits_with_nothing_to_drop() {
        let doc = "## T\n\nName | CLI\n---- | ---\ncreate | `x`";
        let tree = parse_document(doc);
        let rows = first_table(&tree).raw_table_rows(doc, None).unwrap();
        assert_eq!(rows.header, ["Name", "CLI"]);
        assert_eq!(rows.rows, [strings(&["create", "`x`"])]);
    }

    #[test]
    fn raw_table_row_returns_the_cells_the_line_carries() {
        let doc = "## T\n\n| A | B | C |\n| - | - | - |\n| x | y |";
        let tree = parse_document(doc);
        let table = first_table(&tree);
        assert_eq!(table.raw_table_row(doc, 0).unwrap(), ["x", "y"]);
        assert_eq!(table.raw_table_row(doc, 1), None);
        assert_eq!(tree.root.sections[0].blocks.len(), 1);
    }

    #[test]
    fn an_escaped_pipe_stays_in_its_cell() {
        let doc = "## T\n\n| A | B |\n| - | - |\n| x \\| y | z |";
        let tree = parse_document(doc);
        let table = first_table(&tree);
        assert_eq!(table.raw_table_row(doc, 0).unwrap(), ["x \\| y", "z"]);
    }

    #[test]
    fn a_bom_before_a_first_line_table_is_not_a_cell() {
        let doc = "\u{feff}| A | B |\n| - | - |\n| `x` | y |\n";
        let tree = parse_document(doc);
        let rows = first_table(&tree).raw_table_rows(doc, None).unwrap();
        assert_eq!(rows.header, ["A", "B"]);
        assert_eq!(rows.rows, [strings(&["`x`", "y"])]);
    }

    #[test]
    fn a_block_that_is_not_a_table_has_no_rows() {
        let tree = parse_document("## A\n\nprose\n");
        let paragraph = &tree.root.sections[0].blocks[0];
        assert_eq!(paragraph.raw_table_rows("x", None), None);
        assert_eq!(paragraph.raw_table_row("x", 0), None);
    }

    #[test]
    fn rows_split_as_gfm_splits_them() {
        let split = |line: &str| row_cell_sources(line);
        assert_eq!(split("| a | b |"), ["a", "b"]);
        assert_eq!(split("| a |  | b |"), ["a", "", "b"]);
        assert_eq!(split("a | b"), ["a", "b"]);
        assert_eq!(split("   | a |"), ["a"]);
        assert_eq!(split("    | a |"), ["", "a"]);
        assert_eq!(split("| a | b |\r"), ["a", "b"]);
        assert_eq!(split("| \\é| b |"), ["\\é", "b"]);
        assert_eq!(split("| a \\\\| b |"), ["a \\\\", "b"]);
        assert!(split("").is_empty());
        assert_eq!(split("||"), [""]);
    }
}
