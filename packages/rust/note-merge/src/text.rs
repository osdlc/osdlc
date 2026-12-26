//! Merging text: by lines, then by words where lines clash.

use std::ops::Range;

use crate::edits::{Group, Side, Who, groups};
use crate::tokens::{is_space, is_word_token, starts_block, tokens};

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
    let pieces = [base, a, b].map(lines);
    let pieces = [&pieces[0][..], &pieces[1][..], &pieces[2][..]];
    let mut out = TextMerge::default();
    let mut at = 0;
    for run in runs(groups(pieces[0], pieces[1], pieces[2]), pieces[0], whole) {
        let all = joined(&run);
        out.push_all(&pieces[0][at..all.base.start]);
        at = all.base.end;
        match merge_group(&all, pieces, whole) {
            Ok(part) => out.append(part),
            Err(clash) => {
                // Name the clashes one by one where they are clashes alone.
                let before = out.clashes.len();
                let alone = run.iter().map(|g| merge_group(g, pieces, whole));
                out.clashes.extend(alone.filter_map(Result::err));
                if out.clashes.len() == before {
                    out.clashes.push(clash);
                }
            }
        }
    }
    out.push_all(&pieces[0][at..]);
    out
}

/// Merges one group of lines.
fn merge_group(
    g: &Group,
    pieces: [&[&str]; 3],
    whole: [&Whole; 3],
) -> Result<TextMerge, TextClash> {
    let [base, a, b] =
        [(pieces[0], &g.base), (pieces[1], &g.a), (pieces[2], &g.b)].map(|(lines, range)| Piece {
            line: range.start + 1,
            text: lines[range.clone()].concat(),
        });
    if g.who != Who::Clash {
        let mut out = TextMerge::default();
        out.take(g.who, &base.text, &a.text, &b.text);
        return Ok(out);
    }
    by_words(g, whole)
        .then(|| merge_words(&base.text, &a.text, &b.text))
        .flatten()
        .ok_or(TextClash { base, a, b })
}

/// Whether a group has no line that only merges as a line.
fn by_words(g: &Group, whole: [&Whole; 3]) -> bool {
    [&g.base, &g.a, &g.b]
        .iter()
        .zip(whole)
        .all(|(range, whole)| !whole.iter().skip(range.start).take(range.len()).any(|w| *w))
}

/// Puts a clash and the edits that only blank lines keep from it in one run, to
/// merge by words together. A person who splits a paragraph makes several edits
/// by line, and each alone looks like text removed here and added there.
fn runs(groups: Vec<Group>, base: &[&str], whole: [&Whole; 3]) -> Vec<Vec<Group>> {
    let mut out: Vec<Vec<Group>> = Vec::new();
    for g in groups {
        if let Some(run) = out.last_mut() {
            let last = joined(run);
            let both = joined(&[last.clone(), g.clone()]);
            let near = base[last.base.end..g.base.start]
                .iter()
                .all(|l| is_space(l));
            if near && (last.who == Who::Clash || g.who == Who::Clash) && by_words(&both, whole) {
                run.push(g);
                continue;
            }
        }
        out.push(vec![g]);
    }
    out
}

/// The groups of one run, which is not empty, as one group.
fn joined(run: &[Group]) -> Group {
    let mut all = run[0].clone();
    for g in &run[1..] {
        all = Group {
            who: Who::Clash,
            base: all.base.start..g.base.end,
            a: all.a.start..g.a.end,
            b: all.b.start..g.b.end,
        };
    }
    all
}

/// What the unchanged pieces between two edits say about them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Gap {
    /// They are about one thing: only white space, or marks that belong to a
    /// word, such as `**` or a bracket.
    None,
    /// A mark that ends a part of a sentence or a table cell.
    Mark,
    /// A word, or the start of a block.
    Word,
}

/// Merges by words, or gives `None` when an edit of one side is not clearly
/// apart from an edit of the other.
fn merge_words(base: &str, a: &str, b: &str) -> Option<TextMerge> {
    let [base_words, a_words, b_words] = [base, a, b].map(tokens);
    let mut out = TextMerge::default();
    let mut at = 0;
    let mut last: Option<Who> = None;
    let mut apart = Gap::Word;
    // The edits since the last word between two of them: whose they are, and
    // whether one splits or joins lines.
    let (mut by_a, mut by_b, mut moves) = (false, false, false);
    for g in groups(&base_words, &a_words, &b_words) {
        let gap = gap(&base_words, at..g.base.start, &g, &a_words, &b_words);
        out.push_all(&base_words[at..g.base.start]);
        at = g.base.end;
        apart = apart.max(gap);
        if gap == Gap::Word {
            (by_a, by_b, moves) = (false, false, false);
        }
        match g.who {
            Who::Clash => return None,
            Who::Same => {}
            who => {
                by_a |= who == Who::A;
                by_b |= who == Who::B;
                moves |= moves_text(&g, &base_words, &a_words, &b_words);
                // A full stop is not enough beside an edit that moves text to
                // another line: a sentence added after it would go along.
                let taken_along = by_a && by_b && moves;
                let touches = last.is_some_and(|last| last != who) && apart == Gap::None;
                if taken_along || touches {
                    return None;
                }
                last = Some(who);
                apart = Gap::None;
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

/// How far the unchanged pieces `range`, just before `g`, keep `g` apart from
/// the edit before them. With `100 dollars`, one side's `150 dollars` and the
/// other's `100 euros` are about one amount, and so with `**100** dollars`.
fn gap(base: &[&str], range: Range<usize>, g: &Group, a: &[&str], b: &[&str]) -> Gap {
    let mut most = Gap::None;
    for at in range.clone() {
        let found = match base[at] {
            "\n" => {
                let kept = base[at + 1..range.end].concat();
                let starts = |side: &[&str], from: usize| {
                    let line = kept.clone() + &side[from..].concat();
                    starts_block(line.split('\n').next().unwrap_or(""))
                };
                if starts(a, g.a.start) && starts(b, g.b.start) {
                    Gap::Word
                } else {
                    Gap::None
                }
            }
            token if is_word_token(token) => Gap::Word,
            token if token.starts_with(['.', ',', ';', ':', '!', '?', '|']) => {
                if token == "," && in_number(base, at) {
                    Gap::None
                } else {
                    Gap::Mark
                }
            }
            "]" if ends_task_box(base, at) => Gap::Mark,
            _ => Gap::None,
        };
        most = most.max(found);
    }
    most
}

/// Whether the comma at `at` is between two numbers, as in `May 5, 2026`.
fn in_number(base: &[&str], at: usize) -> bool {
    let digits = |token: Option<&&str>| {
        token.is_some_and(|token| token.contains(|c: char| c.is_ascii_digit()))
    };
    digits(base[..at].iter().rev().find(|token| !is_space(token)))
        && digits(base[at + 1..].iter().find(|token| !is_space(token)))
}

/// Whether the `]` at `at` ends the box of a task: `- [ ]` or `- [x]`.
fn ends_task_box(base: &[&str], at: usize) -> bool {
    let before = &base[..at];
    matches!(before, [.., "[", " " | "x" | "X"])
        && before[..before.len() - 2]
            .iter()
            .rev()
            .take_while(|token| **token != "\n")
            .all(|token| !is_word_token(token) || token.bytes().all(|c| c.is_ascii_digit()))
}

/// Whether `g` splits a line or joins two, and so moves the text beside it.
/// Adding or removing whole lines moves nothing.
fn moves_text(g: &Group, base: &[&str], a: &[&str], b: &[&str]) -> bool {
    let texts = [
        base[g.base.clone()].concat(),
        a[g.a.clone()].concat(),
        b[g.b.clone()].concat(),
    ];
    let at_start = g.base.start == 0 || base[g.base.start - 1] == "\n";
    let at_end = base.get(g.base.end).is_none_or(|next| *next == "\n");
    let whole = |ends: fn(&str) -> bool| texts.iter().all(|text| text.is_empty() || ends(text));
    let whole_lines = (at_start && whole(|text| text.ends_with('\n')))
        || (at_end && whole(|text| text.starts_with('\n')));
    !whole_lines && texts.iter().any(|text| text.contains('\n'))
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
