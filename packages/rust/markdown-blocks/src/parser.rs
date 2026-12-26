//! CommonMark's block phase, line by line. The parser follows the spec's
//! "Appendix: A parsing strategy" in the shape of the reference parsers (cmark
//! and commonmark.js): for each line, match the open containers, open new
//! blocks, then add the rest to a leaf or take it as a lazy continuation line.
//! It never parses inlines, except the link reference definitions at the start
//! of a paragraph, which decide whether its lines are text.
//!
//! Each line's record names the block it went to. A paragraph's lines change
//! kind when it closes (link reference definitions), when a setext underline
//! follows (heading text) or when a delimiter row follows (a table header).

use std::sync::Arc;

use crate::scan::{
    ListMarker, at, atx_heading, closing_fence, delimiter_row_cells, html_block_ends,
    html_block_start, is_space_or_tab, link_reference_definition_end, list_marker, opening_fence,
    row_cells, setext_underline, thematic_break,
};
use crate::{Container, LineKind, ListItem};

const CODE_INDENT: usize = 4;

#[derive(Clone, Copy, PartialEq, Eq)]
enum BlockType {
    Document,
    BlockQuote,
    List,
    Item,
    Paragraph,
    Heading,
    ThematicBreak,
    CodeBlock,
    HtmlBlock,
    Table,
}

impl BlockType {
    fn accepts_lines(self) -> bool {
        matches!(
            self,
            Self::Paragraph | Self::CodeBlock | Self::HtmlBlock | Self::Table
        )
    }

    fn can_contain(self, child: Self) -> bool {
        match self {
            Self::Document | Self::BlockQuote | Self::Item => child != Self::Item,
            Self::List => child == Self::Item,
            _ => false,
        }
    }
}

#[derive(Clone, Copy)]
struct ListData {
    marker: ListMarker,
    /// Columns from where the item's parent content starts to the marker.
    marker_offset: usize,
    /// Columns from the marker to the item's content.
    padding: usize,
}

type BlockId = usize;

struct Block {
    kind: BlockType,
    parent: Option<BlockId>,
    children: usize,
    open: bool,
    /// The container this block is, for a block quote or a list item.
    container: Option<Container>,
    /// The containers around this block and the block itself, once asked for.
    containers: Option<Arc<[Container]>>,
    list: Option<ListData>,
    fenced: bool,
    fence_char: u8,
    fence_length: usize,
    fence_offset: usize,
    html_type: u8,
    /// A paragraph's or code block's lines, by index.
    lines: Vec<usize>,
    /// A paragraph's line texts, past their leading spaces and tabs.
    texts: Vec<String>,
    /// For each of a paragraph's lines, whether it is a lazy line with spaces
    /// or tabs before its text. cmark-gfm keeps those in the paragraph, so a
    /// table header there that starts with `|` has an empty cell before the pipe.
    lazy_indent: Vec<bool>,
    /// How many of a paragraph's lines are link reference definitions so far.
    consumed: usize,
    /// Whether a delimiter row followed this paragraph and did not match its
    /// last line. cmark-gfm then never reads the paragraph as a table header.
    table_tried: bool,
}

impl Block {
    fn new(kind: BlockType, parent: Option<BlockId>) -> Self {
        Self {
            kind,
            parent,
            children: 0,
            open: true,
            container: None,
            containers: None,
            list: None,
            fenced: false,
            fence_char: 0,
            fence_length: 0,
            fence_offset: 0,
            html_type: 0,
            lines: Vec::new(),
            texts: Vec::new(),
            lazy_indent: Vec::new(),
            consumed: 0,
            table_tried: false,
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Record {
    pub(crate) kind: LineKind,
    block: BlockId,
    pub(crate) content_start: usize,
    pub(crate) lazy: bool,
    blank: bool,
}

/// Whether an open block continues on the line.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Continues {
    Yes,
    No,
    /// The line closed the block and is done: a closing fence.
    LineDone,
}

/// What a block start found.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Step {
    /// No block starts here.
    None,
    /// A container opened: look for more.
    Container,
    /// A leaf opened.
    Leaf,
}

/// Whether a line's text starting with `b` could start a block other than a paragraph.
fn maybe_special(b: u8) -> bool {
    matches!(
        b,
        b'#' | b'`' | b'~' | b'*' | b'+' | b'_' | b'=' | b'<' | b'>' | b'-' | b'|' | b':'
    ) || b.is_ascii_digit()
}

pub(crate) struct BlockParser<'a> {
    blocks: Vec<Block>,
    tip: BlockId,
    oldtip: BlockId,
    last_matched_container: BlockId,
    all_closed: bool,
    records: Vec<Option<Record>>,
    tables: bool,

    // The line being read, and where in it.
    line: &'a [u8],
    line_index: usize,
    offset: usize,
    column: usize,
    next_nonspace: usize,
    next_nonspace_column: usize,
    indent: usize,
    indented: bool,
    blank: bool,
    /// Where the last scan for the next nonspace started on this line.
    scan_from: Option<usize>,
    /// Where the last thematic break scan on this line stopped. A start
    /// before it is not a break either: a line of nested items such as
    /// `- - - x` would otherwise be scanned again at every marker.
    break_scan_end: Option<usize>,
    /// The open blocks, from the document to the tip.
    open_blocks: Vec<BlockId>,
    /// Where the open block quotes are in `open_blocks`, outermost first.
    open_quotes: Vec<usize>,
    content_start: usize,
    /// The kind a block start gave the line, for a line it took whole.
    start_kind: Option<LineKind>,
}

const DOCUMENT: BlockId = 0;

impl<'a> BlockParser<'a> {
    pub(crate) fn new(tables: bool, lines: usize) -> Self {
        Self {
            blocks: vec![Block::new(BlockType::Document, None)],
            tip: DOCUMENT,
            oldtip: DOCUMENT,
            last_matched_container: DOCUMENT,
            all_closed: true,
            records: vec![None; lines],
            tables,
            line: b"",
            line_index: 0,
            offset: 0,
            column: 0,
            next_nonspace: 0,
            next_nonspace_column: 0,
            indent: 0,
            indented: false,
            blank: false,
            scan_from: None,
            break_scan_end: None,
            open_blocks: vec![DOCUMENT],
            open_quotes: Vec::new(),
            content_start: 0,
            start_kind: None,
        }
    }

    /// Reads `texts[from..]` and gives each line's record, with its containers.
    pub(crate) fn parse(
        mut self,
        texts: &[&'a str],
        from: usize,
    ) -> Vec<(Record, Arc<[Container]>)> {
        for (index, text) in texts.iter().enumerate().skip(from) {
            self.incorporate_line(text.as_bytes(), index);
        }
        while self.tip != DOCUMENT {
            self.finalize(self.tip);
        }
        self.finalize(DOCUMENT);
        let records = std::mem::take(&mut self.records);
        records
            .into_iter()
            .skip(from)
            .map(|r| {
                let r = r.expect("every line has a record");
                let containers = self.containers_of(r.block);
                (r, containers)
            })
            .collect()
    }

    /// The block quotes and list items around `block`, and `block` itself when it is one.
    fn containers_of(&mut self, block: BlockId) -> Arc<[Container]> {
        if let Some(c) = &self.blocks[block].containers {
            return Arc::clone(c);
        }
        let mut containers = Vec::new();
        let mut b = Some(block);
        while let Some(id) = b {
            if let Some(c) = self.blocks[id].container {
                containers.push(c);
            }
            b = self.blocks[id].parent;
        }
        containers.reverse();
        let containers: Arc<[Container]> = containers.into();
        self.blocks[block].containers = Some(Arc::clone(&containers));
        containers
    }

    fn find_next_nonspace(&mut self) {
        // Between the last scan's start and what it found there are only
        // spaces and tabs, so the same text follows any offset in between.
        // Scanning again would make a line of deeply nested items quadratic.
        if self
            .scan_from
            .is_some_and(|from| from <= self.offset && self.offset <= self.next_nonspace)
        {
            self.indent = self.next_nonspace_column - self.column;
            self.indented = self.indent >= CODE_INDENT;
            return;
        }
        self.scan_from = Some(self.offset);
        let s = self.line;
        let mut i = self.offset;
        let mut cols = self.column;
        while i < s.len() {
            match s[i] {
                b' ' => {
                    i += 1;
                    cols += 1;
                }
                b'\t' => {
                    i += 1;
                    cols += 4 - cols % 4;
                }
                _ => break,
            }
        }
        self.blank = i >= s.len();
        self.next_nonspace = i;
        self.next_nonspace_column = cols;
        self.indent = cols - self.column;
        self.indented = self.indent >= CODE_INDENT;
    }

    fn advance_next_nonspace(&mut self) {
        self.offset = self.next_nonspace;
        self.column = self.next_nonspace_column;
    }

    /// Step `count` characters, or with `columns` `count` columns, a tab taking part of itself.
    fn advance_offset(&mut self, count: usize, columns: bool) {
        let s = self.line;
        let mut left = count;
        while left > 0 && self.offset < s.len() {
            if s[self.offset] == b'\t' {
                let to_tab = 4 - self.column % 4;
                if columns {
                    let partial = to_tab > left;
                    let step = to_tab.min(left);
                    self.column += step;
                    if !partial {
                        self.offset += 1;
                    }
                    left -= step;
                } else {
                    self.column += to_tab;
                    self.offset += 1;
                    left -= 1;
                }
            } else {
                self.offset += 1;
                self.column += 1;
                left -= 1;
            }
        }
    }

    fn add_child(&mut self, kind: BlockType) -> BlockId {
        while !self.blocks[self.tip].kind.can_contain(kind) {
            self.finalize(self.tip);
        }
        let id = self.blocks.len();
        self.blocks.push(Block::new(kind, Some(self.tip)));
        self.blocks[self.tip].children += 1;
        self.tip = id;
        if kind == BlockType::BlockQuote {
            self.open_quotes.push(self.open_blocks.len());
        }
        self.open_blocks.push(id);
        id
    }

    fn close_unmatched_blocks(&mut self) {
        if self.all_closed {
            return;
        }
        while self.oldtip != self.last_matched_container {
            let parent = self.blocks[self.oldtip]
                .parent
                .expect("a block below the document");
            self.finalize(self.oldtip);
            self.oldtip = parent;
        }
        self.all_closed = true;
    }

    /// Marks `block`, the tip, closed.
    fn close(&mut self, block: BlockId) {
        self.blocks[block].open = false;
        assert_eq!(self.open_blocks.pop(), Some(block), "only the tip closes");
        if self.open_quotes.last() == Some(&self.open_blocks.len()) {
            self.open_quotes.pop();
        }
    }

    fn finalize(&mut self, block: BlockId) {
        self.close(block);
        match self.blocks[block].kind {
            // A paragraph of definitions only still counts as its item's child,
            // as in commonmark.js, which drops it only once the document is
            // read: a second blank line after `- [a]: /u` does not end the item.
            BlockType::Paragraph => self.resolve_definitions(block),
            BlockType::CodeBlock if !self.blocks[block].fenced => {
                // Blank lines after indented code are not part of it.
                for &line in self.blocks[block].lines.iter().rev() {
                    let record = self.records[line].as_mut().expect("a recorded line");
                    if !record.blank {
                        break;
                    }
                    record.kind = LineKind::Blank;
                }
            }
            _ => {}
        }
        if let Some(parent) = self.blocks[block].parent {
            self.tip = parent;
        }
    }

    /// Takes the link reference definitions at the start of a paragraph's lines not yet taken.
    fn resolve_definitions(&mut self, block: BlockId) {
        let b = &self.blocks[block];
        if b.consumed == b.lines.len() {
            return;
        }
        let mut text = b.texts[b.consumed..].join("\n");
        text.push('\n');
        let bytes = text.as_bytes();
        let mut pos = 0;
        while let Some(end) = link_reference_definition_end(bytes, pos) {
            pos = end;
        }
        let lines = bytes[..pos].iter().filter(|&&c| c == b'\n').count();
        let consumed = b.consumed;
        for i in 0..lines {
            let line = self.blocks[block].lines[consumed + i];
            self.records[line].as_mut().expect("a recorded line").kind =
                LineKind::LinkReferenceDefinition;
        }
        self.blocks[block].consumed += lines;
    }

    fn record(&mut self, kind: LineKind, block: BlockId, lazy: bool) {
        self.records[self.line_index] = Some(Record {
            kind,
            block,
            content_start: self.content_start,
            lazy,
            blank: self.blank,
        });
    }

    /// Adds the line, from the current offset, to a paragraph.
    fn add_paragraph_line(&mut self, block: BlockId, lazy: bool) {
        let text = String::from_utf8_lossy(&self.line[self.offset..]).into_owned();
        let indent = lazy && self.offset > self.content_start;
        let b = &mut self.blocks[block];
        b.lines.push(self.line_index);
        b.texts.push(text);
        b.lazy_indent.push(indent);
        self.record(LineKind::Paragraph, block, lazy);
    }

    fn continues(&mut self, block: BlockId) -> Continues {
        let s = self.line;
        match self.blocks[block].kind {
            BlockType::Document | BlockType::List => Continues::Yes,
            BlockType::BlockQuote => {
                if !self.indented && at(s, self.next_nonspace) == b'>' {
                    self.advance_next_nonspace();
                    self.advance_offset(1, false);
                    if is_space_or_tab(at(s, self.offset)) {
                        self.advance_offset(1, true);
                    }
                    Continues::Yes
                } else {
                    Continues::No
                }
            }
            BlockType::Item => {
                let list = self.blocks[block].list.expect("an item's list data");
                if self.blank {
                    // A blank line after an empty item ends it.
                    if self.blocks[block].children == 0 {
                        return Continues::No;
                    }
                    self.advance_next_nonspace();
                } else if self.indent >= list.marker_offset + list.padding {
                    self.advance_offset(list.marker_offset + list.padding, true);
                } else {
                    return Continues::No;
                }
                Continues::Yes
            }
            BlockType::Heading | BlockType::ThematicBreak => Continues::No,
            BlockType::CodeBlock => {
                let b = &self.blocks[block];
                if b.fenced {
                    if self.indent <= 3
                        && at(s, self.next_nonspace) == b.fence_char
                        && closing_fence(s, self.next_nonspace, b.fence_char) >= b.fence_length
                    {
                        self.record(LineKind::CodeFence, block, false);
                        self.finalize(block);
                        return Continues::LineDone;
                    }
                    // Skip the spaces the opening fence was indented by.
                    let mut i = b.fence_offset;
                    while i > 0 && is_space_or_tab(at(s, self.offset)) {
                        self.advance_offset(1, true);
                        i -= 1;
                    }
                    return Continues::Yes;
                }
                if self.indent >= CODE_INDENT {
                    self.advance_offset(CODE_INDENT, true);
                } else if self.blank {
                    self.advance_next_nonspace();
                } else {
                    return Continues::No;
                }
                Continues::Yes
            }
            BlockType::HtmlBlock => {
                let t = self.blocks[block].html_type;
                if self.blank && (t == 6 || t == 7) {
                    Continues::No
                } else {
                    Continues::Yes
                }
            }
            BlockType::Paragraph => {
                if self.blank {
                    Continues::No
                } else {
                    Continues::Yes
                }
            }
            BlockType::Table => {
                // A row needs a cell: a blank line or a lone `|` ends the table.
                if self.blank || row_cells(s, self.next_nonspace) == 0 {
                    Continues::No
                } else {
                    Continues::Yes
                }
            }
        }
    }

    fn block_quote_start(&mut self) -> Step {
        if self.indented || at(self.line, self.next_nonspace) != b'>' {
            return Step::None;
        }
        self.advance_next_nonspace();
        self.advance_offset(1, false);
        if is_space_or_tab(at(self.line, self.offset)) {
            self.advance_offset(1, true);
        }
        let line = self.line_index;
        self.close_unmatched_blocks();
        let quote = self.add_child(BlockType::BlockQuote);
        self.blocks[quote].container = Some(Container::BlockQuote { line });
        Step::Container
    }

    fn atx_heading_start(&mut self) -> Step {
        if self.indented || !atx_heading(self.line, self.next_nonspace) {
            return Step::None;
        }
        self.close_unmatched_blocks();
        self.add_child(BlockType::Heading);
        self.start_kind = Some(LineKind::AtxHeading);
        Step::Leaf
    }

    fn fenced_code_start(&mut self) -> Step {
        if self.indented {
            return Step::None;
        }
        let Some((fence_char, fence_length)) = opening_fence(self.line, self.next_nonspace) else {
            return Step::None;
        };
        self.close_unmatched_blocks();
        let block = self.add_child(BlockType::CodeBlock);
        let b = &mut self.blocks[block];
        b.fenced = true;
        b.fence_char = fence_char;
        b.fence_length = fence_length;
        b.fence_offset = self.indent;
        self.start_kind = Some(LineKind::CodeFence);
        Step::Leaf
    }

    fn html_block_start(&mut self, container: BlockId) -> Step {
        if self.indented {
            return Step::None;
        }
        let kind = html_block_start(self.line, self.next_nonspace);
        if kind == 0 {
            return Step::None;
        }
        if kind == 7 {
            // Kind 7 cannot interrupt a paragraph, a lazy one included.
            let lazy = !self.all_closed
                && !self.blank
                && self.blocks[self.tip].kind == BlockType::Paragraph;
            if self.blocks[container].kind == BlockType::Paragraph || lazy {
                return Step::None;
            }
        }
        self.close_unmatched_blocks();
        let block = self.add_child(BlockType::HtmlBlock);
        self.blocks[block].html_type = kind;
        Step::Leaf
    }

    fn setext_heading_start(&mut self, container: BlockId) -> Step {
        if self.indented
            || self.blocks[container].kind != BlockType::Paragraph
            || !setext_underline(self.line, self.next_nonspace)
        {
            return Step::None;
        }
        self.close_unmatched_blocks();
        self.resolve_definitions(container);
        let b = &self.blocks[container];
        if b.consumed == b.lines.len() {
            return Step::None;
        }
        let lines = b.lines[b.consumed..].to_vec();
        self.blocks[container].kind = BlockType::Heading;
        for line in lines {
            self.records[line].as_mut().expect("a recorded line").kind = LineKind::SetextHeading;
        }
        self.start_kind = Some(LineKind::SetextUnderline);
        Step::Leaf
    }

    fn thematic_break_start(&mut self) -> Step {
        if self.indented
            || self
                .break_scan_end
                .is_some_and(|end| self.next_nonspace < end)
        {
            return Step::None;
        }
        if let Some(end) = thematic_break(self.line, self.next_nonspace) {
            self.break_scan_end = Some(end);
            return Step::None;
        }
        self.close_unmatched_blocks();
        self.add_child(BlockType::ThematicBreak);
        self.start_kind = Some(LineKind::ThematicBreak);
        Step::Leaf
    }

    fn list_item_start(&mut self, container: BlockId) -> Step {
        let container_kind = self.blocks[container].kind;
        if self.indent >= CODE_INDENT {
            return Step::None;
        }
        let s = self.line;
        let Some(marker) = list_marker(s, self.next_nonspace) else {
            return Step::None;
        };
        let interrupts = container_kind == BlockType::Paragraph;
        // An ordered list interrupts a paragraph only when it starts at 1, and an
        // empty item cannot interrupt one.
        if interrupts && marker.start.is_some_and(|n| n != 1) {
            return Step::None;
        }
        if interrupts && crate::scan::rest_is_blank(s, self.next_nonspace + marker.length) {
            return Step::None;
        }
        let marker_offset = self.indent;
        let marker_column = self.next_nonspace_column;
        self.advance_next_nonspace();
        self.advance_offset(marker.length, true);
        let spaces_start_col = self.column;
        let spaces_start_offset = self.offset;
        loop {
            self.advance_offset(1, true);
            if !(self.column - spaces_start_col < 5 && is_space_or_tab(at(s, self.offset))) {
                break;
            }
        }
        let blank_item = self.offset >= s.len();
        let spaces_after_marker = self.column - spaces_start_col;
        let padding = if !(1..5).contains(&spaces_after_marker) || blank_item {
            self.column = spaces_start_col;
            self.offset = spaces_start_offset;
            if is_space_or_tab(at(s, self.offset)) {
                self.advance_offset(1, true);
            }
            marker.length + 1
        } else {
            marker.length + spaces_after_marker
        };
        let data = ListData {
            marker,
            marker_offset,
            padding,
        };
        let line = self.line_index;
        self.close_unmatched_blocks();
        let same_list = self.blocks[self.tip].kind == BlockType::List
            && self.blocks[self.tip].list.is_some_and(|l| {
                l.marker.marker == marker.marker
                    && l.marker.start.is_some() == marker.start.is_some()
            });
        if !same_list {
            let list = self.add_child(BlockType::List);
            self.blocks[list].list = Some(data);
        }
        let item = self.add_child(BlockType::Item);
        let b = &mut self.blocks[item];
        b.list = Some(data);
        b.container = Some(Container::ListItem(ListItem {
            line,
            marker: char::from(marker.marker),
            start: marker.start,
            content_column: marker_column + padding,
        }));
        Step::Container
    }

    fn indented_code_start(&mut self) -> Step {
        if !self.indented || self.blocks[self.tip].kind == BlockType::Paragraph || self.blank {
            return Step::None;
        }
        self.advance_offset(CODE_INDENT, true);
        self.close_unmatched_blocks();
        self.add_child(BlockType::CodeBlock);
        Step::Leaf
    }

    /// A GFM table: the paragraph's last line is its header, and this line its delimiter row.
    fn table_start(&mut self, container: BlockId) -> Step {
        let b = &self.blocks[container];
        if !self.tables
            || self.indented
            || b.kind != BlockType::Paragraph
            || b.lines.len() == b.consumed
            || b.table_tried
        {
            return Step::None;
        }
        let cells = delimiter_row_cells(self.line, self.next_nonspace);
        if cells == 0 {
            return Step::None;
        }
        let header_text = b.texts.last().expect("a paragraph line");
        let indent_cell = usize::from(
            *b.lazy_indent.last().expect("a paragraph line") && header_text.starts_with('|'),
        );
        if row_cells(header_text.as_bytes(), 0) + indent_cell != cells {
            self.blocks[container].table_tried = true;
            return Step::None;
        }
        self.close_unmatched_blocks();
        let b = &mut self.blocks[container];
        let header = b.lines.pop().expect("a paragraph line");
        b.texts.pop();
        b.lazy_indent.pop();
        if b.lines.len() > b.consumed {
            self.finalize(container);
        } else {
            let parent = b.parent.expect("a paragraph's parent");
            self.close(container);
            self.blocks[parent].children -= 1;
            self.tip = parent;
        }
        let table = self.add_child(BlockType::Table);
        let record = self.records[header].as_mut().expect("a recorded line");
        record.kind = LineKind::TableHeader;
        record.block = table;
        self.start_kind = Some(LineKind::TableDelimiter);
        Step::Leaf
    }

    fn try_starts(&mut self, container: BlockId) -> Step {
        let starts: [fn(&mut Self, BlockId) -> Step; 9] = [
            |p, _| p.block_quote_start(),
            |p, _| p.atx_heading_start(),
            |p, _| p.fenced_code_start(),
            Self::html_block_start,
            Self::setext_heading_start,
            |p, _| p.thematic_break_start(),
            Self::list_item_start,
            |p, _| p.indented_code_start(),
            Self::table_start,
        ];
        for start in starts {
            let step = start(self, container);
            if step != Step::None {
                return step;
            }
        }
        Step::None
    }

    fn incorporate_line(&mut self, text: &'a [u8], index: usize) {
        self.line = text;
        self.line_index = index;
        self.offset = 0;
        self.column = 0;
        self.blank = false;
        self.scan_from = None;
        self.break_scan_end = None;
        self.content_start = 0;
        self.start_kind = None;
        self.oldtip = self.tip;

        let mut container = DOCUMENT;
        let mut i = 1;
        while i < self.open_blocks.len() {
            container = self.open_blocks[i];
            self.find_next_nonspace();
            if self.blank
                && self.blocks[container].kind == BlockType::Item
                && i < self.open_blocks.len() - 1
            {
                // A blank rest of the line continues every list item that has a
                // child, so it continues all of them up to the next block quote
                // or the tip, and takes them in one step rather than one at a time.
                self.advance_next_nonspace();
                self.content_start = self.offset;
                let next = self
                    .open_quotes
                    .iter()
                    .copied()
                    .find(|&q| q > i)
                    .unwrap_or(self.open_blocks.len() - 1);
                i = next;
                container = self.open_blocks[next - 1];
                continue;
            }
            i += 1;
            match self.continues(container) {
                Continues::LineDone => return,
                Continues::No => {
                    container = self.blocks[container]
                        .parent
                        .expect("a block below the document");
                    break;
                }
                Continues::Yes => {
                    if self.blocks[container].container.is_some() {
                        self.content_start = self.offset;
                    }
                }
            }
        }

        self.all_closed = container == self.oldtip;
        self.last_matched_container = container;

        let kind = self.blocks[container].kind;
        let mut matched_leaf =
            kind != BlockType::Paragraph && kind != BlockType::Table && kind.accepts_lines();
        while !matched_leaf {
            self.find_next_nonspace();
            if !self.indented && !maybe_special(at(self.line, self.next_nonspace)) {
                self.advance_next_nonspace();
                break;
            }
            match self.try_starts(container) {
                Step::None => {
                    self.advance_next_nonspace();
                    break;
                }
                Step::Leaf => {
                    container = self.tip;
                    matched_leaf = true;
                }
                Step::Container => {
                    container = self.tip;
                    self.content_start = self.offset;
                }
            }
        }

        if !self.all_closed && !self.blank && self.blocks[self.tip].kind == BlockType::Paragraph {
            // A lazy continuation line.
            self.add_paragraph_line(self.tip, true);
            return;
        }
        self.close_unmatched_blocks();
        if let Some(kind) = self.start_kind {
            self.record(kind, container, false);
            return;
        }
        match self.blocks[container].kind {
            BlockType::Paragraph => self.add_paragraph_line(container, false),
            BlockType::CodeBlock => {
                self.blocks[container].lines.push(index);
                let kind = if self.blocks[container].fenced {
                    LineKind::FencedCode
                } else {
                    LineKind::IndentedCode
                };
                self.record(kind, container, false);
            }
            BlockType::HtmlBlock => {
                self.record(LineKind::Html, container, false);
                let t = self.blocks[container].html_type;
                if t <= 5 && html_block_ends(&self.line[self.offset..], t) {
                    self.finalize(container);
                }
            }
            BlockType::Table => self.record(LineKind::TableRow, container, false),
            _ => {
                if self.offset < text.len() && !self.blank {
                    self.advance_next_nonspace();
                    let paragraph = self.add_child(BlockType::Paragraph);
                    self.add_paragraph_line(paragraph, false);
                } else {
                    self.record(LineKind::Blank, container, false);
                }
            }
        }
    }
}
