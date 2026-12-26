//! One per-line block map for markdown: the block kind of every line, the
//! block quotes and list items around it, and where its text starts past
//! their markers.
//!
//! [`classify_lines`] is CommonMark's block phase, with GFM tables and a
//! frontmatter block, and no inline parsing. It reads each line once, with
//! the one line of lookahead CommonMark needs: a setext underline or a table's
//! delimiter row changes what the lines before it are. [`lines`] sits on top:
//! it yields each line with its text and byte range, leaving out the kinds
//! asked for.
//!
//! The Rust twin of `@osdlc/markdown-blocks`, which is the family's reference:
//! both run the conformance suite in `packages/conformance/markdown-blocks/`.
//!
//! ```
//! use markdown_blocks::{LineKind, Options, classify_lines, lines};
//!
//! let text = "> # Title\n> text\nmore\n\n```\n# not a heading\n```\n";
//! let kinds: Vec<LineKind> = classify_lines(text, &Options::default())
//!     .iter()
//!     .map(|line| line.kind)
//!     .collect();
//! assert_eq!(
//!     kinds,
//!     [
//!         LineKind::AtxHeading,
//!         LineKind::Paragraph,
//!         LineKind::Paragraph, // a lazy continuation line, still in the quote
//!         LineKind::Blank,
//!         LineKind::CodeFence,
//!         LineKind::FencedCode,
//!         LineKind::CodeFence,
//!     ]
//! );
//!
//! let skip = [LineKind::CodeFence, LineKind::FencedCode];
//! let texts: Vec<&str> = lines(text, &Options::default(), &skip).map(|l| l.text).collect();
//! assert_eq!(texts, ["> # Title", "> text", "more", ""]);
//! ```

use std::fmt;
use std::ops::Range;
use std::str::FromStr;
use std::sync::Arc;

mod parser;
mod scan;

/// Which block rules [`classify_lines`] follows.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Rules {
    /// CommonMark's block phase.
    #[default]
    CommonMark,
    /// One line at a time with no containers, as the renderers that
    /// `markdown-link`'s `SkillExport` rules match read fences: a line is a
    /// fence marker, fenced code, blank or paragraph text. A fence opens on up
    /// to three spaces and three or more backticks or tildes, a backtick in
    /// its info string included, and closes on any run of the same character
    /// at least as long, whatever follows it.
    SkillExport,
}

/// Options for [`classify_lines`] and [`lines`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Options {
    /// The block rules. Default [`Rules::CommonMark`].
    pub rules: Rules,
    /// Read GFM tables. Default `true`.
    pub tables: bool,
    /// Read a frontmatter block: a first line of `---` and every line up to
    /// the next `---` line, trailing spaces and tabs allowed on both. With no
    /// closing line there is no frontmatter. Default `true`.
    pub frontmatter: bool,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            rules: Rules::CommonMark,
            tables: true,
            frontmatter: true,
        }
    }
}

/// What a line is, by the leaf block it belongs to. Container markers (`>`,
/// list markers) are not a kind: they are in [`LineInfo::containers`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum LineKind {
    /// Nothing after the container markers, or only spaces and tabs, outside
    /// fenced code, an indented code block's inner lines and an HTML block
    /// that runs to a closing string. A list item's marker line with nothing
    /// after the marker is blank too.
    Blank,
    /// A line of paragraph text, lazy continuation lines included.
    Paragraph,
    /// A `#` heading.
    AtxHeading,
    /// A text line of a heading underlined on a later line.
    SetextHeading,
    /// The `===` or `---` line under a setext heading.
    SetextUnderline,
    /// `***`, `---` or `___`.
    ThematicBreak,
    /// A fence's opening or closing marker line.
    CodeFence,
    /// A line inside fenced code.
    FencedCode,
    /// A line of indented code, blank lines inside it included.
    IndentedCode,
    /// A line of an HTML block.
    Html,
    /// A GFM table's header row.
    TableHeader,
    /// A GFM table's delimiter row.
    TableDelimiter,
    /// A GFM table's body row.
    TableRow,
    /// A line of the frontmatter block, its `---` lines included.
    Frontmatter,
    /// A line of a link reference definition.
    LinkReferenceDefinition,
}

impl LineKind {
    /// Every kind, in declaration order.
    pub const ALL: [Self; 15] = [
        Self::Blank,
        Self::Paragraph,
        Self::AtxHeading,
        Self::SetextHeading,
        Self::SetextUnderline,
        Self::ThematicBreak,
        Self::CodeFence,
        Self::FencedCode,
        Self::IndentedCode,
        Self::Html,
        Self::TableHeader,
        Self::TableDelimiter,
        Self::TableRow,
        Self::Frontmatter,
        Self::LinkReferenceDefinition,
    ];

    /// The kind's name, as the TypeScript package spells it: `fenced-code`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Blank => "blank",
            Self::Paragraph => "paragraph",
            Self::AtxHeading => "atx-heading",
            Self::SetextHeading => "setext-heading",
            Self::SetextUnderline => "setext-underline",
            Self::ThematicBreak => "thematic-break",
            Self::CodeFence => "code-fence",
            Self::FencedCode => "fenced-code",
            Self::IndentedCode => "indented-code",
            Self::Html => "html",
            Self::TableHeader => "table-header",
            Self::TableDelimiter => "table-delimiter",
            Self::TableRow => "table-row",
            Self::Frontmatter => "frontmatter",
            Self::LinkReferenceDefinition => "link-reference-definition",
        }
    }
}

impl fmt::Display for LineKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.pad(self.as_str())
    }
}

/// A name that is not a [`LineKind`]'s.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UnknownLineKind(pub String);

impl fmt::Display for UnknownLineKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "unknown line kind {:?}", self.0)
    }
}

impl std::error::Error for UnknownLineKind {}

impl FromStr for LineKind {
    type Err = UnknownLineKind;

    /// Reads a kind's name, as [`LineKind::as_str`] writes it.
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::ALL
            .into_iter()
            .find(|k| k.as_str() == s)
            .ok_or_else(|| UnknownLineKind(s.to_owned()))
    }
}

/// A list item around a line.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct ListItem {
    /// The index of the line the item starts on, the line of its marker.
    pub line: usize,
    /// The bullet (`-`, `+`, `*`) or, for an ordered item, its delimiter (`.`, `)`).
    pub marker: char,
    /// An ordered item's number, or `None` for a bullet item.
    pub start: Option<u32>,
    /// The column the item's content starts at, counted from the start of the
    /// line with a tab moving to the next multiple of four. A later line
    /// belongs to the item when it is indented this far.
    pub content_column: usize,
}

/// A container block around a line.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Container {
    /// A block quote, by the index of the line it starts on.
    BlockQuote {
        /// The index of the line the block quote starts on.
        line: usize,
    },
    /// A list item.
    ListItem(ListItem),
}

impl Container {
    /// The index of the line the container starts on.
    pub fn line(&self) -> usize {
        match self {
            Self::BlockQuote { line } => *line,
            Self::ListItem(item) => item.line,
        }
    }
}

/// What [`classify_lines`] says about one line.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct LineInfo {
    /// The line's kind.
    pub kind: LineKind,
    containers: Arc<[Container]>,
    /// Where the line's text starts, past the markers of its containers and
    /// the spaces they take, as a byte offset into the line. Every byte before
    /// it is ASCII, so it is also a count of characters. When a container
    /// takes part of a tab, it points at the tab.
    pub content_start: usize,
    /// Whether the line is a lazy continuation line: paragraph text that
    /// leaves out the markers of some of its containers, such as `b` in
    /// `> a\nb`.
    pub lazy: bool,
}

impl LineInfo {
    /// The block quotes and list items the line is in, outermost first. Lines
    /// of one block share one allocation.
    pub fn containers(&self) -> &[Container] {
        &self.containers
    }
}

/// Where each line is: `start..end` without the line ending, and where the next starts.
fn split_lines(source: &str) -> Vec<(usize, usize)> {
    let s = source.as_bytes();
    let mut spans = Vec::new();
    let mut start = if source.starts_with('\u{feff}') { 3 } else { 0 };
    while start < s.len() {
        let end = s[start..]
            .iter()
            .position(|&b| b == b'\n' || b == b'\r')
            .map_or(s.len(), |p| start + p);
        let mut next = end;
        if next < s.len() {
            next += if s[next] == b'\r' && s.get(next + 1) == Some(&b'\n') {
                2
            } else {
                1
            };
        }
        spans.push((start, end));
        start = next;
    }
    spans
}

fn fence_line(text: &str) -> bool {
    text.strip_prefix("---")
        .is_some_and(|rest| rest.bytes().all(scan::is_space_or_tab))
}

/// Where a frontmatter block ends: the index of its closing line.
fn frontmatter_end(texts: &[&str]) -> Option<usize> {
    if !texts.first().is_some_and(|t| fence_line(t)) {
        return None;
    }
    texts
        .iter()
        .skip(1)
        .position(|t| fence_line(t))
        .map(|p| p + 1)
}

/// The `SkillExport` rules: fences one line at a time, with no containers.
fn classify_flat(texts: &[&str], from: usize, infos: &mut Vec<LineInfo>) {
    let none: Arc<[Container]> = Arc::new([]);
    let mut open: Option<(u8, usize)> = None;
    for text in &texts[from..] {
        let s = text.as_bytes();
        let at = s.iter().take(3).take_while(|&&b| b == b' ').count();
        let c = scan::at(s, at);
        let run = if c == b'`' || c == b'~' {
            s[at..].iter().take_while(|&&b| b == c).count()
        } else {
            0
        };
        let kind = match open {
            Some((open_char, open_length)) => {
                if run >= 3 && c == open_char && run >= open_length {
                    open = None;
                    LineKind::CodeFence
                } else {
                    LineKind::FencedCode
                }
            }
            None if run >= 3 => {
                open = Some((c, run));
                LineKind::CodeFence
            }
            None if s.iter().all(|&b| scan::is_space_or_tab(b)) => LineKind::Blank,
            None => LineKind::Paragraph,
        };
        infos.push(LineInfo {
            kind,
            containers: Arc::clone(&none),
            content_start: 0,
            lazy: false,
        });
    }
}

/// What each line of `source` is: its block kind, the block quotes and list
/// items around it, and where its text starts past their markers.
///
/// Lines end at `\n`, `\r\n` or `\r`, and a line ending at the end of the
/// source starts no further line, so `"a\n"` is one line and `""` none. A
/// leading byte order mark is not part of the first line.
///
/// ```
/// use markdown_blocks::{Container, LineKind, Options, classify_lines};
///
/// let info = classify_lines("- a\n\n  b\n", &Options::default());
/// assert_eq!(info[2].kind, LineKind::Paragraph);
/// assert!(matches!(info[2].containers(), [Container::ListItem(item)] if item.content_column == 2));
/// assert_eq!(info[2].content_start, 2);
/// ```
pub fn classify_lines(source: &str, options: &Options) -> Vec<LineInfo> {
    let texts: Vec<&str> = split_lines(source)
        .into_iter()
        .map(|(start, end)| &source[start..end])
        .collect();
    let mut infos = Vec::with_capacity(texts.len());
    let mut from = 0;
    if options.frontmatter
        && let Some(end) = frontmatter_end(&texts)
    {
        let none: Arc<[Container]> = Arc::new([]);
        for _ in 0..=end {
            infos.push(LineInfo {
                kind: LineKind::Frontmatter,
                containers: Arc::clone(&none),
                content_start: 0,
                lazy: false,
            });
        }
        from = end + 1;
    }
    if options.rules == Rules::SkillExport {
        classify_flat(&texts, from, &mut infos);
        return infos;
    }
    let parser = parser::BlockParser::new(options.tables, texts.len());
    for (record, containers) in parser.parse(&texts, from) {
        infos.push(LineInfo {
            kind: record.kind,
            containers,
            content_start: record.content_start,
            lazy: record.lazy,
        });
    }
    infos
}

/// One line of the source, as [`lines`] gives it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Line<'a> {
    /// The line's index, counted from 0.
    pub index: usize,
    /// The line's text, without its line ending.
    pub text: &'a str,
    /// Where the text is in the source, in bytes, without the line ending.
    pub range: Range<usize>,
    /// What [`classify_lines`] says about the line.
    pub info: LineInfo,
}

/// The iterator [`lines`] returns.
#[derive(Debug)]
pub struct Lines<'a> {
    source: &'a str,
    spans: Vec<(usize, usize)>,
    infos: std::vec::IntoIter<LineInfo>,
    index: usize,
    skip: Vec<LineKind>,
}

impl<'a> Iterator for Lines<'a> {
    type Item = Line<'a>;

    fn next(&mut self) -> Option<Line<'a>> {
        for info in self.infos.by_ref() {
            let index = self.index;
            self.index += 1;
            if self.skip.contains(&info.kind) {
                continue;
            }
            let (start, end) = self.spans[index];
            return Some(Line {
                index,
                text: &self.source[start..end],
                range: start..end,
                info,
            });
        }
        None
    }
}

/// The lines of `source` with what [`classify_lines`] says about each,
/// leaving out the kinds in `skip`.
///
/// ```
/// use markdown_blocks::{LineKind, Options, lines};
///
/// let text = "---\ntitle: A\n---\n<div>\nx\n</div>\n\nbody\n";
/// let skip = [LineKind::Frontmatter, LineKind::Html, LineKind::Blank];
/// let kept: Vec<(usize, &str)> = lines(text, &Options::default(), &skip)
///     .map(|line| (line.index, line.text))
///     .collect();
/// assert_eq!(kept, [(7, "body")]);
/// ```
pub fn lines<'a>(source: &'a str, options: &Options, skip: &[LineKind]) -> Lines<'a> {
    Lines {
        source,
        spans: split_lines(source),
        infos: classify_lines(source, options).into_iter(),
        index: 0,
        skip: skip.to_vec(),
    }
}
