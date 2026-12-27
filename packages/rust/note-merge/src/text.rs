//! Merging text: by lines, then by words where lines clash.

use std::ops::Range;

use crate::align::{How, LineEdit, line_edits, marker, moves};
use crate::edits::{Edit, Group, Side, Who, edits, groups, slide_to_lines, word_edits};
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
pub(crate) fn merge_text(base: &str, a: &str, b: &str, whole: Option<[&Whole; 3]>) -> TextMerge {
    let pieces = [base, a, b].map(lines);
    let [base, a, b] = [&pieces[0][..], &pieces[1][..], &pieces[2][..]];
    let by_line = |side: &[&str], at: usize| match whole {
        Some(whole) => line_edits(base, side, [whole[0], whole[at]]),
        None => edits(base, side)
            .into_iter()
            .map(|edit| LineEdit {
                edit,
                how: How::Reworded,
                moved: false,
            })
            .collect(),
    };
    let sides = [(a, by_line(a, 1)), (b, by_line(b, 2))];
    let only = |edits: &[LineEdit]| -> Vec<Edit> { edits.iter().map(|e| e.edit.clone()).collect() };
    let groups = groups(&only(&sides[0].1), &only(&sides[1].1), a, b);
    let mut out = TextMerge::default();
    let mut at = 0;
    for g in &groups {
        out.push_all(&base[at..g.base.start]);
        at = g.base.end;
        let [old, by_a, by_b] =
            [(base, &g.base), (a, &g.a), (b, &g.b)].map(|(lines, range)| Piece {
                line: range.start + 1,
                text: lines[range.clone()].concat(),
            });
        if g.who != Who::Clash {
            out.take(g.who, &old.text, &by_a.text, &by_b.text);
            continue;
        }
        let words = by_words(g, whole)
            .then(|| merge_words(base, &sides, g))
            .flatten();
        match words {
            Some(words) => out.append(words),
            None => out.clashes.push(TextClash {
                base: old,
                a: by_a,
                b: by_b,
            }),
        }
    }
    out.push_all(&base[at..]);
    out
}

/// Whether a group has no line that only merges as a line.
fn by_words(g: &Group, whole: Option<[&Whole; 3]>) -> bool {
    let Some(whole) = whole else {
        return true;
    };
    [&g.base, &g.a, &g.b]
        .iter()
        .zip(whole)
        .all(|(range, whole)| !whole.iter().skip(range.start).take(range.len()).any(|w| *w))
}

/// What the unchanged pieces between two edits say about them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Gap {
    /// They are about one thing: only white space, or marks that belong to a
    /// word, such as `**` or a bracket.
    None,
    /// A mark that ends a part of a sentence or a table cell.
    Mark,
    /// The start of a block.
    Block,
    /// A word.
    Word,
}

/// The lines of a side, and its edits by line.
type Lines<'a> = (&'a [&'a str], Vec<LineEdit>);

/// Some lines of the base and what a side has there, in pieces.
#[derive(Default)]
struct Pieces<'a> {
    base: Vec<&'a str>,
    side: Vec<&'a str>,
    edits: Vec<Edit>,
    /// Where in the base each block ends that the side put another in place of.
    replaced: Vec<usize>,
}

/// The pieces of the lines `range` of the base and of a side, and the edits
/// between them. Only a reworded block is compared by pieces. Gives `None` when
/// the side moved text out of these lines or into them: an edit made in or
/// beside that text has no sure place.
fn words_in<'a>(
    base: &[&'a str],
    side: &[&'a str],
    range: &Range<usize>,
    lines: &[LineEdit],
) -> Option<Pieces<'a>> {
    let pieces =
        |lines: &[&'a str]| -> Vec<&'a str> { lines.iter().copied().flat_map(tokens).collect() };
    let mut out = Pieces::default();
    let mut at = range.start;
    let first = lines.partition_point(|line| line.edit.base.start < range.start);
    for line in &lines[first..] {
        let edit = &line.edit;
        if edit.base.end > range.end {
            break;
        }
        if line.moved {
            return None;
        }
        let kept = pieces(&base[at..edit.base.start]);
        out.base.extend(&kept);
        out.side.extend(&kept);
        at = edit.base.end;
        let (before, after) = (
            pieces(&base[edit.base.clone()]),
            pieces(&side[edit.side.clone()]),
        );
        let (from, to) = (out.base.len(), out.side.len());
        let found = match line.how {
            How::Reworded => {
                if moves_inside(&before, &after) {
                    return None;
                }
                word_edits(&before, &after)
            }
            How::Replaced => {
                let end = from + before.len();
                out.replaced.push(end);
                vec![replacement(&before, &after)]
            }
            How::Whole => vec![Edit {
                base: 0..before.len(),
                side: 0..after.len(),
            }],
        };
        out.edits.extend(found.into_iter().map(|e| Edit {
            base: from + e.base.start..from + e.base.end,
            side: to + e.side.start..to + e.side.end,
        }));
        out.base.extend(before);
        out.side.extend(after);
    }
    let kept = pieces(&base[at..range.end]);
    out.base.extend(&kept);
    out.side.extend(&kept);
    slide_to_lines(&out.base, &out.side, &mut out.edits);
    Some(out)
}

/// Whether some words of a block went from one of its edits to another.
fn moves_inside(before: &[&str], after: &[&str]) -> bool {
    let [before, after] = [before, after].map(|pieces| {
        let words = pieces.iter().filter(|piece| is_word_token(piece));
        words.copied().collect::<Vec<_>>()
    });
    let edits = edits(&before, &after);
    let old: Vec<_> = edits
        .iter()
        .map(|e| before[e.base.clone()].to_vec())
        .collect();
    let new: Vec<_> = edits
        .iter()
        .map(|e| after[e.side.clone()].to_vec())
        .collect();
    !moves(&before, &after, &old, &new).is_empty()
}

/// The edit that puts one block in the place of another: all of it but the mark
/// it starts with and the line break it ends with, when they are the same.
fn replacement(before: &[&str], after: &[&str]) -> Edit {
    let mark = |pieces: &[&str]| {
        let text = pieces.concat();
        text[..marker(&text)].to_string()
    };
    let start = if mark(before) == mark(after) {
        tokens(&mark(before)).len()
    } else {
        0
    };
    let ends = |pieces: &[&str]| pieces.len() > start && pieces.last() == Some(&"\n");
    let end = usize::from(ends(before) && ends(after));
    Edit {
        base: start..before.len() - end,
        side: start..after.len() - end,
    }
}

/// Merges a group by words, or gives `None` when an edit of one side is not
/// clearly apart from an edit of the other.
fn merge_words(base: &[&str], sides: &[Lines; 2], g: &Group) -> Option<TextMerge> {
    let in_a = words_in(base, sides[0].0, &g.base, &sides[0].1)?;
    let in_b = words_in(base, sides[1].0, &g.base, &sides[1].1)?;
    let (base_words, a_words, b_words) = (in_a.base, in_a.side, in_b.side);

    let mut out = TextMerge::default();
    let mut at = 0;
    let mut last: Option<Who> = None;
    let mut apart = Gap::Word;
    // The edits since the last word between two of them: whose they are, and
    // whether one splits or joins lines.
    let (mut by_a, mut by_b, mut moves) = (false, false, false);
    // Whether the last edit added or removed whole lines.
    let mut whole_lines = false;
    for g in groups(&in_a.edits, &in_b.edits, &a_words, &b_words) {
        let mut gap = gap(&base_words, at..g.base.start, &g, &a_words, &b_words);
        // After whole lines, the next edit is in another block when one starts
        // here for both sides.
        if whole_lines && block_after(&base_words, at, &g, &a_words, &b_words) {
            gap = gap.max(Gap::Block);
        }
        whole_lines = is_whole_lines(&g, &base_words, &a_words, &b_words);
        out.push_all(&base_words[at..g.base.start]);
        at = g.base.end;
        apart = apart.max(gap);
        // Lines added just after an edit that itself ends in a new line: which
        // of the two comes first is not known.
        let both_add = moves && whole_lines && g.base.is_empty();
        if gap == Gap::Word || (gap == Gap::Block && !both_add) {
            (by_a, by_b, moves) = (false, false, false);
        }
        // An indented line added under a block belongs to that block, and the
        // other side put another there.
        let (replaced, added) = match g.who {
            Who::A => (&in_b.replaced, &a_words[g.a.clone()]),
            _ => (&in_a.replaced, &b_words[g.b.clone()]),
        };
        let under = added.first().is_some_and(|x| is_space(x) && *x != "\n");
        if whole_lines && under && replaced.contains(&g.base.start) {
            return None;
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
            "\n" if block_after(base, at + 1, g, a, b) => Gap::Block,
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

/// Whether a block starts at `from`, the start of a line before `g`, for both
/// sides.
fn block_after(base: &[&str], from: usize, g: &Group, a: &[&str], b: &[&str]) -> bool {
    let kept = base[from..g.base.start].concat();
    let before = base[..from.saturating_sub(1)]
        .rsplit(|token| *token == "\n")
        .next();
    let in_quote = before.is_some_and(|line| line.concat().trim_start().starts_with('>'));
    [&a[g.a.start..], &b[g.b.start..]].iter().all(|side| {
        let text = kept.clone() + &side.concat();
        let line = text.split('\n').next().unwrap_or("");
        starts_block(line) || (!in_quote && line.trim_start().starts_with('>'))
    })
}

/// Whether the comma at `at` is between two numbers, as in `May 5, 2026`.
fn in_number(base: &[&str], at: usize) -> bool {
    let before = base[..at].iter().rev().find(|token| !is_space(token));
    let after = base[at + 1..].iter().find(|token| !is_space(token));
    before.is_some_and(|token| token.ends_with(|c: char| c.is_ascii_digit()))
        && after.is_some_and(|token| token.starts_with(|c: char| c.is_ascii_digit()))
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
    let line_break = [&base[g.base.clone()], &a[g.a.clone()], &b[g.b.clone()]]
        .iter()
        .any(|text| text.contains(&"\n"));
    line_break && !is_whole_lines(g, base, a, b)
}

/// Whether `g` starts at the start of a line, and is whole lines on each side.
fn is_whole_lines(g: &Group, base: &[&str], a: &[&str], b: &[&str]) -> bool {
    let at_start = g.base.start == 0 || base[g.base.start - 1] == "\n";
    at_start
        && [&base[g.base.clone()], &a[g.a.clone()], &b[g.b.clone()]]
            .iter()
            .all(|text| text.last().is_none_or(|last| *last == "\n"))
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
