//! One link at a time: where its target sits, and what that target should say.
//!
//! Two functions, and the split between them is the load-bearing part.
//! [`target_span`] answers "which bytes name the file" — never the whole link,
//! only the target — so an alias, a heading anchor, a block ref and an embed's
//! `!` are outside the span the rewrite touches and therefore survive byte for
//! byte without any code being written to preserve them. [`plan_link`] answers
//! "what should those bytes say now", against the corpus as it will be *after*
//! the move.
//!
//! # The decisions, stated once
//!
//! | situation | outcome |
//! |---|---|
//! | the text as written still names the moved file, uniquely or by a `./` or `../` path from the linking note | **no edit** — a pure folder move leaves `[[Alpha]]` alone, and a case-only rename leaves every link alone that still opens the note |
//! | it no longer names it (a rename, or a pathed link whose folder changed) | rewrite to the shortest form that does, **at least as qualified as the author wrote it** |
//! | the bare name would now be ambiguous | rewrite qualified, and say so (`ambiguous_link`) |
//! | even the whole vault path would open another file from this note | rewrite as a `../` path from the note, and say so (`ambiguous_link`) |
//! | no text opens it from this note, as where two paths differ only by case | write its path, and say so (`ambiguous_link`) |
//! | it never named it (a link broken before the rename) | not this module's business — the planner filters those out and diagnoses them |
//!
//! The "at least as qualified as the author wrote it" clause is what keeps
//! `[[Projects/Alpha]]` becoming `[[Projects/Beta]]` rather than `[[Beta]]`.
//! Both resolve; only one leaves the note looking like the person who wrote it
//! still wrote it.

use std::fmt::Write as _;
use std::ops::Range;

use markdown_link::BodyLink;
use markdown_link::BodyLinkKind;
use markdown_link::code::CodeRules;

use crate::plan::{Corpus, Resolution, is_note, key_path};

/// What to do with one inbound link.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum LinkOutcome {
    /// The link already says the right thing. Not an absence of an answer — a
    /// *verified* one: the text was resolved against the post-move corpus and
    /// found to still name the moved file, or to be what would be written.
    Unchanged,
    /// Replace the link target with `text`. The two are the same when there is
    /// nothing better to write and only the note about it matters.
    Rewrite {
        /// The new target text.
        text: String,
        /// What to say about it, if anything.
        note: Note,
    },
}

/// What a rewrite has to say beside the new text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Note {
    /// Nothing: the text is the plain one.
    Plain,
    /// The bare name would have been ambiguous, so the form is qualified.
    Qualified,
    /// No text opens the moved file from the note, as where two paths differ
    /// only by case. The one written is its path.
    Unreachable,
}

/// The `ambiguous_link` detail for a rewrite, or `None` when it needs none.
pub(crate) fn detail(note: Note, current: &str, text: &str) -> Option<String> {
    match note {
        Note::Plain => None,
        Note::Qualified => Some(format!(
            "`{current}` would be ambiguous after the move; qualified to `{text}`"
        )),
        Note::Unreachable if text == current => Some(format!(
            "no link in place of `{current}` opens the moved file from this note; \
             left as written"
        )),
        Note::Unreachable => Some(format!(
            "no link in place of `{current}` opens the moved file from this note; \
             written as `{text}`"
        )),
    }
}

/// The byte range **within `body`** that names the target file.
///
/// `None` when the bytes up to the end of the target are not the ones the
/// scanner read: it blanks code inside a link, so in ``[[`x` Alpha]]`` the
/// target it reports does not sit where its offset says. Code after the
/// target, in a heading or an alias, does not matter. A missed link is
/// reported; a splice at a guessed offset would corrupt the note.
pub(crate) fn target_span(body: &str, link: &BodyLink) -> Option<Range<usize>> {
    match link.kind {
        BodyLinkKind::Wikilink | BodyLinkKind::Embed => {
            // `body_links` puts an embed's `!` inside the span, because a
            // rename has to be able to see it. The inner text therefore starts
            // three bytes in for an embed and two for a wikilink — all ASCII,
            // so the arithmetic is safe.
            let inner_start = link.byte_start
                + if link.kind == BodyLinkKind::Embed {
                    3
                } else {
                    2
                };
            // `raw` has code blanked, which can change its length, so only
            // the part up to the end of the target has to match the body.
            let target = markdown_link::target_range(&link.raw)?;
            let read = link.raw.get(..target.end)?;
            (body.get(inner_start..inner_start + target.end) == Some(read))
                .then(|| inner_start + target.start..inner_start + target.end)
        }
        BodyLinkKind::Markdown => {
            let span = body.get(link.byte_start..link.byte_end)?;
            // The URL follows the first `](` that is outside code and whose
            // `]` is not escaped, since a link's text holds no link; any
            // whitespace and a `<` may come before it.
            let code = markdown_link::code::code_ranges(span, CodeRules::CommonMark);
            let escaped = |at: usize| {
                span.as_bytes()[..at]
                    .iter()
                    .rev()
                    .take_while(|b| **b == b'\\')
                    .count()
                    % 2
                    == 1
            };
            let paren = span
                .match_indices("](")
                .map(|(at, _)| at)
                .find(|&at| !escaped(at) && !code.iter().any(|range| range.contains(&at)))?;
            let mut url_start = paren
                + 2
                + span[paren + 2..]
                    .bytes()
                    .take_while(|b| matches!(b, b' ' | b'\t' | b'\r' | b'\n'))
                    .count();
            if span.as_bytes().get(url_start) == Some(&b'<') {
                url_start += 1;
            }
            let url_end = url_start + link.raw.len();
            (span.get(url_start..url_end) == Some(link.raw.as_str()))
                .then(|| link.byte_start + url_start..link.byte_start + url_end)
        }
    }
}

/// What one inbound link's target should say after the move.
///
/// `post` is the corpus **as it will be**, `from` and `to` the linked file's
/// paths before and after, `note` the linking note's path **after** the move
/// (it may be moving too), and `current` the exact bytes [`target_span`]
/// picked out.
pub(crate) fn plan_link(
    post: &Corpus,
    (from, to): (&str, &str),
    note: &str,
    link: &BodyLink,
    current: &str,
) -> LinkOutcome {
    // The no-edit rule, and the only one that needs the hypothetical corpus to
    // state at all: does the text the author wrote still name the moved file,
    // on its own, unambiguously? A pure folder move that keeps the basename
    // answers yes for every bare-name link in the vault, and the correct number
    // of bytes to change is zero.
    if let Resolution::Unique(hit) = post.resolve_strict(&link.target)
        && hit == to
    {
        return LinkOutcome::Unchanged;
    }
    // A `./` or `../` target names one path from the note, however many files
    // share the name.
    if post.resolve_relative(&link.target, note) == Some(to) {
        return LinkOutcome::Unchanged;
    }
    let opens = |target: &str| post.resolve_lenient(target, note).as_deref() == Some(to);
    // Names are matched without case, so a case-only rename makes no name more
    // contested than it was.
    if from.to_lowercase() == to.to_lowercase() && opens(&link.target) {
        return LinkOutcome::Unchanged;
    }

    let markdown = link.kind == BodyLinkKind::Markdown;
    let (mut text, qualified) = if markdown {
        // A markdown link's URL is a path, so there is no "bare name" to
        // preserve: it becomes the full vault-relative path, which this
        // vault's suffix resolution reads. Keeping the author's relative form
        // is a feature this crate does not have.
        (md_url(to), false)
    } else {
        let author_depth = current.split('/').filter(|s| !s.is_empty()).count();
        post.qualified_form(to, author_depth)
    };
    let written_opens = |text: &str| {
        if markdown {
            markdown_link::is_vault_link_url(text) && opens(&markdown_link::md_link_target(text))
        } else {
            opens(text)
        }
    };
    let mut note_to_reader = if qualified {
        Note::Qualified
    } else {
        Note::Plain
    };
    // A path that is the tail of a longer one is no unique suffix even when it
    // is written whole, and a note in the longer path's folder opens that file
    // for it: `[[Alpha]]` in `Deep/` is `Deep/Alpha.md`, never the `Alpha.md`
    // at the root. A path from the note's own folder names the right one.
    if !written_opens(&text) {
        let relative = if markdown {
            md_url(&relative_path(note, to))
        } else {
            encode_wikilink(&relative_path(note, &key_path(to)))
        };
        note_to_reader = if written_opens(&relative) {
            text = relative;
            Note::Qualified
        } else {
            Note::Unreachable
        };
    }

    if text == current && note_to_reader != Note::Unreachable {
        LinkOutcome::Unchanged
    } else {
        LinkOutcome::Rewrite {
            text,
            note: note_to_reader,
        }
    }
}

/// `to` as a path from the folder of `note`, starting with `./` or `../` as
/// [`markdown_link::join_relative`] needs it. Both are vault-relative.
fn relative_path(note: &str, to: &str) -> String {
    let folder: Vec<&str> = match note.rsplit_once('/') {
        Some((dir, _)) => dir.split('/').collect(),
        None => Vec::new(),
    };
    let to: Vec<&str> = to.split('/').collect();
    let shared = folder
        .iter()
        .zip(&to[..to.len() - 1])
        .take_while(|(a, b)| a == b)
        .count();
    let up = folder.len() - shared;
    let mut out = if up == 0 {
        "./".to_string()
    } else {
        "../".repeat(up)
    };
    out.push_str(&to[shared..].join("/"));
    out
}

/// Percent-encode the characters a wikilink target cannot hold: `#` and `|`
/// end it, a `[` or `]` stops the scanner reading a link at all, and a
/// backtick can open or close code with another one in the paragraph.
///
/// [`markdown_link::normalize_target`] decodes a target, so the encoded text
/// resolves to the file the plain one names.
pub(crate) fn encode_wikilink(target: &str) -> String {
    let mut out = String::with_capacity(target.len());
    for ch in target.chars() {
        match ch {
            '#' => out.push_str("%23"),
            '[' => out.push_str("%5B"),
            ']' => out.push_str("%5D"),
            '|' => out.push_str("%7C"),
            '`' => out.push_str("%60"),
            _ => out.push(ch),
        }
    }
    out
}

/// The markdown URL for a path. A note's extension is written in lower case,
/// because the scanner takes no other: `[t](New.md)` opens `New.MD`, and
/// `[t](New.MD)` is no link.
fn md_url(path: &str) -> String {
    match path.len().checked_sub(3) {
        Some(at) if is_note(path) => format!("{}.md", encode_md_url(&path[..at])),
        _ => encode_md_url(path),
    }
}

/// Percent-encode a vault-relative path for a markdown link URL.
///
/// The set is deliberately minimal — the characters that would end the URL
/// early or change how it is read, under markdown_link's inline-link grammar
/// (see `UrlScan::destination` in `markdown-link/src/spanned.rs`) or under a
/// markdown parser, plus `%` so a literal one survives the round trip
/// through [`markdown_link::percent_decode`]. Non-ASCII is left alone, apart
/// from whitespace such as U+202F in a macOS screenshot's name, which ends a
/// URL: a vault full of Cyrillic and CJK note names reads better unencoded,
/// every consumer here decodes UTF-8 fine, and encoding it would churn every
/// such link the first time one is touched. A `|` would end a table cell, and a
/// backtick can pair up with another as code. A `:` is encoded in the first
/// segment only, where `Note: x.md` would read as a URL with the scheme `Note`.
pub(crate) fn encode_md_url(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for ch in path.chars() {
        match ch {
            '(' | ')' | '<' | '>' | '%' | '#' | '?' | '[' | ']' | '|' | '`' => {
                let _ = write!(out, "%{:02X}", ch as u32);
            }
            _ if ch.is_whitespace() => {
                for b in ch.encode_utf8(&mut [0; 4]).bytes() {
                    let _ = write!(out, "%{b:02X}");
                }
            }
            ':' if !out.contains('/') => out.push_str("%3A"),
            _ => out.push(ch),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use markdown_link::body_links_spanned as body_links;

    fn one(body: &str) -> BodyLink {
        body_links(body).into_iter().next().expect("one link")
    }

    fn span_text(body: &str) -> String {
        let link = one(body);
        let span = target_span(body, &link).expect("span");
        body[span].to_string()
    }

    #[test]
    fn the_span_is_the_target_and_nothing_else() {
        assert_eq!(span_text("see [[Alpha]]"), "Alpha");
        assert_eq!(
            span_text("see [[Projects/Alpha|the alpha]]"),
            "Projects/Alpha"
        );
        assert_eq!(span_text("see [[Alpha#Goals]]"), "Alpha");
        assert_eq!(span_text("see [[Alpha#^goals-block]]"), "Alpha");
        assert_eq!(span_text("see ![[Alpha]]"), "Alpha");
        assert_eq!(span_text("see [[ Alpha ]]"), "Alpha");
        assert_eq!(span_text("| [[Alpha\\|a]] |"), "Alpha");
        assert_eq!(span_text("| [[ Alpha \\|a]] |"), "Alpha");
        assert_eq!(span_text("see [t](Projects/Alpha.md)"), "Projects/Alpha.md");
        assert_eq!(span_text("see [t](My%20Note.md)"), "My%20Note.md");
        // Space before the URL and a title after it are not part of it.
        assert_eq!(span_text("see [t]( \n<My Note.md> \"Hint\")"), "My Note.md");
        assert_eq!(span_text("see [[WIP] t](a(b).md 'x')"), "a(b).md");
        // A `](` in code in the label is not the one, even before the
        // same URL.
        assert_eq!(span_text("see [`](`](a.md)"), "a.md");
        let body = "see [`](a.md` x](a.md)";
        let span = target_span(body, &one(body)).expect("span");
        assert_eq!(span.start, body.rfind("a.md").unwrap());
        // Nor is a `](` whose `]` is escaped.
        let body = "see [a\\](c.md) x](c.md)";
        let span = target_span(body, &one(body)).expect("span");
        assert_eq!(span.start, body.rfind("c.md").unwrap());
        assert_eq!(span_text("see [a\\](b.md) x](c.md)"), "c.md");
    }

    #[test]
    fn the_span_survives_multibyte_neighbours() {
        // The `at` table in the scanner is what makes this work; a byte-count
        // assumption here would splice mid-character.
        let body = "Привет [[Заметка|псевдоним]] конец";
        assert_eq!(span_text(body), "Заметка");
    }

    #[test]
    fn url_encoding_covers_the_terminators_and_leaves_unicode_alone() {
        assert_eq!(encode_md_url("A B/C.md"), "A%20B/C.md");
        assert_eq!(encode_md_url("100%/x.md"), "100%25/x.md");
        assert_eq!(encode_md_url("a(b).md"), "a%28b%29.md");
        assert_eq!(encode_md_url("Заметки/Привет.md"), "Заметки/Привет.md");
        // `&` is legal in a URL path and legal under the dialect's grammar.
        assert_eq!(
            encode_md_url("Special Chars & Spaces.md"),
            "Special%20Chars%20&%20Spaces.md"
        );
    }

    #[test]
    fn the_encoding_round_trips_through_the_decoder_that_reads_it() {
        // The encoder writes what the resolver later reads, so the pair has to
        // be exact: a character this encodes and `percent_decode` does not
        // restore is a link that stops resolving the moment a rename touches it.
        use markdown_link::percent_decode;
        for path in [
            "A B/C.md",
            "100%/x.md",
            "a(b).md",
            "Notes/Q? #1.md",
            "Notes/[bracketed].md",
            "Заметки/Привет.md",
        ] {
            assert_eq!(
                percent_decode(&encode_md_url(path)),
                path,
                "round trip: {path}"
            );
        }
        // `#` and `?` specifically. A raw one ends the URL early — `#` starts a
        // heading anchor and `?` a query — under this dialect's grammar and
        // under a markdown parser alike.
        assert_eq!(encode_md_url("Q? #1.md"), "Q%3F%20%231.md");
    }
}
