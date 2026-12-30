//! Link reference definitions: `[label]: path "Title"`.
//!
//! A definition is not a link in the text, so the body scan does not report
//! it, but it holds a path as a link does.

use std::ops::Range;

use crate::ScanOptions;
use crate::code::{Region, regions};

/// A link reference definition, `[label]: url "Title"`, as
/// [`link_definitions`] finds it.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct LinkDefinition {
    /// The label as written between the brackets.
    pub label: String,
    /// The URL as written, without the `<` and `>` around it. To resolve a
    /// relative one, pass it to [`crate::md_link_target`].
    pub raw: String,
    /// The title as written between its quotes or parentheses.
    pub title: Option<String>,
    /// The byte range of [`LinkDefinition::raw`] within the **body**: what to
    /// replace to point the definition elsewhere.
    pub url: Range<usize>,
    /// Byte offset within the **body** of the `[`.
    pub byte_start: usize,
    /// Byte offset within the **body** just past the URL and any title.
    pub byte_end: usize,
}

/// Every link reference definition in a body, in order.
///
/// A definition is `[label]:`, a URL, and nothing more or a title in `"…"`,
/// `'…'` or `(…)`, much as CommonMark reads it:
///
/// - It starts its line, after any indentation, `>` and list markers. An
///   indented one is code when `options` says so.
/// - The label holds a character other than whitespace, and no `[` or `]` but
///   after a `\`. `[^1]: …` is a footnote, not a definition.
/// - The URL is `<…>`, which may hold spaces, or a run without whitespace
///   whose parentheses balance. An empty one is not read.
///
/// Every URL is reported, an external one too, where a body scan reports only
/// relative links.
///
/// Unlike CommonMark, a definition stays on one line, so one whose URL is on
/// the next line is not found, nor a title there. And one right after a line
/// of a paragraph is read, where CommonMark goes on with the paragraph. Any
/// Unicode whitespace ends a URL without `<` and `>`, as in a body scan, where
/// CommonMark lets one hold a no-break space.
///
/// [`ScanOptions::code_rules`] says what is code, and
/// [`ScanOptions::skip_html_comments`] whether a definition in an HTML comment
/// is left out. Only the `[` has to be outside them. The other two options
/// have no effect.
///
/// # Examples
///
/// ```
/// use markdown_link::{ScanOptions, link_definitions};
///
/// let body = "See [the plan][1].\n\n[1]: <My plan.md> \"Q3\"\n";
/// let found = link_definitions(body, &ScanOptions::default());
/// assert_eq!(found.len(), 1);
/// assert_eq!(found[0].label, "1");
/// assert_eq!(found[0].raw, "My plan.md");
/// assert_eq!(found[0].title.as_deref(), Some("Q3"));
/// assert_eq!(&body[found[0].url.clone()], "My plan.md");
/// ```
pub fn link_definitions(body: &str, options: &ScanOptions) -> Vec<LinkDefinition> {
    let mut out = Vec::new();
    if !body.contains("]:") {
        return out;
    }
    let hidden: Vec<Range<usize>> = regions(body, options.code_rules)
        .into_iter()
        .filter(|(_, region)| options.skip_html_comments || *region == Region::Code)
        .map(|(range, _)| range)
        .collect();
    let mut hidden = hidden.iter().peekable();
    let mut offset = 0;
    for line in body.split('\n') {
        if let Some(definition) = read_line(line, offset) {
            while hidden
                .next_if(|range| range.end <= definition.byte_start)
                .is_some()
            {}
            if hidden
                .peek()
                .is_none_or(|range| definition.byte_start < range.start)
            {
                out.push(definition);
            }
        }
        offset += line.len() + 1;
    }
    out
}

/// The definition `line` holds, where `line` starts at the byte `offset` of
/// the body.
fn read_line(line: &str, offset: usize) -> Option<LinkDefinition> {
    let open = text_start(line.as_bytes());
    if line.as_bytes().get(open) != Some(&b'[') {
        return None;
    }
    let label = open + 1..delimited(line, open + 1, b']', b"[")?;
    let text = &line[label.clone()];
    if text.trim().is_empty() || text.starts_with('^') {
        return None;
    }
    let after_label = line[label.end + 1..].strip_prefix(':')?;
    let at = line.len() - after_label.trim_start_matches([' ', '\t']).len();
    let (url, after_url) = if line[at..].starts_with('<') {
        let end = delimited(line, at + 1, b'>', b"<")?;
        (at + 1..end, end + 1)
    } else {
        let end = bare_url_end(line, at)?;
        (at..end, end)
    };
    if url.is_empty() {
        return None;
    }
    let rest = line[after_url..].trim_start_matches([' ', '\t']);
    let mut end = after_url;
    let mut title = None;
    if !is_line_end(rest) {
        let from = line.len() - rest.len();
        let (close, refused): (u8, &[u8]) = match rest.as_bytes()[0] {
            b'"' => (b'"', b""),
            b'\'' => (b'\'', b""),
            b'(' => (b')', b"("),
            _ => return None,
        };
        // A title needs a space or tab before it.
        if from == after_url {
            return None;
        }
        let title_end = delimited(line, from + 1, close, refused)?;
        end = title_end + 1;
        if !is_line_end(line[end..].trim_start_matches([' ', '\t'])) {
            return None;
        }
        title = Some(line[from + 1..title_end].to_string());
    }
    Some(LinkDefinition {
        label: text.to_string(),
        raw: line[url.clone()].to_string(),
        title,
        url: offset + url.start..offset + url.end,
        byte_start: offset + open,
        byte_end: offset + end,
    })
}

/// Whether `rest`, after its spaces and tabs, is the end of a line. A `\r` is
/// the rest of a CRLF line break.
fn is_line_end(rest: &str) -> bool {
    matches!(rest, "" | "\r")
}

/// Where a line's text starts: past its spaces and tabs, `>` markers, and the
/// list markers that a space or tab follows.
fn text_start(line: &[u8]) -> usize {
    let is_gap = |at: usize| matches!(line.get(at), Some(b' ' | b'\t'));
    let mut at = 0;
    loop {
        match line.get(at) {
            Some(b' ' | b'\t' | b'>') => at += 1,
            Some(b'-' | b'*' | b'+') if is_gap(at + 1) => at += 2,
            Some(b'0'..=b'9') => {
                let digits = line[at..].iter().take_while(|b| b.is_ascii_digit()).count();
                let marker = at + digits;
                if digits > 9
                    || !matches!(line.get(marker), Some(b'.' | b')'))
                    || !is_gap(marker + 1)
                {
                    return at;
                }
                at = marker + 2;
            }
            _ => return at,
        }
    }
}

/// The index of the first unescaped `close` in `line` at or after `from`, when
/// no unescaped byte of `refused` comes before it. All are ASCII, so no index
/// splits a character.
fn delimited(line: &str, from: usize, close: u8, refused: &[u8]) -> Option<usize> {
    let bytes = line.as_bytes();
    let mut at = from;
    loop {
        let byte = *bytes.get(at)?;
        if byte == close {
            return Some(at);
        }
        if refused.contains(&byte) {
            return None;
        }
        at += 1 + usize::from(byte == b'\\');
    }
}

/// Where the unbracketed URL at `from` ends: at the first whitespace or the end
/// of the line. `None` when its unescaped parentheses do not balance.
fn bare_url_end(line: &str, from: usize) -> Option<usize> {
    let mut depth = 0usize;
    let mut escaped = false;
    for (at, c) in line[from..].char_indices() {
        if c.is_whitespace() {
            return (depth == 0).then_some(from + at);
        }
        match c {
            '(' if !escaped => depth += 1,
            ')' if !escaped => depth = depth.checked_sub(1)?,
            _ => {}
        }
        escaped = !escaped && c == '\\';
    }
    (depth == 0).then_some(line.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A quadratic scan of these takes minutes, a linear one well under a
    /// second. The bound catches the shape of the cost, not a slowdown.
    #[test]
    fn link_definitions_is_linear_in_lines_markers_and_hidden_ranges() {
        let n = 200_000;
        for (body, found) in [
            ("[a]: b.md\n".repeat(n), n),
            ("`c`\n[a]: b.md\n".repeat(n), n),
            (format!("{}[a]: b.md", "- ".repeat(n)), 1),
            (format!("{}[a]: b.md", "1. ".repeat(n)), 1),
            (format!("{}]:", "[a".repeat(n)), 0),
            (format!("[a]: {}", "(".repeat(n)), 0),
        ] {
            let started = std::time::Instant::now();
            let definitions = link_definitions(&body, &ScanOptions::default());
            assert_eq!(definitions.len(), found);
            assert!(started.elapsed().as_secs() < 20, "{}", &body[..12]);
        }
    }
}
