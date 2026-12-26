//! Merging text: by lines, then by words where lines clash.

use crate::edits::{Group, Side, Who, groups};
use crate::tokens::{is_space, starts_block, tokens};

/// One edit that is in the merged text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TextChange {
    /// `None` when both sides made it.
    pub side: Option<Side>,
    /// The line in the merged text, from 1.
    pub line: usize,
    pub before: String,
    pub after: String,
}

/// A run of lines the two sides changed in ways that cannot both hold.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TextClash {
    pub base: Piece,
    pub a: Piece,
    pub b: Piece,
}

/// Some text and the line it starts at, from 1.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Piece {
    pub line: usize,
    pub text: String,
}

/// The outcome for one text. `text` and `changes` are whole only when
/// `clashes` is empty.
#[derive(Debug, Default)]
pub(crate) struct TextMerge {
    pub text: String,
    pub changes: Vec<TextChange>,
    pub clashes: Vec<TextClash>,
}

/// Which lines of a text the merge must not take apart, such as code.
pub(crate) type Whole = Vec<bool>;

/// Merges two changed texts over their base.
///
/// `whole` marks, for the base and each side, the lines that only merge as
/// lines.
pub(crate) fn merge_text(base: &str, a: &str, b: &str, whole: [&Whole; 3]) -> TextMerge {
    let [base_lines, a_lines, b_lines] = [base, a, b].map(lines);
    let mut out = TextMerge::default();
    let mut at = 0;
    for g in groups(&base_lines, &a_lines, &b_lines) {
        out.push_all(&base_lines[at..g.base.start]);
        at = g.base.end;
        let texts = [
            base_lines[g.base.clone()].concat(),
            a_lines[g.a.clone()].concat(),
            b_lines[g.b.clone()].concat(),
        ];
        if g.who != Who::Clash {
            out.take(g.who, &texts[0], &texts[1], &texts[2]);
            continue;
        }
        let apart = [&g.base, &g.a, &g.b]
            .iter()
            .zip(whole)
            .all(|(range, whole)| !whole.iter().skip(range.start).take(range.len()).any(|w| *w));
        let words = apart
            .then(|| merge_words(&texts[0], &texts[1], &texts[2]))
            .flatten();
        match words {
            Some(words) => out.append(words),
            None => {
                let [base, a, b] = texts;
                let piece = |text, start| Piece {
                    line: start + 1,
                    text,
                };
                out.clashes.push(TextClash {
                    base: piece(base, g.base.start),
                    a: piece(a, g.a.start),
                    b: piece(b, g.b.start),
                });
            }
        }
    }
    out.push_all(&base_lines[at..]);
    out
}

/// Merges by words, or gives `None` when an edit of one side has no unchanged
/// word, or other mark on the page, between it and an edit of the other. Beside
/// an edit that splits a paragraph, only a word will do.
fn merge_words(base: &str, a: &str, b: &str) -> Option<TextMerge> {
    let [base_words, a_words, b_words] = [base, a, b].map(tokens);
    let mut out = TextMerge::default();
    let mut at = 0;
    let mut last: Option<Who> = None;
    // Whether something keeps the next edit apart from the last one of the
    // other side, and whether that is a word.
    let (mut apart, mut word_between) = (true, true);
    let mut last_splits = false;
    for g in groups(&base_words, &a_words, &b_words) {
        let gap = &base_words[at..g.base.start];
        out.push_all(gap);
        at = g.base.end;
        apart |= separates(gap, &g, &a_words, &b_words);
        word_between |= gap
            .iter()
            .any(|token| token.contains(char::is_alphanumeric));
        let splits = splits_paragraph(&g, &base_words, &a_words, &b_words);
        match g.who {
            Who::Clash => return None,
            Who::Same => {}
            who => {
                let clear = apart && (word_between || !(splits || last_splits));
                if last.is_some_and(|last| last != who) && !clear {
                    return None;
                }
                last = Some(who);
                last_splits = splits;
                (apart, word_between) = (false, false);
            }
        }
        out.take(
            g.who,
            &base_words[g.base.clone()].concat(),
            &a_words[g.a.clone()].concat(),
            &b_words[g.b.clone()].concat(),
        );
    }
    out.push_all(&base_words[at..]);
    Some(out)
}

/// Whether the unchanged pieces before `g` keep it apart from the edit before.
/// White space does not: with `100 dollars`, one side's `150 dollars` and the
/// other's `100 euros` are about one amount. A line break does when a block
/// starts after it.
fn separates(gap: &[&str], g: &Group, a: &[&str], b: &[&str]) -> bool {
    if gap.iter().any(|token| !is_space(token)) {
        return true;
    }
    let first_line =
        |words: &[&str]| -> String { words.iter().take_while(|w| **w != "\n").copied().collect() };
    gap.last() == Some(&"\n")
        && starts_block(&first_line(&a[g.a.start..]))
        && starts_block(&first_line(&b[g.b.start..]))
}

/// Whether `g` adds or removes a blank line, and so moves text to another
/// paragraph. Then a full stop is not enough to keep the edit after it apart:
/// one side ends a paragraph and starts a new one, the other adds a sentence to
/// the old one, and the sentence would end up in the new one.
fn splits_paragraph(g: &Group, base: &[&str], a: &[&str], b: &[&str]) -> bool {
    [
        base[g.base.clone()].concat(),
        a[g.a.clone()].concat(),
        b[g.b.clone()].concat(),
    ]
    .iter()
    .any(|text| {
        let lines: Vec<&str> = text.split('\n').collect();
        lines.len() > 2 && lines[1..lines.len() - 1].iter().any(|line| is_space(line))
    })
}

/// The lines of a text, each with its line break.
pub(crate) fn lines(text: &str) -> Vec<&str> {
    text.split_inclusive('\n').collect()
}

impl TextMerge {
    fn push_all(&mut self, pieces: &[&str]) {
        self.text.extend(pieces.iter().copied());
    }

    /// Takes a group that is no clash.
    fn take(&mut self, who: Who, base: &str, a: &str, b: &str) {
        let (side, after) = match who {
            Who::A => (Some(Side::A), a),
            Who::B => (Some(Side::B), b),
            Who::Same | Who::Clash => (None, a),
        };
        self.changes.push(TextChange {
            side,
            line: self.line(),
            before: base.to_string(),
            after: after.to_string(),
        });
        self.text.push_str(after);
    }

    fn append(&mut self, other: TextMerge) {
        let line = self.line();
        self.changes
            .extend(other.changes.into_iter().map(|c| TextChange {
                line: line + c.line - 1,
                ..c
            }));
        self.text.push_str(&other.text);
    }

    /// The line the next text goes on.
    fn line(&self) -> usize {
        self.text.matches('\n').count() + 1
    }
}
