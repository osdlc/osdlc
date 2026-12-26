//! Line scanners for the block parser: each reads the text of one line from a
//! byte position, or a paragraph's text for a link reference definition.
//! Every marker is ASCII, so a byte scan never splits a UTF-8 character.

/// The byte at `i`, or 0 past the end.
pub(crate) fn at(s: &[u8], i: usize) -> u8 {
    s.get(i).copied().unwrap_or(0)
}

pub(crate) fn is_space_or_tab(b: u8) -> bool {
    b == b' ' || b == b'\t'
}

/// Whether `s[from..]` is spaces and tabs only.
pub(crate) fn rest_is_blank(s: &[u8], from: usize) -> bool {
    s.get(from..)
        .is_none_or(|rest| rest.iter().all(|&b| is_space_or_tab(b)))
}

fn run_of(s: &[u8], from: usize, b: u8) -> usize {
    s.get(from..)
        .map_or(0, |rest| rest.iter().take_while(|&&c| c == b).count())
}

fn skip_space_or_tab(s: &[u8], from: usize) -> usize {
    let mut i = from;
    while i < s.len() && is_space_or_tab(s[i]) {
        i += 1;
    }
    i
}

/// `#{1,6}` then a space, a tab or the end of the line: an ATX heading's opening.
pub(crate) fn atx_heading(s: &[u8], from: usize) -> bool {
    let run = run_of(s, from, b'#');
    (1..=6).contains(&run) && (from + run >= s.len() || is_space_or_tab(s[from + run]))
}

/// An opening code fence: its character and length.
pub(crate) fn opening_fence(s: &[u8], from: usize) -> Option<(u8, usize)> {
    let c = at(s, from);
    if c != b'`' && c != b'~' {
        return None;
    }
    let length = run_of(s, from, c);
    if length < 3 {
        return None;
    }
    // A backtick fence's info string may not hold a backtick.
    if c == b'`' && s[from + length..].contains(&b'`') {
        return None;
    }
    Some((c, length))
}

/// The length of a closing fence of `c` at `s[from]`, followed by spaces and tabs only, or 0.
pub(crate) fn closing_fence(s: &[u8], from: usize, c: u8) -> usize {
    let length = run_of(s, from, c);
    if length >= 3 && rest_is_blank(s, from + length) {
        length
    } else {
        0
    }
}

/// `***`, `---` or `___`, three or more, with spaces and tabs between: a
/// thematic break. `None` for one, or else where the scan stopped: at a byte
/// that is not the mark, a space or a tab, or at the end of the line when
/// there are too few marks. A start before that index with the same mark stops
/// at the same place, so a caller need not scan from it again.
pub(crate) fn thematic_break(s: &[u8], from: usize) -> Option<usize> {
    let mark = at(s, from);
    if mark != b'*' && mark != b'-' && mark != b'_' {
        return Some(from);
    }
    let mut count = 0;
    for (i, &b) in s.iter().enumerate().skip(from) {
        if b == mark {
            count += 1;
        } else if !is_space_or_tab(b) {
            return Some(i);
        }
    }
    (count < 3).then_some(s.len())
}

/// `=+` or `-+`, then spaces and tabs only: a setext heading underline.
pub(crate) fn setext_underline(s: &[u8], from: usize) -> bool {
    let mark = at(s, from);
    (mark == b'=' || mark == b'-') && rest_is_blank(s, from + run_of(s, from, mark))
}

/// A list marker at `s[from]`.
#[derive(Clone, Copy)]
pub(crate) struct ListMarker {
    /// The bullet character, or the ordered delimiter.
    pub(crate) marker: u8,
    pub(crate) start: Option<u32>,
    /// The marker's length in bytes.
    pub(crate) length: usize,
}

/// A bullet or ordered list marker at `s[from]`, followed by a space, a tab or the end of the line.
pub(crate) fn list_marker(s: &[u8], from: usize) -> Option<ListMarker> {
    let first = at(s, from);
    let marker = match first {
        b'-' | b'+' | b'*' => ListMarker {
            marker: first,
            start: None,
            length: 1,
        },
        b'0'..=b'9' => {
            let digits = s[from..].iter().take_while(|b| b.is_ascii_digit()).count();
            let delimiter = at(s, from + digits);
            if digits > 9 || (delimiter != b'.' && delimiter != b')') {
                return None;
            }
            let start = s[from..from + digits]
                .iter()
                .fold(0u32, |n, &d| n * 10 + u32::from(d - b'0'));
            ListMarker {
                marker: delimiter,
                start: Some(start),
                length: digits + 1,
            }
        }
        _ => return None,
    };
    let next = from + marker.length;
    (next >= s.len() || is_space_or_tab(s[next])).then_some(marker)
}

// HTML blocks ---------------------------------------------------------------

const RAW_TAGS: [&[u8]; 4] = [b"script", b"pre", b"textarea", b"style"];

const BLOCK_TAGS: [&[u8]; 62] = [
    b"address",
    b"article",
    b"aside",
    b"base",
    b"basefont",
    b"blockquote",
    b"body",
    b"caption",
    b"center",
    b"col",
    b"colgroup",
    b"dd",
    b"details",
    b"dialog",
    b"dir",
    b"div",
    b"dl",
    b"dt",
    b"fieldset",
    b"figcaption",
    b"figure",
    b"footer",
    b"form",
    b"frame",
    b"frameset",
    b"h1",
    b"h2",
    b"h3",
    b"h4",
    b"h5",
    b"h6",
    b"head",
    b"header",
    b"hr",
    b"html",
    b"iframe",
    b"legend",
    b"li",
    b"link",
    b"main",
    b"menu",
    b"menuitem",
    b"nav",
    b"noframes",
    b"ol",
    b"optgroup",
    b"option",
    b"p",
    b"param",
    b"search",
    b"section",
    b"summary",
    b"table",
    b"tbody",
    b"td",
    b"tfoot",
    b"th",
    b"thead",
    b"title",
    b"tr",
    b"track",
    b"ul",
];

fn starts_with_ignore_case(s: &[u8], from: usize, prefix: &[u8]) -> bool {
    s.get(from..from + prefix.len())
        .is_some_and(|p| p.eq_ignore_ascii_case(prefix))
}

/// The end of the tag name at `s[from]`: an ASCII letter, then letters, digits and `-`.
/// `from` when there is none.
fn tag_name_end(s: &[u8], from: usize) -> usize {
    if !at(s, from).is_ascii_alphabetic() {
        return from;
    }
    let mut end = from + 1;
    while end < s.len() && (s[end].is_ascii_alphanumeric() || s[end] == b'-') {
        end += 1;
    }
    end
}

/// The end of a complete open tag at `s[from]` (`<` is there).
fn open_tag_end(s: &[u8], from: usize) -> Option<usize> {
    let name_end = tag_name_end(s, from + 1);
    if name_end == from + 1 {
        return None;
    }
    let mut i = name_end;
    loop {
        let after_space = skip_space_or_tab(s, i);
        match at(s, after_space) {
            b'>' => return Some(after_space + 1),
            b'/' => return (at(s, after_space + 1) == b'>').then_some(after_space + 2),
            _ => {}
        }
        // An attribute needs whitespace before it.
        if after_space == i {
            return None;
        }
        let first = at(s, after_space);
        if !(first.is_ascii_alphabetic() || first == b'_' || first == b':') {
            return None;
        }
        let mut attr_end = after_space + 1;
        while attr_end < s.len()
            && (s[attr_end].is_ascii_alphanumeric() || b"_.:-".contains(&s[attr_end]))
        {
            attr_end += 1;
        }
        i = attr_end;
        // An optional value: `=` and an unquoted, single-quoted or double-quoted value.
        let before_equals = skip_space_or_tab(s, i);
        if at(s, before_equals) == b'=' {
            let v = skip_space_or_tab(s, before_equals + 1);
            let quote = at(s, v);
            if quote == b'"' || quote == b'\'' {
                let close = s[v + 1..].iter().position(|&b| b == quote)?;
                i = v + 1 + close + 1;
            } else {
                let mut end = v;
                while end < s.len() && !is_space_or_tab(s[end]) && !b"\"'=<>`".contains(&s[end]) {
                    end += 1;
                }
                if end == v {
                    return None;
                }
                i = end;
            }
        }
    }
}

/// The end of a closing tag at `s[from]` (`</` is there).
fn close_tag_end(s: &[u8], from: usize) -> Option<usize> {
    let name_end = tag_name_end(s, from + 2);
    if name_end == from + 2 {
        return None;
    }
    let i = skip_space_or_tab(s, name_end);
    (at(s, i) == b'>').then_some(i + 1)
}

/// The kind, 1 to 7, of the HTML block that `s[from..]` starts, as CommonMark
/// numbers them, or 0. Kind 7 cannot interrupt a paragraph; the caller checks
/// that.
pub(crate) fn html_block_start(s: &[u8], from: usize) -> u8 {
    if at(s, from) != b'<' {
        return 0;
    }
    for tag in RAW_TAGS {
        if starts_with_ignore_case(s, from + 1, tag) {
            let next = from + 1 + tag.len();
            if next >= s.len() || is_space_or_tab(s[next]) || s[next] == b'>' {
                return 1;
            }
        }
    }
    if s[from..].starts_with(b"<!--") {
        return 2;
    }
    if s[from..].starts_with(b"<?") {
        return 3;
    }
    if s[from..].starts_with(b"<!") && at(s, from + 2).is_ascii_alphabetic() {
        return 4;
    }
    if s[from..].starts_with(b"<![CDATA[") {
        return 5;
    }
    let closing = at(s, from + 1) == b'/';
    let name_start = from + if closing { 2 } else { 1 };
    let name_end = tag_name_end(s, name_start);
    if name_end > name_start {
        let name = &s[name_start..name_end];
        if BLOCK_TAGS.iter().any(|t| t.eq_ignore_ascii_case(name)) {
            let next = at(s, name_end);
            if name_end >= s.len()
                || is_space_or_tab(next)
                || next == b'>'
                || (next == b'/' && at(s, name_end + 1) == b'>')
            {
                return 6;
            }
        }
        // The spec leaves open tags named pre, script, style or textarea out of
        // kind 7, but cmark, commonmark.js and micromark all take `<pre/>` as
        // kind 7, and so does this. Such a tag with a space or `>` after its
        // name is kind 1 above.
        let end = if closing {
            close_tag_end(s, from)
        } else {
            open_tag_end(s, from)
        };
        if end.is_some_and(|end| rest_is_blank(s, end)) {
            return 7;
        }
    }
    0
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|w| w == needle)
}

/// Whether `line` meets the end condition of an HTML block of `kind` 1 to 5.
pub(crate) fn html_block_ends(line: &[u8], kind: u8) -> bool {
    match kind {
        1 => RAW_TAGS.iter().any(|tag| {
            line.windows(tag.len() + 3).any(|w| {
                w.starts_with(b"</")
                    && w.ends_with(b">")
                    && w[2..2 + tag.len()].eq_ignore_ascii_case(tag)
            })
        }),
        2 => contains(line, b"-->"),
        3 => contains(line, b"?>"),
        4 => line.contains(&b'>'),
        5 => contains(line, b"]]>"),
        _ => false,
    }
}

// Link reference definitions ------------------------------------------------

/// Spaces and tabs, at most one line ending, then spaces and tabs.
fn spnl(s: &[u8], from: usize) -> usize {
    let i = skip_space_or_tab(s, from);
    if at(s, i) == b'\n' {
        skip_space_or_tab(s, i + 1)
    } else {
        i
    }
}

/// The end of a link label at `s[from]` (`[` is there).
fn link_label_end(s: &[u8], from: usize) -> Option<usize> {
    let mut chars = 0;
    let mut solid = false;
    let mut i = from + 1;
    while i < s.len() {
        let b = s[i];
        if b == b']' {
            return (solid && chars <= 999).then_some(i + 1);
        }
        if b == b'[' {
            return None;
        }
        if b == b'\\' && i + 1 < s.len() {
            solid = true;
            chars += 2;
            i += 2;
            continue;
        }
        if b != b' ' && b != b'\t' && b != b'\n' {
            solid = true;
        }
        // A UTF-8 continuation byte is not a character of its own.
        if b & 0xC0 != 0x80 {
            chars += 1;
        }
        i += 1;
    }
    None
}

/// The end of a link destination at `s[from]`.
fn link_destination_end(s: &[u8], from: usize) -> Option<usize> {
    if at(s, from) == b'<' {
        let mut i = from + 1;
        while i < s.len() {
            match s[i] {
                b'>' => return Some(i + 1),
                b'\n' | b'<' => return None,
                b'\\' if i + 1 < s.len() && s[i + 1] != b'\n' => i += 2,
                _ => i += 1,
            }
        }
        return None;
    }
    let mut depth = 0usize;
    let mut i = from;
    while i < s.len() {
        let b = s[i];
        if b == b'\\' && i + 1 < s.len() && s[i + 1].is_ascii_punctuation() {
            i += 2;
        } else if b == b'(' {
            depth += 1;
            i += 1;
        } else if b == b')' {
            if depth == 0 {
                break;
            }
            depth -= 1;
            i += 1;
        } else if b <= b' ' || b == 0x7F {
            break;
        } else {
            i += 1;
        }
    }
    (i != from && depth == 0).then_some(i)
}

/// The end of a link title at `s[from]`.
fn link_title_end(s: &[u8], from: usize) -> Option<usize> {
    let open = at(s, from);
    let close = match open {
        b'"' | b'\'' => open,
        b'(' => b')',
        _ => return None,
    };
    let mut i = from + 1;
    while i < s.len() {
        let b = s[i];
        if b == close {
            return Some(i + 1);
        }
        if open == b'(' && b == b'(' {
            return None;
        }
        i += if b == b'\\' && i + 1 < s.len() { 2 } else { 1 };
    }
    None
}

/// Spaces and tabs, then a line ending or the end: where the next line starts.
fn line_end(s: &[u8], from: usize) -> Option<usize> {
    let i = skip_space_or_tab(s, from);
    if i >= s.len() {
        Some(i)
    } else {
        (s[i] == b'\n').then_some(i + 1)
    }
}

/// The end of a link reference definition at the start of `s[from..]`, a
/// paragraph's text with each line's leading spaces and tabs taken off and
/// `\n` after each line, past the line ending it ends with.
pub(crate) fn link_reference_definition_end(s: &[u8], from: usize) -> Option<usize> {
    if at(s, from) != b'[' {
        return None;
    }
    let label_end = link_label_end(s, from)?;
    if at(s, label_end) != b':' {
        return None;
    }
    let dest_end = link_destination_end(s, spnl(s, label_end + 1))?;
    let title_start = spnl(s, dest_end);
    if title_start != dest_end
        && let Some(end) = link_title_end(s, title_start).and_then(|t| line_end(s, t))
    {
        return Some(end);
    }
    line_end(s, dest_end)
}

// GFM tables ----------------------------------------------------------------

/// How many cells the row `s[from..]` has, as cmark-gfm counts them: past an
/// opening pipe and the spaces after it, each run of text and each pipe that
/// follows it is a cell, so a closing pipe adds none and a lone `|` has no
/// cells. A pipe right after a backslash is text.
pub(crate) fn row_cells(s: &[u8], from: usize) -> usize {
    let pipe_end = |i: usize| {
        if at(s, i) == b'|' {
            skip_space_or_tab(s, i + 1)
        } else {
            i
        }
    };
    let mut cells = 0;
    let mut i = pipe_end(from);
    while i < s.len() {
        let mut cell_end = i;
        while cell_end < s.len()
            && !(s[cell_end] == b'|' && (cell_end == 0 || s[cell_end - 1] != b'\\'))
        {
            cell_end += 1;
        }
        let next = pipe_end(cell_end);
        if cell_end == i && next == cell_end {
            break;
        }
        cells += 1;
        i = next;
    }
    cells
}

/// How many cells the delimiter row `s[from..]` has (`:?-+:?` each), or 0 when it is not one.
pub(crate) fn delimiter_row_cells(s: &[u8], from: usize) -> usize {
    let mut start = skip_space_or_tab(s, from);
    let mut end = s.len();
    while end > start && is_space_or_tab(s[end - 1]) {
        end -= 1;
    }
    if start < end && s[start] == b'|' {
        start += 1;
    }
    if end > start && s[end - 1] == b'|' && (end < 2 || s[end - 2] != b'\\') {
        end -= 1;
    }
    if start >= end {
        return 0;
    }
    let body = &s[start..end];
    let mut cells = 0;
    let mut i = 0;
    loop {
        let mut j = skip_space_or_tab(body, i);
        if at(body, j) == b':' {
            j += 1;
        }
        let dashes = run_of(body, j, b'-');
        if dashes == 0 {
            return 0;
        }
        j += dashes;
        if at(body, j) == b':' {
            j += 1;
        }
        j = skip_space_or_tab(body, j);
        cells += 1;
        if j >= body.len() {
            return cells;
        }
        if body[j] != b'|' {
            return 0;
        }
        i = j + 1;
    }
}
