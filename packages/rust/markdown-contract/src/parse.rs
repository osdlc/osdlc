//! Parsing — frontmatter split + markdown → [`DocTree`] (the projection).
//!
//! Mirrors the TS engine's `frontmatter.ts` + `projection.ts`:
//!
//! - [`split_frontmatter`] splits a leading `---` YAML block off the body **before**
//!   markdown parsing, byte-exact: `raw` is the fences-stripped inter-fence text,
//!   `body` is the verbatim tail after the closing fence's line terminator.
//! - [`parse_document`] parses the body with comrak (GFM: tables, task lists,
//!   strikethrough, autolinks, footnotes) and projects it into the section/block tree.
//!   comrak keeps no node for a link reference definition, so the tree has no block for
//!   one, where the TS projection has a `definition` block.
//!   Every position is an **absolute document line** (1-based): the body is parsed
//!   standalone and each sourcepos is shifted by the frontmatter's line count, so
//!   findings line up with the TS engine, which parses the whole document at once.
//!
//! The invariants of the TS projection hold here too: fenced code is opaque, a
//! skipped heading level attaches to the nearest ancestor with its TRUE depth preserved,
//! and only root-level blocks become section blocks — nothing is hoisted out of
//! blockquotes or list items.
//!
//! fs-free and wasm32-compatible: string in, tree out.

use std::borrow::Cow;
use std::collections::HashMap;
use std::ops::{Range, RangeInclusive};

use comrak::nodes::{
    AstNode, LineColumn, ListDelimType, ListType, NodeCode, NodeTaskItem, NodeValue,
};
use comrak::{Arena, Options};

use crate::dialect::{extract_trailing_anchor, is_standalone_anchor};
use crate::finding::SourcePos;
use crate::frontmatter::yaml_to_json;
use crate::js;
use crate::tree::{BlockNode, DocTree, Frontmatter, ListItem, ListMarker, SectionNode};

// ── Frontmatter split (mirrors `splitFrontmatter` / `bodyAfterFrontmatter`) ─────────

/// The result of [`split_frontmatter`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FrontmatterSplit {
    /// inter-fence YAML text, fences stripped; `None` = no frontmatter
    pub raw: Option<String>,
    /// verbatim source after the closing fence's line terminator (whole doc when none)
    pub body: String,
}

/// Is `line` (terminator already stripped) exactly a `---` fence, allowing trailing
/// spaces/tabs? Matches micromark-extension-frontmatter: exactly three markers.
fn is_fence(line: &str) -> bool {
    let line = line.strip_suffix('\r').unwrap_or(line);
    match line.strip_prefix("---") {
        Some(rest) => rest.chars().all(|c| c == ' ' || c == '\t'),
        None => false,
    }
}

/// Byte offset just past the opening fence's `\n`, iff the document opens with a fence
/// line. A fence with no line terminator cannot open a frontmatter block.
fn opening_fence_end(md: &str) -> Option<usize> {
    let eol = md.find('\n')?;
    is_fence(&md[..eol]).then_some(eol + 1)
}

/// Pure, byte-exact frontmatter/body split — no YAML parse, no projection. Same
/// recognizer as the TS `splitFrontmatter`: the opening `---` must be the very first
/// line (after a byte-order mark, which is skipped), the block must be closed by a
/// `---` line (else the whole doc is body), and `body` begins after exactly one line
/// terminator (CRLF or LF) past the closing fence.
pub fn split_frontmatter(source: &str) -> FrontmatterSplit {
    let whole = || FrontmatterSplit {
        raw: None,
        body: source.to_string(),
    };
    // micromark skips a leading U+FEFF, so a BOM does not hide the frontmatter.
    let md = without_bom(source);
    let Some(open_end) = opening_fence_end(md) else {
        return whole();
    };
    let mut idx = open_end;
    while idx <= md.len() {
        let (line, line_term_end) = match md[idx..].find('\n') {
            Some(i) => (&md[idx..idx + i], idx + i + 1),
            None => (&md[idx..], md.len()),
        };
        if is_fence(line) {
            // `raw` is the inter-fence text minus the line terminator before the fence.
            let mut raw_end = idx;
            if raw_end > open_end && md.as_bytes()[raw_end - 1] == b'\n' {
                raw_end -= 1;
                if raw_end > open_end && md.as_bytes()[raw_end - 1] == b'\r' {
                    raw_end -= 1;
                }
            }
            return FrontmatterSplit {
                raw: Some(md[open_end..raw_end].to_string()),
                body: md[line_term_end..].to_string(),
            };
        }
        if line_term_end >= md.len() {
            break; // last line reached without a closing fence → unclosed
        }
        idx = line_term_end;
    }
    whole()
}

/// `text` without a leading byte order mark. micromark skips one; comrak does not, so
/// the body is stripped of it before comrak parses it.
fn without_bom(text: &str) -> &str {
    text.strip_prefix('\u{feff}').unwrap_or(text)
}

/// How many lines of `source` come before `body`, a suffix of it: the frontmatter's.
fn lines_before(source: &str, body: &str) -> u32 {
    let prefix = &source[..source.len() - body.len()];
    prefix.bytes().filter(|&b| b == b'\n').count() as u32
}

// ── parse_document — the public entry point ─────────────────────────────────────────

/// Parse raw markdown (frontmatter + body) into the positioned projection. Positions in
/// the returned tree are absolute document lines, matching the TS engine. The
/// frontmatter's `data` mirrors the TS `yaml` package's `toJS()` value shape; it is
/// `None` when the YAML does not parse.
pub fn parse_document(source: &str) -> DocTree {
    let split = split_frontmatter(source);
    let root = with_body(source, &split, build_tree);
    let frontmatter = split.raw.map(|raw| {
        let data = frontmatter_yaml(&raw).ok().map(yaml_to_json);
        Frontmatter {
            data,
            raw,
            pos: SourcePos::at(1, 1),
        }
    });
    DocTree {
        frontmatter,
        source: source.to_owned(),
        body: split.body,
        root,
    }
}

/// Read a frontmatter block's `raw` text as YAML. `raw` ends before the line break in front of
/// the closing fence, which a block scalar (`|`) on the last line keeps, so it is put back.
/// After a blank last line it is not, as the TS `yaml` package reads `raw`.
pub(crate) fn frontmatter_yaml(raw: &str) -> Result<serde_yaml::Value, serde_yaml::Error> {
    if raw.ends_with('\n') {
        serde_yaml::from_str(raw)
    } else {
        serde_yaml::from_str(&format!("{raw}\n"))
    }
}

/// Parse the body of `source`, split as `split`, with comrak and read it with `f`.
fn with_body<T>(
    source: &str,
    split: &FrontmatterSplit,
    f: impl for<'a> FnOnce(&'a AstNode<'a>, &Cx) -> T,
) -> T {
    // The lines before the body shift every body sourcepos.
    let line_offset = lines_before(source, &split.body);
    // Skip a BOM here, as comrak does, so that its byte columns count from the text it reads.
    // Byte ranges still count from the start of `split.body`, BOM included.
    let body = without_bom(&split.body);
    let base = split.body.len() - body.len();
    let arena = Arena::new();
    let root = comrak::parse_document(&arena, body, &gfm_options());
    f(root, &Cx::new(body, line_offset, base))
}

/// Every source line of a code block in `source`, opening fence through closing fence,
/// code nested in lists, block quotes and footnotes included. Lines count from the top
/// of `source`, frontmatter included, as every `pos.line` does. The tree keeps only
/// the code blocks directly under a heading, so this parses the body again.
///
/// The lines are the ones mdast gives the TypeScript package's code nodes, which comrak's
/// sourcepos does not always give. Indented code ends at its last line that is not blank,
/// or at a blank line after it that is still indented as code, unless the code is
/// one line right under a block quote. A fence that is never
/// closed runs to the last line that stays in its containers, blank lines and the empty
/// one after a final line break included, and one line more when the next line starts a
/// list item, a block quote or a footnote definition.
pub(crate) fn code_block_lines(source: &str) -> std::collections::BTreeSet<u32> {
    let split = split_frontmatter(source);
    let line_offset = lines_before(source, &split.body);
    // comrak and mdast also end a line at a lone `\r`.
    let body = without_bom(&split.body)
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let lines: Vec<&str> = body.split('\n').collect();

    let arena = Arena::new();
    let root = comrak::parse_document(&arena, &body, &gfm_options());
    let mut out = std::collections::BTreeSet::new();
    for node in root.descendants() {
        let NodeValue::CodeBlock(cb) = &node.data.borrow().value else {
            continue;
        };
        let sp = node.data.borrow().sourcepos;
        let start = sp.start.line;
        let containers = containers_of(node);
        // The lines after `start` that stay in its containers, with their numbers.
        let inside = (start + 1..)
            .zip(&lines[start..])
            .map_while(|(number, line)| {
                after_containers(line, &containers).map(|(indent, text)| (number, indent, text))
            });
        let end = if !cb.fenced {
            // Right under a block quote, mdast leaves out the blank lines after code of one
            // line.
            let after_quote = start > 1
                && after_containers(lines[start - 2], &containers)
                    .is_some_and(|(indent, text)| indent <= 3 && text.starts_with('>'));
            let mut end = start;
            for (number, indent, text) in
                inside.take_while(|&(_, indent, text)| text.is_empty() || indent >= 4)
            {
                let left_out = after_quote && text.is_empty() && end == start;
                if indent >= 4 && !left_out {
                    end = number;
                }
            }
            end
        } else if cb.closed {
            sp.end.line
        } else {
            let end = inside.last().map_or(start, |(number, ..)| number);
            // mdast ends the code after the line break before a new container, on the next
            // line.
            let next = lines.get(end);
            end + usize::from(next.is_some_and(|next| starts_container(next, &containers)))
        };
        out.extend((start..=end.max(start)).map(|line| line as u32 + line_offset));
    }
    out
}

/// A block around a code block that takes the start of each of its lines.
#[derive(Clone, Copy, PartialEq)]
enum Container {
    /// a block quote, which takes `>` and one column of whitespace after it
    Quote,
    /// a list item, which takes this many columns of indent
    Item(usize),
    /// a footnote definition, which takes four columns of indent, or none of a blank line
    Footnote,
}

/// The containers around `node`, outermost first.
fn containers_of<'a>(node: &'a AstNode<'a>) -> Vec<Container> {
    let mut out: Vec<Container> = node
        .ancestors()
        .skip(1)
        .filter_map(|a| match &a.data.borrow().value {
            NodeValue::BlockQuote => Some(Container::Quote),
            NodeValue::Item(item) => Some(Container::Item(item.marker_offset + item.padding)),
            // A task item keeps no indent of its own; its list has the first item's.
            NodeValue::TaskItem(_) => match a.parent()?.data.borrow().value {
                NodeValue::List(list) => Some(Container::Item(list.marker_offset + list.padding)),
                _ => None,
            },
            NodeValue::FootnoteDefinition(_) => Some(Container::Footnote),
            _ => None,
        })
        .collect();
    out.reverse();
    out
}

/// `line` past the containers it continues: the columns of indent left, the text after
/// them, and how many of `containers` it continues.
fn split_containers<'l>(line: &'l str, containers: &[Container]) -> (usize, &'l str, usize) {
    // `text` starts at column `col`; the containers so far took the columns up to `base`.
    let skip_space = |text: &'l str, mut col: usize| {
        let rest = text.trim_start_matches([' ', '\t']);
        for byte in text[..text.len() - rest.len()].bytes() {
            col += if byte == b'\t' { 4 - col % 4 } else { 1 };
        }
        (rest, col)
    };
    let (mut text, mut col) = skip_space(line, 0);
    let (mut base, mut matched) = (0, 0);
    for container in containers {
        match *container {
            Container::Quote => {
                let Some(after) = text.strip_prefix('>').filter(|_| col <= base + 3) else {
                    break;
                };
                base = col + 1 + usize::from(after.starts_with([' ', '\t']));
                (text, col) = skip_space(after, col + 1);
            }
            // A blank line continues an item or a footnote definition whatever its indent.
            Container::Footnote if text.is_empty() => {}
            Container::Item(columns) if text.is_empty() || col >= base + columns => {
                base += columns;
            }
            Container::Footnote if col >= base + 4 => base += 4,
            Container::Item(_) | Container::Footnote => break,
        }
        matched += 1;
    }
    (col.saturating_sub(base), text, matched)
}

/// The indent and text of `line` inside `containers`, or `None` when it leaves one.
fn after_containers<'l>(line: &'l str, containers: &[Container]) -> Option<(usize, &'l str)> {
    let (indent, text, matched) = split_containers(line, containers);
    (matched == containers.len()).then_some((indent, text))
}

/// Whether `line`, past the `containers` it continues, starts a list item (`-`, `+`, `*`,
/// or up to nine digits and `.` or `)`, then whitespace or the line's end), a block quote
/// (`>`) or a footnote definition (`[^label]:`). A thematic break such as `* * *` is not a
/// list item: CommonMark reads it first.
fn starts_container(line: &str, containers: &[Container]) -> bool {
    let (indent, rest, _) = split_containers(line, containers);
    if indent > 3 {
        return false;
    }
    if rest.starts_with('>') || starts_footnote_definition(rest) {
        return true;
    }
    if is_thematic_break(rest) {
        return false;
    }
    let after_marker = match rest.strip_prefix(['-', '+', '*']) {
        Some(after) => after,
        None => {
            let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
            match rest[digits..].strip_prefix(['.', ')']) {
                Some(after) if (1..=9).contains(&digits) => after,
                _ => return false,
            }
        }
    };
    after_marker.is_empty() || after_marker.starts_with([' ', '\t', '\r'])
}

/// Whether `rest`, a line with its indent removed, starts a footnote definition: `[^`, a
/// label with no whitespace or bare bracket, then `]:`.
fn starts_footnote_definition(rest: &str) -> bool {
    let Some(label) = rest.strip_prefix("[^") else {
        return false;
    };
    let mut escaped = false;
    for (i, c) in label.char_indices() {
        match c {
            _ if c.is_ascii_whitespace() => return false,
            '[' | ']' if escaped => escaped = false,
            '[' => return false,
            ']' => return i > 0 && label[i + 1..].starts_with(':'),
            _ => escaped = c == '\\' && !escaped,
        }
    }
    false
}

/// Whether `rest`, a line with its indent removed, is a thematic break: three or more of
/// one of `*`, `-` or `_`, with only spaces or tabs between and after them.
fn is_thematic_break(rest: &str) -> bool {
    let rest = rest.trim_end_matches(['\r', '\n']);
    let Some(mark) = rest.chars().next().filter(|c| matches!(c, '*' | '-' | '_')) else {
        return false;
    };
    rest.chars().all(|c| c == mark || c == ' ' || c == '\t')
        && rest.chars().filter(|&c| c == mark).count() >= 3
}

// ── comrak projection ────────────────────────────────────────────────────────────────

fn gfm_options() -> Options<'static> {
    let mut options = Options::default();
    options.extension.table = true;
    options.extension.tasklist = true;
    options.extension.strikethrough = true;
    options.extension.autolink = true;
    options.extension.footnotes = true;
    // Keep each footnote definition where it is written, as mdast does, instead of
    // moving it to the end of the document.
    options.parse.leave_footnote_definitions = true;
    options
}

/// What the projection needs besides the node: the line shift for positions,
/// the body's lines, and where each line starts, for byte ranges.
struct Cx<'s> {
    /// lines before the body, added to every sourcepos line
    off: u32,
    /// the parsed text
    body: &'s str,
    /// the body's lines (terminators stripped)
    lines: Vec<&'s str>,
    /// the byte offset of each line's start in the parsed text
    starts: Vec<usize>,
    /// bytes in front of the parsed text in `DocTree::body` (a skipped BOM)
    base: usize,
    /// the parsed text's length
    len: usize,
}

impl<'s> Cx<'s> {
    fn new(body: &'s str, off: u32, base: usize) -> Self {
        let mut starts = vec![0];
        starts.extend(body.match_indices('\n').map(|(i, _)| i + 1));
        Cx {
            off,
            body,
            lines: body.lines().collect(),
            starts,
            base,
            len: body.len(),
        }
    }

    /// A body line by its 1-based number, `""` past the end.
    fn line(&self, line: usize) -> &'s str {
        self.lines.get(line.wrapping_sub(1)).copied().unwrap_or("")
    }

    /// The byte offset of a 1-based (line, column) point, with `column` 0
    /// meaning the line's start.
    fn offset(&self, line: usize, column: usize) -> usize {
        let start = self
            .starts
            .get(line.saturating_sub(1))
            .copied()
            .unwrap_or(self.len);
        self.boundary(start + column.saturating_sub(1))
    }

    /// `at`, or the next character boundary in the parsed text. comrak can end a node inside
    /// a multibyte character, as after indented code at the end of a list item.
    fn boundary(&self, at: usize) -> usize {
        (at..self.len)
            .find(|&i| self.body.is_char_boundary(i))
            .unwrap_or(self.len)
    }

    /// A node's bytes in `DocTree::body`: from its first byte to one past its
    /// last.
    fn range_of<'a>(&self, node: &'a AstNode<'a>) -> Range<usize> {
        let sp = node.data.borrow().sourcepos;
        let start = self.offset(sp.start.line, sp.start.column);
        let end = self
            .boundary(self.offset(sp.end.line, sp.end.column) + 1)
            .max(start);
        self.base + start..self.base + end
    }
}

/// A node's start point as a `SourcePos` (1-based line + col), shifted to document lines.
fn pos_of<'a>(node: &'a AstNode<'a>, off: u32) -> SourcePos {
    let sp = node.data.borrow().sourcepos;
    SourcePos::at(sp.start.line as u32 + off, sp.start.column as u32)
}

/// The lines of a paragraph or setext heading that comrak leaves out when it counts the lines
/// of its inline nodes.
#[derive(Debug, Clone, Copy, Default)]
struct Uncounted {
    /// the link reference definitions above the text: comrak takes them out of it but leaves
    /// the node's start, which it counts from, on the first of them
    definitions: usize,
    /// the line breaks between the parentheses of its links and images
    in_links: usize,
}

fn uncounted_lines<'a>(node: &'a AstNode<'a>, cx: &Cx) -> Uncounted {
    let data = node.data.borrow();
    let sp = data.sourcepos;
    let last_text_line = match &data.value {
        NodeValue::Heading(h) if h.setext => sp.end.line.saturating_sub(1),
        _ => sp.end.line,
    };
    let uncounted = node.last_child().map_or(0, |last| {
        last_text_line.saturating_sub(last.data.borrow().sourcepos.end.line)
    });
    if uncounted == 0 {
        return Uncounted::default();
    }
    let definitions = definition_lines(node, last_text_line, cx).min(uncounted);
    Uncounted {
        definitions,
        in_links: uncounted - definitions,
    }
}

/// [`Uncounted::definitions`] of a node whose text ends on `last_line`, by a second look at
/// its lines in which no link can hide a line break: comrak's count is then short by the
/// definitions alone.
fn definition_lines<'a>(node: &'a AstNode<'a>, last_line: usize, cx: &Cx) -> usize {
    let sp = node.data.borrow().sourcepos;
    let quotes = quotes_around(node);
    let mut start = cx.offset(sp.start.line, sp.start.column);
    if node.previous_sibling().is_none()
        && let Some(item) = node.parent()
        && let NodeValue::TaskItem(task) = &item.data.borrow().value
    {
        // comrak reads no definition in the text after a checkbox.
        if after_checkbox(task, cx).is_some() {
            return 0;
        }
        // It gives a checkbox under a definition, and the paragraph, a place in the definition.
        let marker = item.data.borrow().sourcepos.start;
        let marker = &cx.body[cx.offset(marker.line, marker.column)..];
        let text = marker
            .trim_start_matches(|c: char| c.is_ascii_digit())
            .trim_start_matches(['-', '*', '+', '.', ')'])
            .trim_start_matches([' ', '\t']);
        // A marker alone on its line has its text on the next one.
        let text = match text.trim_start_matches('\r').strip_prefix('\n') {
            Some(next_line) => continued_text(next_line, quotes),
            None => text,
        };
        start = cx.len - text.len();
    }
    // Nor does it take a definition out of a paragraph right above a table.
    if node.next_sibling().is_some_and(|next| {
        let next = next.data.borrow();
        matches!(next.value, NodeValue::Table(_)) && next.sourcepos.start.line == last_line + 1
    }) {
        return 0;
    }
    if cx.body.as_bytes().get(start) != Some(&b'[') {
        return 0;
    }
    let mut text = cx.body[start..].lines().next().unwrap_or("").to_string();
    for n in sp.start.line + 1..=last_line {
        text.push_str("\n    "); // indented, so that no line starts a block
        text.push_str(continued_text(cx.line(n), quotes));
    }
    if !text.contains("]:") {
        return 0;
    }
    let text = text.replace("](", "]-(").replace("][", "]-[");
    let arena = Arena::new();
    let root = comrak::parse_document(&arena, &text, &gfm_options());
    let end = root
        .first_child()
        .and_then(|p| p.last_child())
        .map(|last| last.data.borrow().sourcepos.end.line);
    end.map_or(0, |end| text.lines().count().saturating_sub(end))
}

/// How many block quotes a node is in.
fn quotes_around<'a>(node: &'a AstNode<'a>) -> usize {
    node.ancestors()
        .filter(|a| matches!(a.data.borrow().value, NodeValue::BlockQuote))
        .count()
}

/// The text on a line of a paragraph after its first: the line without its indentation and
/// the markers of the `quotes` quotes it is in.
fn continued_text(line: &str, quotes: usize) -> &str {
    let mut text = line.trim_start_matches([' ', '\t']);
    for _ in 0..quotes {
        let Some(rest) = text.strip_prefix('>') else {
            break;
        };
        text = rest.trim_start_matches([' ', '\t']);
    }
    text
}

/// Where the text of a paragraph starts, past any link reference definitions
/// above it: its position and its byte offset in the parsed text.
fn text_start<'a>(node: &'a AstNode<'a>, cx: &Cx) -> (SourcePos, usize) {
    let sp = node.data.borrow().sourcepos;
    let skipped = uncounted_lines(node, cx).definitions;
    if skipped == 0 {
        return (
            pos_of(node, cx.off),
            cx.offset(sp.start.line, sp.start.column),
        );
    }
    let line = sp.start.line + skipped;
    let source = cx.line(line);
    let column = source.len() - continued_text(source, quotes_around(node)).len() + 1;
    (
        SourcePos::at(line as u32 + cx.off, column as u32),
        cx.offset(line, column),
    )
}

/// Flattened inline text that knows which document line each part of it comes from.
#[derive(Debug, Default)]
struct FlatText {
    text: String,
    marks: LineMarks,
    /// the line of the end of `text`, by `marks`
    line: u32,
    /// the lines to add to comrak's at this point of the paragraph or heading being added
    skipped: usize,
}

/// The document lines of a flattened text, as `(byte offset, line)` in ascending order: the
/// text from the offset on starts on that line, and each line break after it moves on one
/// line. A new mark is needed only where that count is wrong, such as after a hard break,
/// which flattens to a space.
pub(crate) type LineMarks = Vec<(usize, u32)>;

impl FlatText {
    /// Add text whose first character is on document line `line`.
    fn push(&mut self, text: &str, line: u32) {
        if self.line != line || self.marks.is_empty() {
            self.marks.push((self.text.len(), line));
            self.line = line;
        }
        self.join(text);
    }

    /// Add text that has no line of its own: a line break, or a joining space.
    fn join(&mut self, text: &str) {
        self.text.push_str(text);
        self.line += text.bytes().filter(|&b| b == b'\n').count() as u32;
    }

    /// The text trimmed, with its marks.
    fn trimmed(self) -> (String, LineMarks) {
        let cut = self.text.len() - js::trim_start(&self.text).len();
        let text = js::trim(&self.text).to_string();
        let in_text = self.marks.partition_point(|&(at, _)| at <= cut);
        let mut marks = LineMarks::new();
        if let Some(&(at, line)) = self.marks[..in_text].last() {
            // The mark that the text starts under, moved on by the line breaks cut off.
            let breaks = self.text[at..cut].bytes().filter(|&b| b == b'\n').count() as u32;
            marks.push((0, line + breaks));
        }
        let rest = self.marks[in_text..].iter();
        marks.extend(
            rest.map(|&(at, line)| (at - cut, line))
                .take_while(|&(at, _)| at < text.len()),
        );
        (text, marks)
    }
}

/// Flatten an inline subtree to plain text, matching the TS `flattenInline`: text and
/// inline code contribute their value, a soft break stays a newline (remark keeps it
/// inside the text node), a hard break becomes a space, raw inline HTML passes through,
/// an image contributes nothing (mdast images carry `alt` out-of-band), and every other
/// container contributes its children's text.
fn flatten_children<'a>(node: &'a AstNode<'a>, para: &Para<'a>, cx: &Cx, out: &mut FlatText) {
    for n in node.children() {
        let data = n.data.borrow();
        let sp = data.sourcepos;
        let line = sp.start.line + out.skipped;
        let at = line as u32 + cx.off;
        match &data.value {
            // A line break in a text node is a character reference, not the end of a line.
            NodeValue::Text(t) => t.split_inclusive('\n').for_each(|part| out.push(part, at)),
            NodeValue::Code(c) => {
                let lines = line..=sp.end.line + out.skipped;
                out.push(&code_text(c, lines, para.node, cx), at);
            }
            NodeValue::SoftBreak => out.push("\n", at),
            NodeValue::LineBreak => out.join(" "),
            NodeValue::HtmlInline(h) => out.push(h, at),
            NodeValue::Image(_) => {} // remark flattens an image to nothing
            _ => flatten_children(n, para, cx, out),
        }
        if para.broken_link.is_some_and(|link| link.same_node(n)) {
            out.skipped += para.uncounted.in_links;
        }
    }
}

/// A paragraph or heading while it is flattened.
struct Para<'a> {
    node: &'a AstNode<'a>,
    uncounted: Uncounted,
    /// The link or image with the [`Uncounted::in_links`], when the paragraph has only one.
    /// comrak does not say which of several it is, so after them the text keeps comrak's line,
    /// which is too low a number by those line breaks.
    broken_link: Option<&'a AstNode<'a>>,
}

/// Add the text of a paragraph, heading or table cell.
fn flatten_inline<'a>(node: &'a AstNode<'a>, cx: &Cx, out: &mut FlatText) {
    if let Some(Checkbox { line, text, .. }) = glued_checkbox(node, cx) {
        out.push(&text, line);
    }
    let uncounted = uncounted_lines(node, cx);
    out.skipped = uncounted.definitions;
    let broken_link = if uncounted.in_links > 0 {
        let is_link = |n: &&'a AstNode<'a>| {
            matches!(
                n.data.borrow().value,
                NodeValue::Link(_) | NodeValue::Image(_)
            )
        };
        let mut links = node.descendants().filter(is_link);
        links.next().filter(|_| links.next().is_none())
    } else {
        None
    };
    let para = Para {
        node,
        uncounted,
        broken_link,
    };
    flatten_children(node, &para, cx, out);
}

/// The text of an inline code node on `lines` (1-based), with each line break in it kept as
/// mdast keeps it: comrak turns one into a space. It is read again from the source, without
/// the indentation of the lines after the first, which mdast keeps. comrak's own text is used
/// if none in the source is the same but for whitespace.
fn code_text<'a, 'c>(
    code: &'c NodeCode,
    lines: RangeInclusive<usize>,
    para: &'a AstNode<'a>,
    cx: &Cx,
) -> Cow<'c, str> {
    if lines.start() == lines.end() {
        return Cow::Borrowed(&code.literal);
    }
    let quotes = quotes_around(para);
    let mut raw = cx.line(*lines.start()).to_string();
    let first_len = raw.len();
    for n in lines.start() + 1..=*lines.end() {
        raw.push('\n');
        raw.push_str(continued_text(cx.line(n), quotes));
    }
    let same = |text: &str| text.split_whitespace().eq(code.literal.split_whitespace());
    let mut from = 0;
    while let Some(run) = backticks(&raw[from..first_len]) {
        let start = from + run.end;
        if run.len() == code.num_backticks {
            let mut end = start;
            let close = std::iter::from_fn(|| {
                let run = backticks(&raw[end..])?;
                let at = end + run.start;
                end += run.end;
                Some((at, run.len()))
            })
            .find(|(_, len)| *len == code.num_backticks);
            if let Some((close, _)) = close {
                let text = &raw[start..close];
                if close > first_len && same(text) {
                    return Cow::Owned(unpadded(text).to_string());
                }
            }
        }
        from = start;
    }
    Cow::Borrowed(&code.literal)
}

/// The text of inline code without the one space or line break dropped from both ends, if
/// both have one and there is more than that.
fn unpadded(text: &str) -> &str {
    const PAD: [char; 2] = [' ', '\n'];
    text.strip_prefix(PAD)
        .and_then(|t| t.strip_suffix(PAD))
        .filter(|_| text.contains(|c| !PAD.contains(&c)))
        .unwrap_or(text)
}

/// The first run of backticks in `text`.
fn backticks(text: &str) -> Option<Range<usize>> {
    let start = text.find('`')?;
    let len = text[start..].bytes().take_while(|&b| b == b'`').count();
    Some(start..start + len)
}

/// The flattened text of a paragraph, heading or table cell, trimmed, with its lines.
fn flatten<'a>(node: &'a AstNode<'a>, cx: &Cx) -> (String, LineMarks) {
    let mut out = FlatText::default();
    flatten_inline(node, cx, &mut out);
    out.trimmed()
}

fn is_paragraph<'a>(node: &&'a AstNode<'a>) -> bool {
    matches!(node.data.borrow().value, NodeValue::Paragraph)
}

/// A list item's text: its paragraphs' flattened prose, joined by a space, trimmed.
fn flatten_list_item<'a>(item: &'a AstNode<'a>, cx: &Cx) -> (String, LineMarks) {
    let mut out = FlatText::default();
    if let Some(Checkbox { line, text, .. }) = plain_checkbox(item, cx).filter(|c| !c.glued) {
        out.push(&text, line);
    }
    for p in item.children().filter(is_paragraph) {
        if !out.marks.is_empty() {
            out.join(" ");
        }
        flatten_inline(p, cx, &mut out);
    }
    out.trimmed()
}

/// The width of `line[..end]`, with a tab advancing to the next multiple of 4 as
/// CommonMark counts it.
fn indent_width(line: &str, end: usize) -> usize {
    line.as_bytes()[..end]
        .iter()
        .fold(0, |w, &b| if b == b'\t' { w + 4 - w % 4 } else { w + 1 })
}

/// `line` without the whitespace that fills its first `width` columns. A tab that
/// reaches past `width` leaves the columns past it as spaces.
fn strip_indent(line: &str, width: usize) -> Cow<'_, str> {
    let bytes = line.as_bytes();
    let (mut used, mut i) = (0, 0);
    while used < width && i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
        used = if bytes[i] == b'\t' {
            used + 4 - used % 4
        } else {
            used + 1
        };
        i += 1;
    }
    let pad = used.saturating_sub(width);
    if pad == 0 {
        return Cow::Borrowed(&line[i..]);
    }
    let mut out = String::with_capacity(pad + line.len() - i);
    out.extend(std::iter::repeat_n(' ', pad));
    out.push_str(&line[i..]);
    Cow::Owned(out)
}

/// A list item's source after its marker and task checkbox (see [`ListItem::raw`]). The
/// content column follows CommonMark: the marker, then one to four spaces; with five or
/// more, or none before the line ends, the content starts one column past the marker. A
/// checkbox may be on the line after the marker.
fn list_item_raw<'a>(item: &'a AstNode<'a>, task: bool, cx: &Cx) -> String {
    let sp = item.data.borrow().sourcepos;
    let start = cx.offset(sp.start.line, sp.start.column);
    let end = (cx.range_of(item).end - cx.base).max(start);
    let first_idx = sp.start.line.saturating_sub(1);
    let first_line = cx.lines.get(first_idx).copied().unwrap_or("");
    let line_start = cx
        .starts
        .get(first_idx)
        .copied()
        .unwrap_or(cx.len)
        .min(start);
    let bytes = first_line.as_bytes();

    let mut i = start - line_start;
    while bytes.get(i).is_some_and(u8::is_ascii_digit) {
        i += 1;
    }
    i += 1; // the bullet, or the delimiter after the number
    let marker_end = i.min(bytes.len());
    i = marker_end;
    while matches!(bytes.get(i), Some(b' ' | b'\t')) {
        i += 1;
    }
    let gap = indent_width(first_line, i) - indent_width(first_line, marker_end);
    let blank_start = i >= bytes.len();
    let width = indent_width(first_line, marker_end) + if blank_start || gap > 4 { 1 } else { gap };
    if blank_start {
        i = marker_end;
    } else if gap > 4 {
        i = marker_end + 1;
    }

    let mut lines = vec![Cow::Borrowed(&first_line[i..])];
    lines.extend(
        (first_idx + 1..cx.lines.len())
            .take_while(|&k| cx.starts[k] < end)
            .map(|k| {
                let line = cx.lines[k];
                strip_indent(&line[..line.len().min(end - cx.starts[k])], width)
            }),
    );
    let drop_empty_first = |lines: &mut Vec<Cow<str>>| {
        if lines.first().is_some_and(|l| l.is_empty()) {
            lines.remove(0);
        }
    };
    if task && lines[0].trim().is_empty() {
        lines[0] = Cow::Borrowed("");
    }
    drop_empty_first(&mut lines);
    if task && let Some(first) = lines.first_mut() {
        if let Some(rest) = without_checkbox(first) {
            *first = Cow::Owned(rest.to_string());
        }
        drop_empty_first(&mut lines);
    }
    while lines.last().is_some_and(|l| l.trim().is_empty()) {
        lines.pop();
    }
    lines.join("\n")
}

/// `line` after a task checkbox (`[ ]`, `[x]` or `[X]`) at its start, or `None` without one.
fn without_checkbox(line: &str) -> Option<&str> {
    const BLANK: [char; 2] = [' ', '\t'];
    let line = line.trim_start_matches(BLANK);
    CHECKBOXES
        .iter()
        .find_map(|c| line.strip_prefix(c))
        .map(|rest| rest.trim_start_matches(BLANK))
}

/// The checkbox of an item that comrak reads as a task and GFM does not.
struct Checkbox {
    line: u32,
    /// the box as text, such as `[ ]`
    text: String,
    /// whether text follows it, with no space between
    glued: bool,
}

/// What follows a task's checkbox on its line, or `None` when the checkbox is not where comrak
/// has it, as under a link reference definition.
fn after_checkbox<'s>(task: &NodeTaskItem, cx: &Cx<'s>) -> Option<&'s str> {
    let LineColumn { line, column } = task.symbol_sourcepos.start;
    let from_box = cx.line(line).get(column.checked_sub(2)?..)?;
    CHECKBOXES
        .iter()
        .find_map(|c| from_box.strip_prefix(c))
        .filter(|after| !after.starts_with(':')) // `[x]: y` is a definition
}

const CHECKBOXES: [&str; 3] = ["[ ]", "[x]", "[X]"];

/// The [`Checkbox`] of an item that is not a task. In GFM a box needs a space or a line break
/// after it, and then text. Otherwise it is plain text, as in mdast; comrak drops it.
fn plain_checkbox<'a>(item: &'a AstNode<'a>, cx: &Cx) -> Option<Checkbox> {
    let data = item.data.borrow();
    let NodeValue::TaskItem(task) = &data.value else {
        return None;
    };
    let after = after_checkbox(task, cx)?;
    let line = task.symbol_sourcepos.start.line;
    let glued = !(after.is_empty() || after.starts_with([' ', '\t']));
    let has_text = item.first_child().as_ref().is_some_and(|c| {
        let start = c.data.borrow().sourcepos.start.line;
        is_paragraph(c) && start == line
    });
    (glued || !has_text).then(|| Checkbox {
        line: line as u32 + cx.off,
        text: format!("[{}]", task.symbol.unwrap_or(' ')),
        glued,
    })
}

/// The checkbox that a paragraph starts with as plain text.
fn glued_checkbox<'a>(para: &'a AstNode<'a>, cx: &Cx) -> Option<Checkbox> {
    let item = para
        .parent()
        .filter(|_| para.previous_sibling().is_none())?;
    plain_checkbox(item, cx).filter(|c| c.glued)
}

/// True when the last node of the inline content is plain text. Only such a paragraph or list
/// item can end in a `^block-id`: flattening drops the backticks and link brackets, so a
/// `^id` at the end of inline code (`` `git log ^main` ``) or link text would otherwise read
/// as an anchor and be cut from the text.
fn ends_in_text<'a>(node: &'a AstNode<'a>) -> bool {
    node.last_child()
        .is_some_and(|c| matches!(c.data.borrow().value, NodeValue::Text(_)))
}

/// A [`ListItem`] for a list item node, with the items of the lists nested directly in it.
fn project_list_item<'a>(li: &'a AstNode<'a>, cx: &Cx) -> ListItem {
    let checked = match &li.data.borrow().value {
        NodeValue::TaskItem(t) if plain_checkbox(li, cx).is_none() => Some(t.symbol.is_some()),
        _ => None,
    };
    let items = li
        .children()
        .filter(|c| matches!(c.data.borrow().value, NodeValue::List(_)))
        .flat_map(|list| list.children().map(|nested| project_list_item(nested, cx)))
        .collect();
    ListItem {
        text: flatten_list_item(li, cx).0,
        raw: list_item_raw(li, checked.is_some(), cx),
        checked,
        items,
        pos: pos_of(li, cx.off),
    }
}

fn project_list<'a>(node: &'a AstNode<'a>, cx: &Cx) -> BlockNode {
    let (ordered, marker) = match &node.data.borrow().value {
        NodeValue::List(l) if l.list_type == ListType::Ordered => (
            true,
            match l.delimiter {
                ListDelimType::Paren => ListMarker::Paren,
                ListDelimType::Period => ListMarker::Period,
            },
        ),
        NodeValue::List(l) => (
            false,
            match l.bullet_char {
                b'*' => ListMarker::Star,
                b'+' => ListMarker::Plus,
                _ => ListMarker::Dash,
            },
        ),
        _ => (false, ListMarker::Dash),
    };
    BlockNode::List {
        ordered,
        marker,
        items: node
            .children()
            .map(|li| project_list_item(li, cx))
            .collect(),
        anchor: None,
        pos: pos_of(node, cx.off),
        range: cx.range_of(node),
    }
}

/// The text of every paragraph under `node`, at any depth (in nested quotes and list
/// items too), each with the document line it starts on. A paragraph with no text, such
/// as one holding only an image, is left out.
fn paragraph_texts<'a>(node: &'a AstNode<'a>, cx: &Cx) -> Vec<(u32, String)> {
    paragraph_lines(node, cx)
        .into_iter()
        .map(|(line, text, _)| (line, text))
        .collect()
}

/// [`paragraph_texts`], each with its lines.
fn paragraph_lines<'a>(node: &'a AstNode<'a>, cx: &Cx) -> Vec<(u32, String, LineMarks)> {
    node.descendants()
        .skip(1)
        .filter_map(|n| {
            if !is_paragraph(&n) {
                let c = plain_checkbox(n, cx).filter(|c| !c.glued)?;
                return Some((c.line, c.text, vec![(0, c.line)]));
            }
            let (text, marks) = flatten(n, cx);
            (!text.is_empty()).then(|| (text_start(n, cx).0.line, text, marks))
        })
        .collect()
}

fn join_texts(paragraphs: &[(u32, String)]) -> String {
    paragraphs
        .iter()
        .map(|(_, t)| t.as_str())
        .collect::<Vec<_>>()
        .join(" ")
}

/// A code or HTML block's `literal` as mdast's `value`: without the final line break that
/// comrak keeps.
fn mdast_value(literal: &str) -> &str {
    literal
        .strip_suffix('\n')
        .map_or(literal, |v| v.strip_suffix('\r').unwrap_or(v))
}

fn project_code<'a>(node: &'a AstNode<'a>, cx: &Cx) -> BlockNode {
    let (lang, value, fenced) = match &node.data.borrow().value {
        NodeValue::CodeBlock(cb) => (
            cb.info.split_whitespace().next().map(str::to_string),
            mdast_value(&cb.literal).to_string(),
            cb.fenced,
        ),
        _ => (None, String::new(), true),
    };
    BlockNode::Code {
        lang,
        value,
        fenced,
        anchor: None,
        pos: pos_of(node, cx.off),
        range: cx.range_of(node),
    }
}

fn project_paragraph<'a>(node: &'a AstNode<'a>, cx: &Cx) -> BlockNode {
    let (pos, start) = text_start(node, cx);
    BlockNode::Paragraph {
        text: flatten(node, cx).0,
        anchor: None,
        pos,
        range: cx.base + start..cx.range_of(node).end,
    }
}

/// Project a table. The header row flattens to `columns`; body rows to `rows`. GFM
/// absorbs an anchor line directly under a table as an extra row. When that last row
/// is a single cell holding only a `^block-id`, it is lifted out as the table's
/// anchor, as the TS projection does. comrak pads short rows with empty cells, so the
/// cell count is read from the row's source line (`lines` are the body's lines).
fn project_table<'a>(node: &'a AstNode<'a>, cx: &Cx) -> BlockNode {
    let mut columns = Vec::new();
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row_pos = Vec::new();
    let mut last_row_line = 0usize;
    for row in node.children() {
        let is_header = matches!(row.data.borrow().value, NodeValue::TableRow(true));
        let cells: Vec<String> = row.children().map(|c| flatten(c, cx).0).collect();
        if is_header && columns.is_empty() {
            columns = cells;
        } else {
            last_row_line = row.data.borrow().sourcepos.start.line;
            row_pos.push(pos_of(row, cx.off));
            rows.push(cells);
        }
    }

    let mut anchor = None;
    if !rows.is_empty()
        && let Some(id) = cx
            .lines
            .get(last_row_line.wrapping_sub(1))
            .and_then(|line| single_cell_anchor(line))
    {
        anchor = Some(id.to_string());
        rows.pop();
        row_pos.pop();
    }

    BlockNode::Table {
        columns,
        rows,
        row_pos,
        anchor,
        pos: pos_of(node, cx.off),
        range: cx.range_of(node),
    }
}

/// The `^id` of a table row line that is one cell holding only that anchor
/// (`^id`, `| ^id`, `| ^id |`).
fn single_cell_anchor(line: &str) -> Option<&str> {
    let cell = js::trim(line);
    let cell = cell.strip_prefix('|').unwrap_or(cell);
    let cell = cell.strip_suffix('|').unwrap_or(cell);
    if cell.contains('|') {
        return None;
    }
    is_standalone_anchor(cell)
}

/// Project one root-level node to a block, or `None` for a node of a kind the options
/// in [`gfm_options`] do not produce. The section walker handles headings.
fn project_block<'a>(node: &'a AstNode<'a>, cx: &Cx) -> Option<BlockNode> {
    let value = &node.data.borrow().value;
    match value {
        NodeValue::Paragraph => Some(project_paragraph(node, cx)),
        NodeValue::CodeBlock(_) => Some(project_code(node, cx)),
        NodeValue::List(_) => Some(project_list(node, cx)),
        NodeValue::Table(_) => Some(project_table(node, cx)),
        NodeValue::BlockQuote => {
            let paragraphs = paragraph_texts(node, cx);
            Some(BlockNode::Quote {
                text: join_texts(&paragraphs),
                paragraphs,
                pos: pos_of(node, cx.off),
                range: cx.range_of(node),
            })
        }
        NodeValue::HtmlBlock(h) => Some(BlockNode::Html {
            value: mdast_value(&h.literal).to_string(),
            pos: pos_of(node, cx.off),
            range: cx.range_of(node),
        }),
        NodeValue::ThematicBreak => Some(BlockNode::ThematicBreak {
            pos: pos_of(node, cx.off),
            range: cx.range_of(node),
        }),
        NodeValue::FootnoteDefinition(f) => {
            let paragraphs = paragraph_texts(node, cx);
            Some(BlockNode::FootnoteDefinition {
                label: f.name.clone(),
                text: join_texts(&paragraphs),
                paragraphs,
                pos: pos_of(node, cx.off),
                range: cx.range_of(node),
            })
        }
        _ => None,
    }
}

/// Strip a trailing `^id` off a paragraph or the first list item carrying one, binding it
/// as the block's anchor (Obsidian binds a block id to the block it sits in). `node` is the
/// block's node, read for [`ends_in_text`].
fn bind_trailing_anchor<'a>(block: &mut BlockNode, node: &'a AstNode<'a>) {
    match block {
        BlockNode::Paragraph { text, anchor, .. } => {
            if ends_in_text(node)
                && let Some(t) = extract_trailing_anchor(text)
            {
                *text = t.rest;
                *anchor = Some(t.id);
            }
        }
        BlockNode::List { items, anchor, .. } => {
            for (item, li) in items.iter_mut().zip(node.children()) {
                if li
                    .children()
                    .filter(is_paragraph)
                    .last()
                    .is_some_and(ends_in_text)
                    && let Some(t) = extract_trailing_anchor(&item.text)
                {
                    item.text = t.rest;
                    *anchor = Some(t.id);
                    break;
                }
            }
        }
        _ => {}
    }
}

/// Bind a standalone `^id`: to the section's last block when the node right before the
/// anchor is that block, it is of a leaf kind and it has no anchor; else to the section
/// itself.
fn bind_anchor(sec: &mut SectionNode, id: &str, follows_last_block: bool) {
    let slot = sec
        .blocks
        .last_mut()
        .filter(|_| follows_last_block)
        .and_then(BlockNode::anchor_mut)
        .filter(|a| a.is_none());
    match slot {
        Some(anchor) => *anchor = Some(id.to_string()),
        None => sec.anchors.push(id.to_string()),
    }
}

/// Project one non-heading root node and attach its block to the current section.
/// `follows_last_block` is false when source that comrak keeps no node for (a link
/// reference definition) sits between the section's last block and this node.
fn attach_content_node<'a>(
    sec: &mut SectionNode,
    node: &'a AstNode<'a>,
    follows_last_block: bool,
    cx: &Cx,
) {
    let Some(mut block) = project_block(node, cx) else {
        return;
    };

    // A standalone `^block-id` paragraph is not a block: `bind_anchor` binds its id.
    if let BlockNode::Paragraph { text, .. } = &block
        && ends_in_text(node)
        && let Some(id) = is_standalone_anchor(text)
    {
        // comrak folds the link reference definitions right above the `^id` line into
        // this paragraph, so the block before it is one of them.
        let id = id.to_string();
        let follows_last_block = follows_last_block && uncounted_lines(node, cx).definitions == 0;
        bind_anchor(sec, &id, follows_last_block);
        return;
    }

    bind_trailing_anchor(&mut block, node);
    sec.blocks.push(block);
}

/// Close every open section at `depth` or deeper, attaching each popped section to its
/// parent. The root (the stack's first entry) is never popped.
fn pop_to_depth(stack: &mut Vec<SectionNode>, depth: u8, end: usize) {
    while stack.len() > 1 && stack.last().expect("non-empty stack").depth >= depth {
        let mut done = stack.pop().expect("len > 1");
        done.range.end = end;
        stack.last_mut().expect("root remains").sections.push(done);
    }
}

/// Walk the flat root children, building the nested section tree: the first H1 is the
/// document title (`root.name`), a later H1 is a section of depth 1, and each other
/// heading nests under the nearest open section of smaller depth, keeping its true
/// depth.
fn build_tree<'a>(root: &'a AstNode<'a>, cx: &Cx) -> SectionNode {
    let doc_root = SectionNode::new("", 1, SourcePos::line(0));
    let mut title: Option<String> = None;
    let mut stack: Vec<SectionNode> = vec![doc_root];
    // The body line after the previous root node.
    let mut next_line = 1usize;

    for node in root.children() {
        let sp = node.data.borrow().sourcepos;
        let follows_last_block = cx
            .lines
            .get(next_line.saturating_sub(1)..sp.start.line.saturating_sub(1))
            .is_none_or(|between| between.iter().all(|l| l.trim().is_empty()));
        next_line = next_line.max(sp.end.line + 1);

        let heading = match &node.data.borrow().value {
            NodeValue::Heading(h) => Some(h.level),
            _ => None,
        };
        if let Some(level) = heading {
            let name = flatten(node, cx).0;
            if level == 1 && title.is_none() {
                // The leading H1 is the document title — captured, not a body section.
                title = Some(name);
                continue;
            }
            let start = cx.range_of(node).start;
            pop_to_depth(&mut stack, level, start);
            let mut section = SectionNode::new(name, level, pos_of(node, cx.off));
            section.range = start..start;
            stack.push(section);
            continue;
        }
        attach_content_node(
            stack.last_mut().expect("non-empty stack"),
            node,
            follows_last_block,
            cx,
        );
    }

    let end = cx.base + cx.len;
    pop_to_depth(&mut stack, 1, end); // close every open section back into the root
    let mut doc_root = stack.pop().expect("root");
    doc_root.range = 0..end;
    doc_root.name = title.unwrap_or_default();
    doc_root
}

/// Which document lines the text of a source's blocks comes from, for a check that has to
/// place a match inside a text. Each entry is a paragraph (one in a quote or footnote
/// definition too) or a top-level list item, by the line of its position in the tree: the
/// text the tree holds, before any trailing anchor is cut from it, and its lines.
///
/// The tree's types have no room for this, so it is read from the source again.
pub(crate) fn text_lines(source: &str) -> HashMap<u32, (String, LineMarks)> {
    let split = split_frontmatter(source);
    let mut out = HashMap::new();
    with_body(source, &split, |root, cx| {
        for node in root.children() {
            match &node.data.borrow().value {
                NodeValue::Paragraph => {
                    out.insert(text_start(node, cx).0.line, flatten(node, cx));
                }
                NodeValue::List(_) => out.extend(
                    node.children()
                        .map(|li| (pos_of(li, cx.off).line, flatten_list_item(li, cx))),
                ),
                NodeValue::BlockQuote | NodeValue::FootnoteDefinition(_) => out.extend(
                    paragraph_lines(node, cx)
                        .into_iter()
                        .map(|(line, text, marks)| (line, (text, marks))),
                ),
                _ => {}
            }
        }
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── Contract first: a small document and its exact projection ───────────────────

    #[test]
    fn one_section_one_paragraph() {
        let tree = parse_document("## Overview\n\nPlain prose.\n");
        assert!(tree.frontmatter.is_none());
        assert_eq!(tree.root.name, "");
        assert_eq!(tree.root.sections.len(), 1);
        let sec = &tree.root.sections[0];
        assert_eq!(sec.name, "Overview");
        assert_eq!(sec.depth, 2);
        assert_eq!(sec.pos, SourcePos::at(1, 1));
        assert_eq!(
            sec.blocks,
            vec![BlockNode::Paragraph {
                text: "Plain prose.".into(),
                anchor: None,
                pos: SourcePos::at(3, 1),
                range: 13..25,
            }]
        );
        assert_eq!(sec.range, 0..26);
        assert_eq!(tree.root.range, 0..26);
    }

    #[test]
    fn leading_h1_is_the_title_not_a_section() {
        let tree = parse_document("# Widget notes\n\n## Background\n\nWidgets are small.");
        assert_eq!(tree.root.name, "Widget notes");
        assert_eq!(tree.root.sections.len(), 1);
        assert_eq!(tree.root.sections[0].name, "Background");
        assert_eq!(tree.root.sections[0].pos.line, 3);
    }

    #[test]
    fn source_keeps_the_frontmatter_body_does_not() {
        let text = "---\ntitle: x\n---\n## A\n\nprose\n";
        let tree = parse_document(text);
        assert_eq!(tree.source, text);
        assert_eq!(tree.body, "## A\n\nprose\n");
        let line = tree.root.sections[0].pos.line as usize;
        assert_eq!(tree.source.lines().nth(line - 1), Some("## A"));
    }

    // ── Frontmatter split (mirrors the TS splitFrontmatter cases) ───────────────────

    #[test]
    fn frontmatter_splits_raw_and_verbatim_body() {
        let s = split_frontmatter("---\na: 1\n---\nbody\n");
        assert_eq!(s.raw.as_deref(), Some("a: 1"));
        assert_eq!(s.body, "body\n");
    }

    #[test]
    fn unclosed_fence_is_not_frontmatter() {
        let s = split_frontmatter("---\na: 1\nbody\n");
        assert_eq!(s.raw, None);
        assert_eq!(s.body, "---\na: 1\nbody\n");
    }

    #[test]
    fn fence_must_be_exactly_three_dashes_at_column_one() {
        assert_eq!(split_frontmatter("----\na: 1\n----\nbody\n").raw, None);
        assert_eq!(split_frontmatter(" ---\na: 1\n---\nbody\n").raw, None);
        assert_eq!(split_frontmatter("\n---\na: 1\n---\nbody\n").raw, None);
        // trailing whitespace on a fence line is tolerated (micromark behavior)
        assert_eq!(
            split_frontmatter("--- \na: 1\n--- \nbody\n").raw.as_deref(),
            Some("a: 1")
        );
    }

    #[test]
    fn empty_frontmatter_and_eof_closing_fence() {
        let s = split_frontmatter("---\n---\nbody\n");
        assert_eq!(s.raw.as_deref(), Some(""));
        assert_eq!(s.body, "body\n");
        let s = split_frontmatter("---\na: 1\n---");
        assert_eq!(s.raw.as_deref(), Some("a: 1"));
        assert_eq!(s.body, "");
    }

    #[test]
    fn crlf_frontmatter_keeps_inner_line_endings_and_strips_the_fence_terminator() {
        let s = split_frontmatter("---\r\na: 1\r\nb: 2\r\n---\r\nbody\r\n");
        assert_eq!(s.raw.as_deref(), Some("a: 1\r\nb: 2"));
        assert_eq!(s.body, "body\r\n");
    }

    #[test]
    fn dots_do_not_close_a_frontmatter_block() {
        assert_eq!(split_frontmatter("---\na: 1\n...\nbody\n").raw, None);
    }

    // ── Absolute line accounting with frontmatter (parity with remark) ──────────────

    // The 08a fixture shape: frontmatter lines 1-5, H1 line 7, ## Summary line 9 —
    // the TS engine reports absolute document lines; so do we.
    #[test]
    fn body_positions_are_absolute_document_lines() {
        let src = "---\nid: D-0099\nstatus: open/draft\ntitle: Adopt the widget protocol\n---\n\n# Adopt the widget protocol\n\n## Summary\n\nWe will adopt the widget protocol across all services.";
        let tree = parse_document(src);
        let fm = tree.frontmatter.as_ref().expect("frontmatter present");
        assert_eq!(
            fm.raw,
            "id: D-0099\nstatus: open/draft\ntitle: Adopt the widget protocol"
        );
        assert_eq!(fm.pos, SourcePos::at(1, 1));
        assert_eq!(tree.root.name, "Adopt the widget protocol");
        let sec = &tree.root.sections[0];
        assert_eq!(sec.name, "Summary");
        assert_eq!(sec.pos, SourcePos::at(9, 1));
        assert_eq!(sec.blocks[0].pos(), SourcePos::at(11, 1));
    }

    // ── Blocks: table / list / code line accounting (parity with remark) ────────────

    #[test]
    fn table_columns_rows_and_row_lines() {
        let src = "## Decision\n\n| # | Component | Resolution |\n| - | --------- | ---------- |\n| 1 | engine    | markdown-contract |";
        let tree = parse_document(src);
        let BlockNode::Table {
            columns,
            rows,
            row_pos,
            anchor,
            pos,
            ..
        } = &tree.root.sections[0].blocks[0]
        else {
            panic!("expected a table");
        };
        assert_eq!(columns, &["#", "Component", "Resolution"]);
        assert_eq!(
            rows,
            &[vec![
                "1".to_string(),
                "engine".into(),
                "markdown-contract".into()
            ]]
        );
        assert_eq!(pos.line, 3);
        assert_eq!(row_pos[0].line, 5); // body row, delimiter line skipped — remark parity
        assert_eq!(*anchor, None);
    }

    #[test]
    fn task_list_items_carry_checked_state_and_lines() {
        let src = "## Acceptance criteria\n\n- [ ] first thing\n- [x] second thing\n- plain item\n";
        let tree = parse_document(src);
        let BlockNode::List { ordered, items, .. } = &tree.root.sections[0].blocks[0] else {
            panic!("expected a list");
        };
        assert!(!ordered);
        assert_eq!(
            items
                .iter()
                .map(|i| (i.text.as_str(), i.checked, i.pos.line))
                .collect::<Vec<_>>(),
            vec![
                ("first thing", Some(false), 3),
                ("second thing", Some(true), 4),
                ("plain item", None, 5)
            ]
        );
    }

    #[test]
    fn fenced_code_is_opaque_and_keeps_its_lang() {
        let src = "## Example\n\n```ts\nconst x = 1;\n## not a heading\n```\n";
        let tree = parse_document(src);
        let sec = &tree.root.sections[0];
        assert_eq!(sec.sections.len(), 0); // the ## inside the fence is verbatim
        let BlockNode::Code {
            lang,
            value,
            fenced,
            pos,
            ..
        } = &sec.blocks[0]
        else {
            panic!("expected code");
        };
        assert_eq!(lang.as_deref(), Some("ts"));
        // As mdast does, the value drops the newline before the closing fence.
        assert_eq!(value, "const x = 1;\n## not a heading");
        assert!(fenced);
        assert_eq!(pos.line, 3);
    }

    #[test]
    fn indented_code_is_not_fenced() {
        let tree = parse_document(
            "## Example

    let x = 1;
",
        );
        let BlockNode::Code { fenced, pos, .. } = &tree.root.sections[0].blocks[0] else {
            panic!("expected code");
        };
        assert!(!fenced);
        assert_eq!(pos.line, 3);
    }

    // The first H1 is the title. A second H1 is a section of its own, and the H2s after
    // it are its children, as in the TS projection.
    #[test]
    fn a_second_h1_starts_a_new_top_level_section() {
        let tree = parse_document("# T1\n\n## A\n\n# T2\n\n## B\n");
        let names: Vec<_> = tree.root.sections.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, vec!["A", "T2"]);
        assert_eq!(tree.root.sections[1].sections[0].name, "B");
    }

    // A leading byte-order mark is not content: frontmatter still opens on line 1.
    #[test]
    fn a_leading_bom_is_skipped() {
        let tree = parse_document("\u{FEFF}---\nstatus: open\n---\n\n## A\n");
        let fm = tree.frontmatter.as_ref().expect("frontmatter");
        assert_eq!(fm.data, Some(serde_json::json!({"status": "open"})));
        assert_eq!(tree.root.sections[0].name, "A");
        assert_eq!(tree.root.sections[0].pos.line, 5);
    }

    // Only a row that is a lone `^id` in the source is lifted as the anchor. comrak pads
    // `| ^x |` and `| ^x | |` to the same cells, so only the source line tells them apart.
    #[test]
    fn a_two_cell_row_with_an_anchor_is_a_data_row() {
        let table = |last: &str| {
            let src = format!("## T\n\n| A | B |\n| - | - |\n| 1 | 2 |\n{last}\n");
            let tree = parse_document(&src);
            let BlockNode::Table { rows, anchor, .. } = &tree.root.sections[0].blocks[0] else {
                panic!("expected a table");
            };
            (rows.len(), anchor.clone())
        };
        assert_eq!(table("| ^x | |"), (2, None));
        assert_eq!(table("| ^x |"), (1, Some("x".to_string())));
    }

    // ── Anchors ──────────────────────────────────────────────────────────────────────

    #[test]
    fn paragraph_trailing_anchor_line_binds_to_the_paragraph() {
        let src = "## Summary\n\nProse line one.\n^summary\n";
        let tree = parse_document(src);
        let block = &tree.root.sections[0].blocks[0];
        assert_eq!(block.anchor(), Some("summary"));
        let BlockNode::Paragraph { text, .. } = block else {
            panic!()
        };
        assert_eq!(text, "Prose line one.");
    }

    #[test]
    fn an_anchor_at_the_end_of_code_or_a_link_is_text() {
        for src in [
            "run `git log ^main`",
            "`^main`",
            "- a `^main`",
            "see [x ^main](u)",
        ] {
            let tree = parse_document(&format!("## S\n\n{src}\n"));
            let block = &tree.root.sections[0].blocks[0];
            assert_eq!(block.anchor(), None, "{src}");
            let text = match block {
                BlockNode::Paragraph { text, .. } => text,
                BlockNode::List { items, .. } => &items[0].text,
                other => panic!("{other:?}"),
            };
            assert!(text.ends_with("^main"), "{src}: {text}");
        }
        // The first item whose text ends in a plain `^id` still has it.
        let tree = parse_document("- a `^x`\n- b ^y\n");
        assert_eq!(tree.root.blocks[0].anchor(), Some("y"));
    }

    #[test]
    fn standalone_anchor_paragraph_binds_to_the_preceding_block() {
        let src = "## Decision\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n^components\n";
        let tree = parse_document(src);
        assert_eq!(tree.root.sections[0].blocks[0].anchor(), Some("components"));
        // Also when it is on two lines, which a link reference definition above it would be.
        let tree = parse_document("a\n\n![i](u\n'title')^id\n");
        assert_eq!(tree.root.blocks[0].anchor(), Some("id"));
    }

    #[test]
    fn table_absorbed_anchor_row_is_lifted_out() {
        // No blank line: GFM absorbs the `^id` line as a table row; the projection
        // lifts it back out as the table's anchor (15a fixture shape).
        let src = "## Decision\n\n| # | Component | Resolution |\n| - | --------- | ---------- |\n| 1 | Projection | mdast → DocTree |\n^components\n";
        let tree = parse_document(src);
        let BlockNode::Table { rows, anchor, .. } = &tree.root.sections[0].blocks[0] else {
            panic!("expected a table");
        };
        assert_eq!(anchor.as_deref(), Some("components"));
        assert_eq!(rows.len(), 1); // the anchor row is not a data row
    }

    #[test]
    fn standalone_anchor_with_no_block_is_section_level() {
        let src = "## Summary\n\n^orphan\n";
        let tree = parse_document(src);
        assert_eq!(tree.root.sections[0].anchors, vec!["orphan".to_string()]);
        assert!(tree.root.sections[0].blocks.is_empty());
    }

    // ── Nesting: depth preserved, nearest-ancestor attach, no hoisting ──────────────

    #[test]
    fn skipped_level_attaches_to_nearest_ancestor_with_true_depth() {
        let src = "## Decision\n\nProse.\n\n#### Components\n\nDeep.\n";
        let tree = parse_document(src);
        let decision = &tree.root.sections[0];
        assert_eq!(decision.sections.len(), 1);
        assert_eq!(decision.sections[0].depth, 4); // TRUE depth, no synthesized H3
        assert_eq!(decision.sections[0].pos.line, 5);
    }

    #[test]
    fn blockquote_content_is_not_hoisted() {
        let src = "## Notes\n\n> | A |\n> | - |\n> | 1 |\n";
        let tree = parse_document(src);
        let kinds: Vec<_> = tree.root.sections[0]
            .blocks
            .iter()
            .map(BlockNode::kind_name)
            .collect();
        assert_eq!(kinds, vec!["quote"]); // the table stays inside the quote
    }

    // ── Blocks no leaf can name ──────────────────────────────────────────────────────

    #[test]
    fn a_quote_joins_its_paragraphs_nested_ones_included() {
        let tree = parse_document("## W\n\n> None\n");
        assert_eq!(
            tree.root.sections[0].blocks,
            vec![BlockNode::Quote {
                text: "None".into(),
                paragraphs: vec![(3, "None".into())],
                pos: SourcePos::at(3, 1),
                range: 6..12,
            }]
        );
        let tree = parse_document("## W\n\n> **One**\n> two\n>\n> - three\n> > four\n");
        let BlockNode::Quote {
            text, paragraphs, ..
        } = &tree.root.sections[0].blocks[0]
        else {
            panic!("expected a quote");
        };
        assert_eq!(text, "One\ntwo three four");
        let lines: Vec<u32> = paragraphs.iter().map(|(l, _)| *l).collect();
        assert_eq!(lines, vec![3, 6, 7]);
    }

    #[test]
    fn html_thematic_break_and_footnote_blocks() {
        let tree = parse_document(
            "## W\n\n<!-- c -->\n\n---\n\nSee[^n].\n\n[^n]: First.\n\n    Second.\n",
        );
        let blocks = &tree.root.sections[0].blocks;
        let kinds: Vec<_> = blocks.iter().map(BlockNode::kind_name).collect();
        assert_eq!(
            kinds,
            vec!["html", "thematicBreak", "paragraph", "footnoteDefinition"]
        );
        let BlockNode::Html { value, pos, .. } = &blocks[0] else {
            panic!("expected html");
        };
        assert_eq!((value.as_str(), pos.line), ("<!-- c -->", 3));
        assert_eq!(blocks[1].pos().line, 5);
        let BlockNode::FootnoteDefinition {
            label, text, pos, ..
        } = &blocks[3]
        else {
            panic!("expected a footnote definition");
        };
        assert_eq!(
            (label.as_str(), text.as_str(), pos.line),
            ("n", "First. Second.", 9)
        );
        assert!(blocks.iter().all(|b| b.anchor().is_none()));
        assert_eq!(blocks[0].leaf_kind(), None);
    }

    #[test]
    fn html_keeps_its_indentation_and_drops_its_last_line_break() {
        let tree = parse_document("## W\n\n  <!-- c -->\n<div>\nx\n</div>\n");
        let values: Vec<_> = tree.root.sections[0]
            .blocks
            .iter()
            .map(|b| match b {
                BlockNode::Html { value, .. } => value.as_str(),
                _ => panic!("expected html"),
            })
            .collect();
        assert_eq!(values, vec!["  <!-- c -->", "<div>\nx\n</div>"]);
    }

    // comrak keeps no node for a link reference definition, so it has no block here.
    #[test]
    fn a_paragraph_right_after_definitions_starts_on_its_own_line() {
        for (src, line, col, text) in [
            ("[x]: http://y\nfoo\n", 2, 1, "foo"),
            (
                "[x]: http://y\n[z]:\nhttp://y\n'title'\n  foo\nbar ^id\n",
                5,
                3,
                "foo\nbar ^id",
            ),
            ("> [x]: http://y\n> foo\n", 2, 0, "foo"),
            ("[x]: http://y\n    > foo\n", 2, 5, "> foo"),
            // No definition, though the text starts with `[`.
            (
                "[x](u\n'[a]: b') foo\nbar\n",
                1,
                1,
                "[x](u\n'[a]: b') foo\nbar",
            ),
        ] {
            let tree = parse_document(src);
            match &tree.root.blocks[0] {
                BlockNode::Paragraph { pos, range, .. } => {
                    assert_eq!(*pos, SourcePos::at(line, col), "{src:?}");
                    assert_eq!(&tree.body[range.clone()], text);
                }
                BlockNode::Quote { paragraphs, .. } => {
                    assert_eq!(paragraphs, &[(line, text.to_string())]);
                }
                other => panic!("{other:?}"),
            }
        }
    }

    #[test]
    fn a_line_break_in_inline_code_is_kept_as_in_mdast() {
        let text = |src: &str| match &parse_document(src).root.blocks[0] {
            BlockNode::Paragraph { text, .. } => text.clone(),
            BlockNode::Quote { text, .. } => text.clone(),
            BlockNode::List { items, .. } => items[0].text.clone(),
            other => panic!("{other:?}"),
        };
        assert_eq!(text("a `b\nc` d\n"), "a b\nc d");
        assert_eq!(text("> é ``b\n>  `c\n> `` d\n"), "é b\n`c\n d");
        assert_eq!(text("- x\n    `b\n    c`\n"), "x\nb\nc");
        assert_eq!(text("` b\nc ` ` d `\n"), "b\nc d");
        assert_eq!(text("`x` ``a\r\n`b``\r\n"), "x a\n`b");
        // The line below is not indented enough to be in the item.
        assert_eq!(text("-   a `b\n  c`\n"), "a b\nc");
        assert_eq!(text("[x]: http://y\n[l](u\n't') `b\nc`\n"), "l b\nc");
    }

    #[test]
    fn a_link_definition_after_a_checkbox_is_text() {
        let tree = parse_document("> - [x] [q]: http://y\n>   a [l](u\n>   't')\n");
        let BlockNode::Quote { paragraphs, .. } = &tree.root.blocks[0] else {
            panic!("expected a quote");
        };
        assert_eq!(paragraphs, &[(1, "[q]: http://y\na l".to_string())]);
    }

    // Reading the definitions above a text and the links broken over lines looks at each line a
    // fixed number of times.
    #[test]
    fn long_link_titles_and_many_links_are_read_in_linear_time() {
        let source = format!("[a]: b c\n[l](u \"{}\")\n", "t\n".repeat(8000));
        let start = std::time::Instant::now();
        assert_eq!(parse_document(&source).root.blocks.len(), 1);
        for source in [
            "[a](u\n't')\n".repeat(16000),
            format!("{}x\n", "&#10;".repeat(60_000)),
            format!("{} [a]: b\n{}", ">".repeat(2000), "x\n".repeat(100_000)),
        ] {
            assert_eq!(parse_document(&source).root.blocks.len(), 1);
        }
        assert!(start.elapsed().as_secs() < 5);
    }

    #[test]
    fn a_node_that_ends_in_a_multibyte_character_does_not_panic() {
        let (range, items) = {
            let tree = parse_document("- a\n\n      é\n\n");
            let BlockNode::List { items, range, .. } = &tree.root.blocks[0] else {
                panic!("expected a list");
            };
            (tree.body[range.clone()].to_string(), items.clone())
        };
        assert_eq!(range, "- a\n\n      é");
        assert_eq!(items[0].raw, "a\n\n    é");
    }

    #[test]
    fn text_lines_place_each_part_of_a_text() {
        let lines = |src: &str| {
            let mut all: Vec<_> = text_lines(src).into_iter().collect();
            all.sort();
            all.into_iter()
                .map(|(line, (text, marks))| (line, text, marks))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            lines("---\na: 1\n---\none  \ntwo\nthree\n"),
            vec![(4, "one two\nthree".into(), vec![(0, 4), (4, 5)])]
        );
        assert_eq!(
            lines("- [ ] a\n\n  b\n-\n  c\n"),
            vec![
                (1, "a b".into(), vec![(0, 1), (2, 3)]),
                (4, "c".into(), vec![(0, 5)]),
            ]
        );
        assert_eq!(
            lines("> ![i](u)\n> a\n>\n> b\n"),
            vec![(1, "a".into(), vec![(0, 2)]), (4, "b".into(), vec![(0, 4)]),]
        );
    }

    #[test]
    fn a_link_reference_definition_has_no_block() {
        let tree = parse_document("## W\n\n[x]: http://x 'T'\n");
        assert!(tree.root.sections[0].blocks.is_empty());
    }

    #[test]
    fn an_image_alone_is_a_paragraph_with_empty_text() {
        let tree = parse_document("## W\n\n![a diagram](d.png)\n");
        let BlockNode::Paragraph { text, .. } = &tree.root.sections[0].blocks[0] else {
            panic!("expected a paragraph");
        };
        assert_eq!(text, "");
    }

    #[test]
    fn a_leaf_without_an_anchor_skips_blocks_no_leaf_can_name() {
        let tree = parse_document("## S\n\n<!-- c -->\n\n> q\n\n---\n\n- item\n");
        let sec = &tree.root.sections[0];
        assert_eq!(
            sec.block_index_for(None)
                .and_then(|i| sec.blocks[i].leaf_kind()),
            Some(crate::tree::BlockKind::List)
        );
        let tree = parse_document("## S\n\n<!-- c -->\n\n> - item\n");
        assert!(tree.root.sections[0].block_index_for(None).is_none());
    }

    #[test]
    fn a_standalone_anchor_after_a_block_no_leaf_can_name_binds_to_the_section() {
        // The last one has the `^id` line right under a link reference definition.
        for tail in [
            "> q\n\n^id",
            "<!-- c -->\n\n^id",
            "---\n\n^id",
            "[^n]: note\n\n^id",
            "[x]: http://x\n\n^id",
            "[x]: http://x\n^id",
        ] {
            let tree = parse_document(&format!("## S\n\nIntro.\n\n{tail}\n"));
            let sec = &tree.root.sections[0];
            assert_eq!(sec.blocks[0].anchor(), None, "{tail}");
            assert_eq!(sec.anchors, vec!["id".to_string()], "{tail}");
        }
    }

    #[test]
    fn a_trailing_anchor_inside_a_quote_stays_in_its_text() {
        let tree = parse_document("## S\n\n> Quoted ^q\n");
        let sec = &tree.root.sections[0];
        let BlockNode::Quote { text, .. } = &sec.blocks[0] else {
            panic!("expected a quote");
        };
        assert_eq!(text, "Quoted ^q");
        assert!(sec.anchors.is_empty());
    }

    // ── List items: marker, raw source, nested items ─────────────────────────────────

    fn first_list(src: &str) -> (ListMarker, Vec<ListItem>) {
        let tree = parse_document(src);
        match &tree.root.sections[0].blocks[0] {
            BlockNode::List { marker, items, .. } => (*marker, items.clone()),
            other => panic!("expected a list, got {other:?}"),
        }
    }

    #[test]
    fn a_list_keeps_its_bullet_or_delimiter() {
        let marker = |src: &str| first_list(src).0.as_char();
        assert_eq!(marker("## W\n\n- a\n"), '-');
        assert_eq!(marker("## W\n\n* a\n"), '*');
        assert_eq!(marker("## W\n\n+ a\n"), '+');
        assert_eq!(marker("## W\n\n1. a\n"), '.');
        assert_eq!(marker("## W\n\n1) a\n"), ')');
        assert_eq!(first_list("## W\n\n10) a\n").0, ListMarker::Paren);
    }

    #[test]
    fn raw_keeps_inline_marks_and_inline_html() {
        let (_, items) = first_list("## W\n\n- **2026-12-02**: x\n");
        assert_eq!(
            (items[0].text.as_str(), items[0].raw.as_str()),
            ("2026-12-02: x", "**2026-12-02**: x")
        );
        let (_, items) = first_list("## W\n\n- <x>\n");
        assert_eq!((items[0].text.as_str(), items[0].raw.as_str()), ("", "<x>"));
    }

    #[test]
    fn raw_keeps_each_paragraph_without_the_continuing_indentation() {
        let (_, items) = first_list("## W\n\n- one\n\n  two\n");
        assert_eq!(
            (items[0].text.as_str(), items[0].raw.as_str()),
            ("one two", "one\n\ntwo")
        );
        let (_, items) = first_list("## W\n\n10. x\n    y\n\n\n11. z\n");
        let raws: Vec<_> = items.iter().map(|i| i.raw.as_str()).collect();
        assert_eq!(raws, vec!["x\ny", "z"]);
    }

    #[test]
    fn raw_leaves_out_a_task_checkbox_and_keeps_a_trailing_anchor() {
        let (_, items) = first_list("## W\n\n- [x] done *now*\n");
        assert_eq!(
            (items[0].checked, items[0].raw.as_str()),
            (Some(true), "done *now*")
        );
        let (_, items) = first_list("## W\n\n-\n  [x] done\n  now\n");
        assert_eq!(
            (items[0].checked, items[0].raw.as_str()),
            (Some(true), "done\nnow")
        );
        // GFM needs text after the checkbox; without it the item is a plain one.
        let (_, items) = first_list("## W\n\n- [ ]\n- [x]\n");
        for (item, text) in items.iter().zip(["[ ]", "[x]"]) {
            assert_eq!(
                (item.checked, item.text.as_str(), item.raw.as_str()),
                (None, text, text)
            );
        }
        // It also needs a space or a line break after the checkbox.
        let (_, items) = first_list("## W\n\n- [x]*b*\n- [ ]\\\n  c\n- [x]\n  d\n");
        let read: Vec<_> = items
            .iter()
            .map(|i| (i.checked, i.text.as_str(), i.raw.as_str()))
            .collect();
        assert_eq!(
            read,
            vec![
                (None, "[x]b", "[x]*b*"),
                (None, "[ ] c", "[ ]\\\nc"),
                (Some(true), "d", "d"),
            ]
        );
        // The marker's own line may end in a space.
        let (_, items) = first_list("## W\n\n- \n  [x] a\n");
        assert_eq!((items[0].checked, &*items[0].raw), (Some(true), "a"));
        let tree = parse_document("> - [ ]\n> - [x]*b*\n");
        let BlockNode::Quote { paragraphs, .. } = &tree.root.blocks[0] else {
            panic!("expected a quote");
        };
        assert_eq!(
            paragraphs,
            &[(1, "[ ]".to_string()), (2, "[x]b".to_string())]
        );
        let tree = parse_document("## W\n\n- a ^id\n");
        let BlockNode::List { items, anchor, .. } = &tree.root.sections[0].blocks[0] else {
            panic!("expected a list");
        };
        assert_eq!(anchor.as_deref(), Some("id"));
        assert_eq!(
            (items[0].text.as_str(), items[0].raw.as_str()),
            ("a", "a ^id")
        );
    }

    #[test]
    fn items_hold_the_nested_lists_recursively() {
        let (_, items) = first_list("## W\n\n- a\n  - nested\n    1) deeper\n  - b\n");
        let item = &items[0];
        assert_eq!(item.text, "a");
        assert_eq!(item.raw, "a\n- nested\n  1) deeper\n- b");
        let nested: Vec<_> = item
            .items
            .iter()
            .map(|i| (i.text.as_str(), i.raw.as_str(), i.pos.line))
            .collect();
        assert_eq!(
            nested,
            vec![("nested", "nested\n1) deeper", 4), ("b", "b", 6)]
        );
        assert_eq!(
            item.items[0].items,
            vec![ListItem {
                text: "deeper".into(),
                raw: "deeper".into(),
                checked: None,
                items: vec![],
                pos: SourcePos::at(5, 5),
            }]
        );
        assert!(first_list("## W\n\n- x\n").1[0].items.is_empty());
    }

    #[test]
    fn raw_drops_carriage_returns_and_keeps_tab_columns_past_the_content() {
        let (_, items) = first_list("## W\r\n\r\n- one\r\n  two\r\n- three\r\n");
        let raws: Vec<_> = items.iter().map(|i| i.raw.as_str()).collect();
        assert_eq!(raws, vec!["one\ntwo", "three"]);
        assert_eq!(
            first_list("## W\n\n- a\n\n\t  code\n").1[0].raw,
            "a\n\n    code"
        );
    }

    #[test]
    fn raw_of_an_item_that_starts_on_the_next_line_or_with_a_list() {
        assert_eq!(first_list("## W\n\n-\n  foo\n").1[0].raw, "foo");
        let (_, items) = first_list("## W\n\n- - a\n");
        assert_eq!(
            (items[0].raw.as_str(), items[0].items[0].raw.as_str()),
            ("- a", "a")
        );
    }

    #[test]
    fn multiline_paragraph_flattens_with_soft_breaks_as_newlines() {
        let src = "## Summary\n\nline one\nline two\n";
        let tree = parse_document(src);
        let BlockNode::Paragraph { text, .. } = &tree.root.sections[0].blocks[0] else {
            panic!()
        };
        assert_eq!(text, "line one\nline two");
    }

    #[test]
    fn wikilinks_survive_projection_intact() {
        let src = "## Refs\n\nsee [[D-0002]] and ![[Diagram]]\n";
        let tree = parse_document(src);
        let BlockNode::Paragraph { text, .. } = &tree.root.sections[0].blocks[0] else {
            panic!()
        };
        assert_eq!(text, "see [[D-0002]] and ![[Diagram]]");
    }

    #[test]
    fn section_and_block_ranges_are_body_bytes() {
        let doc = "---\na: 1\n---\n# T\n\n## A\n\npara\n\n### A1\n\n- x\n- y\n\n## B\n\n```\n## not\n```\n";
        let tree = parse_document(doc);
        let body = tree.body.as_str();
        let a = &tree.root.sections[0];
        assert_eq!(
            &body[a.range.clone()],
            "## A\n\npara\n\n### A1\n\n- x\n- y\n\n"
        );
        assert_eq!(&body[a.blocks[0].range()], "para");
        let a1 = &a.sections[0];
        assert_eq!(&body[a1.range.clone()], "### A1\n\n- x\n- y\n\n");
        assert_eq!(&body[a1.blocks[0].range()], "- x\n- y");
        let b = &tree.root.sections[1];
        assert_eq!(&body[b.range.clone()], "## B\n\n```\n## not\n```\n");
        assert_eq!(&body[b.blocks[0].range()], "```\n## not\n```");
        assert_eq!(tree.root.range, 0..body.len());
    }

    #[test]
    fn ranges_count_a_leading_bom() {
        let tree = parse_document("\u{feff}## A\n\npara\n");
        let sec = &tree.root.sections[0];
        assert_eq!(&tree.body[sec.range.clone()], "## A\n\npara\n");
        assert_eq!(&tree.body[sec.blocks[0].range()], "para");
    }

    #[test]
    fn a_block_scalar_on_the_last_line_keeps_its_line_break() {
        let data = |yaml: &str| parse_document(&format!("---\n{yaml}\n---\n")).frontmatter;
        let value = |yaml: &str| data(yaml).unwrap().data.unwrap()["a"].clone();
        assert_eq!(value("a: |\n  x"), "x\n");
        assert_eq!(value("a: |-\n  x"), "x");
        assert_eq!(value("a: |+\n  x"), "x\n");
        assert_eq!(value("a: |+\n  x\n"), "x\n");
    }

    #[test]
    fn block_by_id_finds_a_block_in_any_section() {
        let tree = parse_document("## A\n\n### B\n\nfound ^here\n");
        let block = tree.block_by_id("here").expect("bound block");
        assert_eq!(&tree.body[block.range()], "found ^here");
        assert!(tree.block_by_id("nowhere").is_none());
        assert_eq!(&tree.body[tree.block_range_by_id("here").unwrap()], "found");
    }

    #[test]
    fn heading_selection_on_the_tree_counts_the_title_h1() {
        let tree = parse_document("# T\n\n## A\n\na\n\n## B\n");
        let r = tree.section_by_heading_path(&["T", "A"]).unwrap();
        assert_eq!(&tree.body[r], "## A\n\na");
        let r = tree.section_by_selector("T#B").unwrap();
        assert_eq!(&tree.body[r], "## B");
        assert!(tree.section_by_heading_path(&["A", "B"]).is_none());
    }
}
