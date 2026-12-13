//! The projected document substrate — `DocTree` / `SectionNode` / `BlockNode`.
//!
//! The tree every plane reads: flat headings become a nested section tree (the first
//! H1 is the document title; each later H1, and every H2 before the first later H1,
//! is a top-level section; other headings nest by depth under the nearest shallower
//! heading),
//! blocks are flattened (table cells → strings, list items → text, code verbatim,
//! paragraph and quote text flattened), each carrying a 1-based source position. Every
//! top-level node becomes a block except a heading, a paragraph that is only a `^id`
//! (its id binds instead) and a link reference definition (comrak keeps no node for it):
//! the kinds a content leaf can name ([`BlockKind`]) and the quotes, HTML, thematic breaks
//! and footnote definitions no leaf can name. `^block-id` anchors bind to leaf-kind blocks
//! (`BlockNode` anchor) or sections (`SectionNode::anchors`).
//!
//! This module is data-only; the comrak projection that builds it lives in
//! [`crate::parse`].

use std::ops::Range;

use crate::finding::SourcePos;

/// The block kinds a content leaf can name, which the structure plane's kind-gate
/// distinguishes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(missing_docs)]
pub enum BlockKind {
    Table,
    List,
    /// A fenced or indented code block.
    Code,
    Paragraph,
}

impl BlockKind {
    /// The kind as the TypeScript package spells it.
    pub fn as_str(self) -> &'static str {
        match self {
            BlockKind::Table => "table",
            BlockKind::List => "list",
            BlockKind::Code => "code",
            BlockKind::Paragraph => "paragraph",
        }
    }
}

impl std::fmt::Display for BlockKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// One list item: flattened text, its source, task-list checkbox state (when present),
/// nested items, source position.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListItem {
    /// the text of the item's own paragraphs, inline markup flattened, joined by a space;
    /// nested lists are not in it
    pub text: String,
    /// the item's source after its marker and task checkbox, as written (inline markup,
    /// inline HTML, nested lists, every paragraph), with the indentation that continues the
    /// item removed from each later line and trailing blank lines dropped
    pub raw: String,
    /// `Some` for a task-list item: whether it is checked
    pub checked: Option<bool>,
    /// the items of the lists nested directly in this item, in document order
    pub items: Vec<ListItem>,
    /// where the item starts
    pub pos: SourcePos,
}

/// The marker of a list: an unordered list's bullet or an ordered list's delimiter.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ListMarker {
    /// `-`
    Dash,
    /// `*`
    Star,
    /// `+`
    Plus,
    /// `.`, as in `1.`
    Period,
    /// `)`, as in `1)`
    Paren,
}

impl ListMarker {
    /// The marker character as written.
    pub fn as_char(self) -> char {
        match self {
            ListMarker::Dash => '-',
            ListMarker::Star => '*',
            ListMarker::Plus => '+',
            ListMarker::Period => '.',
            ListMarker::Paren => ')',
        }
    }
}

/// A flattened content block directly under a section heading. A content leaf can name
/// the table, list, code and paragraph kinds ([`BlockKind`]); the quote, HTML, thematic
/// break and footnote definition kinds show the rest of a section's content and never
/// carry an anchor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BlockNode {
    /// A table.
    Table {
        /// the header cells
        columns: Vec<String>,
        /// the body rows, as cell text
        rows: Vec<Vec<String>>,
        /// body-row index → source position (the TS `rowPos(i)` closure, as data)
        row_pos: Vec<SourcePos>,
        /// the `^block-id` bound to the table, if any
        anchor: Option<String>,
        /// where the table starts
        pos: SourcePos,
        /// the bytes of the table in [`DocTree::body`]
        range: Range<usize>,
    },
    /// A list.
    List {
        /// whether the list is ordered
        ordered: bool,
        /// the bullet of an unordered list or the delimiter of an ordered one
        marker: ListMarker,
        /// the items
        items: Vec<ListItem>,
        /// the `^block-id` bound to the list, if any
        anchor: Option<String>,
        /// where the list starts
        pos: SourcePos,
        /// the bytes of the list in [`DocTree::body`]
        range: Range<usize>,
    },
    /// A fenced or indented code block.
    Code {
        /// the info-string language, if any
        lang: Option<String>,
        /// the code, without the fences
        value: String,
        /// `true` for a fenced block, whose `value` starts on the line after `pos`; an
        /// indented block's `value` starts on `pos.line`
        fenced: bool,
        /// the `^block-id` bound to the block, if any
        anchor: Option<String>,
        /// where the block starts
        pos: SourcePos,
        /// the bytes of the block in [`DocTree::body`]
        range: Range<usize>,
    },
    /// A paragraph.
    Paragraph {
        /// the paragraph text
        text: String,
        /// the `^block-id` bound to the paragraph, if any
        anchor: Option<String>,
        /// where the paragraph starts
        pos: SourcePos,
        /// the bytes of the paragraph in [`DocTree::body`]
        range: Range<usize>,
    },
    /// A block quote.
    Quote {
        /// the text of every paragraph in the quote, nested ones included, each flattened
        /// as a paragraph's text is, joined by a space
        text: String,
        /// each of those paragraphs' first line and text, which the text checks place on
        /// its own line
        paragraphs: Vec<(u32, String)>,
        /// where the quote starts
        pos: SourcePos,
        /// the bytes of the quote in [`DocTree::body`]
        range: Range<usize>,
    },
    /// An HTML block, such as a comment.
    Html {
        /// the HTML as written
        value: String,
        /// where the block starts
        pos: SourcePos,
        /// the bytes of the block in [`DocTree::body`]
        range: Range<usize>,
    },
    /// A thematic break (`---`, `***`, `___`).
    ThematicBreak {
        /// where the break is
        pos: SourcePos,
        /// the bytes of the break in [`DocTree::body`]
        range: Range<usize>,
    },
    /// A footnote definition (`[^label]: text`).
    FootnoteDefinition {
        /// the label as written, without `[^` and `]`
        label: String,
        /// the text of every paragraph in the footnote, joined by a space, as for a quote
        text: String,
        /// each of those paragraphs' first line and text
        paragraphs: Vec<(u32, String)>,
        /// where the definition starts
        pos: SourcePos,
        /// the bytes of the definition in [`DocTree::body`]
        range: Range<usize>,
    },
}

impl BlockNode {
    /// The kind a content leaf names this block by, or `None` for a block no leaf can
    /// name (a quote, HTML, a thematic break, a footnote definition).
    pub fn leaf_kind(&self) -> Option<BlockKind> {
        match self {
            BlockNode::Table { .. } => Some(BlockKind::Table),
            BlockNode::List { .. } => Some(BlockKind::List),
            BlockNode::Code { .. } => Some(BlockKind::Code),
            BlockNode::Paragraph { .. } => Some(BlockKind::Paragraph),
            BlockNode::Quote { .. }
            | BlockNode::Html { .. }
            | BlockNode::ThematicBreak { .. }
            | BlockNode::FootnoteDefinition { .. } => None,
        }
    }

    /// The block's kind as the TypeScript package spells `BlockNode.kind`.
    pub fn kind_name(&self) -> &'static str {
        match self {
            BlockNode::Quote { .. } => "quote",
            BlockNode::Html { .. } => "html",
            BlockNode::ThematicBreak { .. } => "thematicBreak",
            BlockNode::FootnoteDefinition { .. } => "footnoteDefinition",
            BlockNode::Table { .. }
            | BlockNode::List { .. }
            | BlockNode::Code { .. }
            | BlockNode::Paragraph { .. } => self.leaf_kind().map_or("", BlockKind::as_str),
        }
    }

    /// Where the block starts.
    pub fn pos(&self) -> SourcePos {
        match self {
            BlockNode::Table { pos, .. }
            | BlockNode::List { pos, .. }
            | BlockNode::Code { pos, .. }
            | BlockNode::Paragraph { pos, .. }
            | BlockNode::Quote { pos, .. }
            | BlockNode::Html { pos, .. }
            | BlockNode::ThematicBreak { pos, .. }
            | BlockNode::FootnoteDefinition { pos, .. } => *pos,
        }
    }

    /// The block's bytes in [`DocTree::body`], from its first byte to its last
    /// (an absorbed `^block-id` line included).
    pub fn range(&self) -> Range<usize> {
        match self {
            BlockNode::Table { range, .. }
            | BlockNode::List { range, .. }
            | BlockNode::Code { range, .. }
            | BlockNode::Paragraph { range, .. }
            | BlockNode::Quote { range, .. }
            | BlockNode::Html { range, .. }
            | BlockNode::ThematicBreak { range, .. }
            | BlockNode::FootnoteDefinition { range, .. } => range.clone(),
        }
    }

    /// The `^block-id` bound to the block, if any. Only a leaf-kind block carries one.
    pub fn anchor(&self) -> Option<&str> {
        match self {
            BlockNode::Table { anchor, .. }
            | BlockNode::List { anchor, .. }
            | BlockNode::Code { anchor, .. }
            | BlockNode::Paragraph { anchor, .. } => anchor.as_deref(),
            _ => None,
        }
    }

    /// The anchor slot of a leaf-kind block; `None` for a block that cannot carry one.
    pub(crate) fn anchor_mut(&mut self) -> Option<&mut Option<String>> {
        match self {
            BlockNode::Table { anchor, .. }
            | BlockNode::List { anchor, .. }
            | BlockNode::Code { anchor, .. }
            | BlockNode::Paragraph { anchor, .. } => Some(anchor),
            _ => None,
        }
    }
}

/// A heading-delimited section: exact heading text, TRUE heading depth (a skipped level
/// is preserved, not synthesized), heading position, nested subsections,
/// heading-direct blocks (no hoisting), and section-level anchors.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SectionNode {
    /// heading text, trimmed (exact, case-sensitive)
    pub name: String,
    /// 1..6 (the synthetic root is depth 1)
    pub depth: u8,
    /// the heading's position
    pub pos: SourcePos,
    /// nested subsections
    pub sections: Vec<SectionNode>,
    /// blocks directly under the heading
    pub blocks: Vec<BlockNode>,
    /// section-level `^block-id`s (block-bound ids live on the block)
    pub anchors: Vec<String>,
    /// the section's bytes in [`DocTree::body`]: from the start of its heading
    /// line to the start of the next heading of the same or a shallower depth,
    /// or the end of the body. Subsections are inside it. The root's range is
    /// the whole body.
    pub range: Range<usize>,
}

impl SectionNode {
    /// The index in [`Self::blocks`] of the block bound to `anchor` when one is given, else
    /// of the section's first block of a leaf kind: the block a content leaf without a label
    /// reads (see [`crate::slots::bind_leaves`]).
    pub(crate) fn block_index_for(&self, anchor: Option<&str>) -> Option<usize> {
        match anchor {
            Some(a) => self.blocks.iter().position(|b| b.anchor() == Some(a)),
            None => self.blocks.iter().position(|b| b.leaf_kind().is_some()),
        }
    }

    pub(crate) fn new(name: impl Into<String>, depth: u8, pos: SourcePos) -> Self {
        Self {
            name: name.into(),
            depth,
            pos,
            sections: Vec::new(),
            blocks: Vec::new(),
            anchors: Vec::new(),
            range: 0..0,
        }
    }

    /// The first block bound to `^id`, here or in any subsection, depth first.
    pub fn block_by_id(&self, id: &str) -> Option<&BlockNode> {
        self.blocks
            .iter()
            .find(|b| b.anchor() == Some(id))
            .or_else(|| self.sections.iter().find_map(|s| s.block_by_id(id)))
    }
}

/// The frontmatter block. `data` is the parsed YAML in the JSON value shape the TS
/// `yaml` package's `toJS()` gives, or `None` when the YAML does not parse. `pos` is
/// the opening `---` fence (line 1). The frontmatter plane finds the line of a key, and
/// the error of YAML that does not parse, by reading `raw`.
#[derive(Debug, Clone, PartialEq)]
pub struct Frontmatter {
    /// inter-fence YAML text, fences stripped
    pub raw: String,
    /// the parsed YAML, or `None` when it does not parse
    pub data: Option<serde_json::Value>,
    /// the opening `---` fence
    pub pos: SourcePos,
}

/// The projected document: the frontmatter block (when present), the verbatim body
/// after it, and the synthetic root whose `sections` are the top-level body sections and whose
/// `name` is the leading-H1 title.
#[derive(Debug, Clone, PartialEq)]
pub struct DocTree {
    /// the leading `---` YAML block, position-aware; `None` when absent
    pub frontmatter: Option<Frontmatter>,
    /// The whole source the tree was parsed from, frontmatter included. Every `pos.line`
    /// counts lines of this text, not of [`Self::body`].
    pub source: String,
    /// verbatim source body after the frontmatter block (the whole doc when none)
    pub body: String,
    /// synthetic root (depth 1); `root.sections` are the top-level body sections
    pub root: SectionNode,
}

impl DocTree {
    /// The section that a heading path names, as a byte range in
    /// [`Self::body`], trimmed. Obsidian's rules, not the tree's: every
    /// heading counts, the first H1 included, and the segments before the
    /// last must be the nearest headings above it. See [`crate::select`].
    pub fn section_by_heading_path(&self, path: &[&str]) -> Option<Range<usize>> {
        crate::select::heading_path_range(&self.body, path)
    }

    /// The section a link fragment's heading selector (`Heading`,
    /// `Parent#Child`, or a heading whose text holds `#`) names, as a byte
    /// range in [`Self::body`]. See [`crate::select::heading_range`].
    pub fn section_by_selector(&self, selector: &str) -> Option<Range<usize>> {
        crate::select::heading_range(&self.body, selector)
    }

    /// The text a `^id` block marker labels, as a byte range in
    /// [`Self::body`], marker excluded. See [`crate::select::block_range`].
    pub fn block_range_by_id(&self, id: &str) -> Option<Range<usize>> {
        crate::select::block_range(&self.body, id)
    }

    /// The projected block bound to `^id`, in any section, depth first.
    pub fn block_by_id(&self, id: &str) -> Option<&BlockNode> {
        self.root.block_by_id(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn block_kind_displays_as_the_ts_kind_strings() {
        assert_eq!(BlockKind::Table.to_string(), "table");
        assert_eq!(BlockKind::List.to_string(), "list");
        assert_eq!(BlockKind::Code.to_string(), "code");
        assert_eq!(BlockKind::Paragraph.to_string(), "paragraph");
    }

    #[test]
    fn block_node_exposes_kind_pos_and_anchor_uniformly() {
        let b = BlockNode::Paragraph {
            text: "hello".into(),
            anchor: Some("summary".into()),
            pos: SourcePos::at(3, 1),
            range: 4..9,
        };
        assert_eq!(b.leaf_kind(), Some(BlockKind::Paragraph));
        assert_eq!(b.kind_name(), "paragraph");
        assert_eq!(b.pos(), SourcePos::at(3, 1));
        assert_eq!(b.anchor(), Some("summary"));
        assert_eq!(b.range(), 4..9);
    }
}
