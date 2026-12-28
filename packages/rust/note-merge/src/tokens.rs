//! Cutting a line of Markdown into the pieces a merge may take apart.
//!
//! A piece is what a person changes as a whole: a word, a number with its
//! separators, a date, a link target. The pieces of a text, joined, give the
//! text back.

/// Cuts `text` into pieces.
pub(crate) fn tokens(text: &str) -> Vec<&str> {
    let mut out = Vec::new();
    for line in text.split_inclusive('\n') {
        let (mut rest, end) = match line.strip_suffix('\n') {
            Some(rest) => (rest, Some(&line[rest.len()..])),
            None => (line, None),
        };
        while let Some(first) = rest.chars().next() {
            let len = piece(rest, first).max(first.len_utf8());
            let (token, tail) = rest.split_at(len);
            out.push(token);
            rest = tail;
        }
        out.extend(end);
    }
    out
}

/// Whether a piece is only white space, line breaks included.
pub(crate) fn is_space(token: &str) -> bool {
    token.chars().all(char::is_whitespace)
}

/// Whether a piece is or holds a word that a reader sees. The target of a link,
/// an HTML tag and the mark of a footnote are not: they belong to the text
/// beside them. Nor is a mark such as a dash.
pub(crate) fn is_word_token(token: &str) -> bool {
    let is_mark = |c| matches!(c, '\u{2010}'..='\u{206f}' | '\u{3000}'..='\u{303f}');
    !token.starts_with("](")
        && !token.starts_with("[^")
        && !token.starts_with('<')
        && token.contains(|c| is_word(c) && !is_mark(c))
}

/// The length of the piece that the rest of a line starts with.
fn piece(line: &str, first: char) -> usize {
    if first.is_whitespace() {
        return run(line, char::is_whitespace);
    }
    if let Some(len) = code_span(line)
        .or_else(|| wikilink(line))
        .or_else(|| link_target(line))
        .or_else(|| footnote(line))
        .or_else(|| html_tag(line))
        .or_else(|| url(line))
    {
        return len;
    }
    if is_word(first) {
        return word(line);
    }
    run(line, |c| c == first)
}

fn run(text: &str, keep: impl Fn(char) -> bool) -> usize {
    text.find(|c| !keep(c)).unwrap_or(text.len())
}

/// Letters and digits, and every other character outside ASCII that is not
/// white space. A script with no spaces between words is so one piece a
/// sentence, and two edits in it clash instead of being mixed.
fn is_word(c: char) -> bool {
    c.is_alphanumeric() || (!c.is_ascii() && !c.is_whitespace())
}

/// A word, with the joints inside it: `don't`, `snake_case`, `10:30`,
/// `1,250.00`, `2026-12-26`, `project/alpha`, `file.md`.
fn word(line: &str) -> usize {
    let mut end = 0;
    let mut before = ' ';
    let mut chars = line.char_indices().peekable();
    while let Some((at, c)) = chars.next() {
        let next = chars.peek().map(|(_, c)| *c);
        let joins = next.is_some_and(is_word)
            && match c {
                '\'' | '-' | '_' | '/' | '.' | '@' => true,
                ',' | ':' => before.is_ascii_digit() && next.is_some_and(|c| c.is_ascii_digit()),
                _ => false,
            };
        if !is_word(c) && !joins {
            break;
        }
        end = at + c.len_utf8();
        before = c;
    }
    end
}

/// `` `code` ``, with any number of backticks.
fn code_span(line: &str) -> Option<usize> {
    let ticks = run(line, |c| c == '`');
    if ticks == 0 {
        return None;
    }
    let mut at = ticks;
    while let Some(found) = line[at..].find('`') {
        let start = at + found;
        let len = run(&line[start..], |c| c == '`');
        at = start + len;
        if len == ticks {
            return Some(at);
        }
    }
    None
}

/// `[[Note#Heading|shown text]]`.
fn wikilink(line: &str) -> Option<usize> {
    line.starts_with("[[")
        .then(|| line.find("]]").map(|end| end + 2))
        .flatten()
}

/// `[^1]`, the mark of a footnote.
fn footnote(line: &str) -> Option<usize> {
    if !line.starts_with("[^") {
        return None;
    }
    let len = line.find(']')? + 1;
    (!line[..len].contains(char::is_whitespace)).then_some(len)
}

/// `<b>`, `</b>`, `<img src="a.png">` or `<https://example.com>`.
fn html_tag(line: &str) -> Option<usize> {
    let name = line.strip_prefix('<')?;
    let name = name.strip_prefix('/').unwrap_or(name);
    name.starts_with(|c: char| c.is_ascii_alphabetic())
        .then(|| line.find('>').map(|end| end + 1))
        .flatten()
}

/// `](target)`, the second half of a link.
fn link_target(line: &str) -> Option<usize> {
    if !line.starts_with("](") {
        return None;
    }
    let mut depth = 0usize;
    for (at, c) in line.char_indices() {
        match c {
            '(' => depth += 1,
            ')' if depth == 1 => return Some(at + 1),
            ')' => depth -= 1,
            _ => {}
        }
    }
    None
}

/// `https://…`, up to white space or a closing bracket or quote.
fn url(line: &str) -> Option<usize> {
    let scheme = run(line, |c| c.is_ascii_alphanumeric());
    (scheme > 0 && line[scheme..].starts_with("://")).then(|| {
        run(line, |c| {
            !c.is_whitespace() && !matches!(c, ')' | '>' | ']' | '"' | '<')
        })
    })
}

/// Whether `line` starts a block: a blank line, a list item, a heading, a
/// table row or a code fence. The end of the text counts too. A line break
/// before one of these separates two edits. One inside a paragraph does not:
/// `100\ndollars` is one phrase. Nor does a plain line of a quote, which may go
/// on from the line before.
pub(crate) fn starts_block(line: &str) -> bool {
    let line = line.trim_start_matches(|c: char| c == '>' || c.is_whitespace());
    if line.is_empty() || line.starts_with(['#', '|']) {
        return true;
    }
    if line.starts_with("```") || line.starts_with("~~~") {
        return true;
    }
    let after_marker = match line.strip_prefix(['-', '*', '+']) {
        Some(rest) => rest,
        None => {
            let digits = run(line, |c| c.is_ascii_digit());
            match line[digits..].strip_prefix(['.', ')']) {
                Some(rest) if digits > 0 => rest,
                _ => return false,
            }
        }
    };
    after_marker.is_empty() || after_marker.starts_with([' ', '\t'])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_piece_is_what_a_person_changes_as_a_whole() {
        for whole in [
            "don't",
            "snake_case",
            "10:30",
            "1,250.00",
            "2026-12-26T10:30",
            "project/alpha",
            "file.md",
            "sam@example.com",
            "`a b`",
            "``a ` b``",
            "[[Some note#Part|shown]]",
            "](a (b) c.md)",
            "https://example.com/a?b=c&d=e",
            "[^1]",
            "<mark>",
            "</a>",
            "<img src=\"a b.png\">",
            "東京都。",
            "**",
            "café",
        ] {
            assert_eq!(tokens(whole), [whole]);
        }
    }

    #[test]
    fn sentences_come_apart() {
        assert_eq!(
            tokens("- [ ] Call, then go.\n"),
            [
                "-", " ", "[", " ", "]", " ", "Call", ",", " ", "then", " ", "go", ".", "\n"
            ]
        );
        assert_eq!(tokens("`open"), ["`", "open"]);
        assert_eq!(tokens("a: 1, 2"), ["a", ":", " ", "1", ",", " ", "2"]);
    }

    #[test]
    fn blocks_are_known_by_their_first_line() {
        for block in [
            "", "- a", "  * a", "12. a", "# a", "> - a", ">", "| a |", "```", "-",
        ] {
            assert!(starts_block(block), "{block:?}");
        }
        for text in ["a", "-a", "12 a", "1.5 a", "**a**", "> a"] {
            assert!(!starts_block(text), "{text:?}");
        }
    }
}
