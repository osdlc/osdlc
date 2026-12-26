//! Merging text: by lines, then by words where lines clash.

use std::collections::HashMap;
use std::ops::Range;

use crate::edits::{Edit, Group, Side, Who, edits_inside, groups, line_edits};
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
    let [base, a, b] = [&pieces[0][..], &pieces[1][..], &pieces[2][..]];
    let sides = [(a, line_edits(base, a)), (b, line_edits(base, b))];
    let groups = groups(&sides[0].1, &sides[1].1, a, b);
    let mut out = TextMerge::default();
    let mut at = 0;
    for (i, g) in groups.iter().enumerate() {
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
            .then(|| merge_words(base, &sides, &groups, i))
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
fn by_words(g: &Group, whole: [&Whole; 3]) -> bool {
    [&g.base, &g.a, &g.b]
        .iter()
        .zip(whole)
        .all(|(range, whole)| !whole.iter().skip(range.start).take(range.len()).any(|w| *w))
}

fn only_blank_lines_between(base: &[&str], x: &Group, y: &Group) -> bool {
    let (first, second) = if x.base.start < y.base.start {
        (x, y)
    } else {
        (y, x)
    };
    base[first.base.end..second.base.start]
        .iter()
        .all(|line| is_space(line))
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
type Lines<'a> = (&'a [&'a str], Vec<Edit>);

/// The words of the base and of one side in a group, and the edits by word.
type Words<'a> = (Vec<&'a str>, Vec<&'a str>, Vec<Edit>);

fn words_in<'a>(base: &'a [&'a str], side: &Lines<'a>, g: &Group, which: Side) -> Words<'a> {
    let range = match which {
        Side::A => g.a.clone(),
        Side::B => g.b.clone(),
    };
    edits_inside((base, g.base.clone()), (side.0, range), &side.1, tokens)
}

/// Merges group `i` of `all` by words, or gives `None` when an edit of one side is not
/// clearly apart from an edit of the other.
fn merge_words<'a>(
    base: &'a [&'a str],
    sides: &[Lines<'a>; 2],
    all: &[Group],
    i: usize,
) -> Option<TextMerge> {
    let g = &all[i];
    let a = words_in(base, &sides[0], g, Side::A);
    let b = words_in(base, &sides[1], g, Side::B);
    // An edit made in or beside text that the other side moved has no place.
    if moved(base, &sides[0], all, i, Side::A, &a, &b.2)
        || moved(base, &sides[1], all, i, Side::B, &b, &a.2)
    {
        return None;
    }
    let (base_words, a_words, edits_a) = a;
    let (_, b_words, edits_b) = b;

    let mut out = TextMerge::default();
    let mut at = 0;
    let mut last: Option<Who> = None;
    let mut apart = Gap::Word;
    // The edits since the last word between two of them: whose they are, and
    // whether one splits or joins lines.
    let (mut by_a, mut by_b, mut moves) = (false, false, false);
    // Whether the last edit added or removed whole lines.
    let mut whole_lines = false;
    for g in groups(&edits_a, &edits_b, &a_words, &b_words) {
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

/// Whether a side moved text out of group `i` or into it, or past an edit of
/// the `other` side in it.
fn moved<'a>(
    base: &'a [&'a str],
    side: &Lines<'a>,
    groups: &[Group],
    i: usize,
    which: Side,
    here: &Words<'a>,
    other: &[Edit],
) -> bool {
    if moves_a_line(base, side.0, &side.1, &groups[i].base) {
        return true;
    }
    // Every edit of this side that is near, as the group it is in and the edit.
    let mut near: Vec<(usize, &Words<'a>)> = vec![(i, here)];
    let elsewhere: Vec<(usize, Words<'a>)> = groups
        .iter()
        .enumerate()
        .filter(|(at, _)| *at != i)
        .map(|(at, g)| (at, words_in(base, side, g, which)))
        .collect();
    for (at, there) in &elsewhere {
        let is_near =
            at.abs_diff(i) == 1 && only_blank_lines_between(base, &groups[i], &groups[*at]);
        // A single word that is far away is most likely there by chance.
        let least = if is_near { 1 } else { 2 };
        if moves_a_run(here, there, least) || moves_a_run(there, here, least) {
            return true;
        }
        if is_near {
            near.push((*at, there));
        }
    }
    moves_a_word_past(&near, i, other)
}

/// Whether text of at least `least` words that an edit takes out of `from` is
/// in `to`, and was not before.
fn moves_a_run(from: &Words, to: &Words, least: usize) -> bool {
    from.2.iter().any(|edit| {
        let text = trimmed(&from.0[edit.base.clone()]);
        text.iter().filter(|token| is_word_token(token)).count() >= least
            && has(&to.1, text)
            && !has(&to.0, text)
    })
}

/// Whether a word went from one edit of a side to another one, with an edit of
/// the `other` side, which is in group `i`, between the two. Only a word that
/// the base and the side have once each is sure to be the same one.
fn moves_a_word_past(near: &[(usize, &Words)], i: usize, other: &[Edit]) -> bool {
    let once = |of: &dyn Fn(&Words) -> Vec<String>| {
        let mut counts: HashMap<String, usize> = HashMap::new();
        for word in near.iter().flat_map(|(_, words)| of(words)) {
            *counts.entry(word).or_default() += 1;
        }
        counts
    };
    let owned = |words: &[&str]| words.iter().map(ToString::to_string).collect::<Vec<_>>();
    let (in_base, in_side) = (once(&|w| owned(&w.0)), once(&|w| owned(&w.1)));
    let mut removed: HashMap<&str, (usize, &Range<usize>)> = HashMap::new();
    let mut added: Vec<(&str, (usize, &Range<usize>))> = Vec::new();
    for (at, (base, side, edits)) in near {
        for edit in edits {
            let place = (*at, &edit.base);
            for word in base[edit.base.clone()].iter().filter(|w| is_word_token(w)) {
                if in_base.get(*word) == Some(&1) {
                    removed.insert(word, place);
                }
            }
            for word in side[edit.side.clone()].iter().filter(|w| is_word_token(w)) {
                if in_side.get(*word) == Some(&1) {
                    added.push((word, place));
                }
            }
        }
    }
    added.into_iter().any(|(word, to)| {
        removed.get(word).is_some_and(|from| {
            let (first, second) = if (from.0, from.1.start) <= (to.0, to.1.start) {
                (*from, to)
            } else {
                (to, *from)
            };
            first != second
                && other.iter().any(|edit| {
                    (first.0, first.1.end) <= (i, edit.base.start)
                        && (i, edit.base.end) <= (second.0, second.1.start)
                })
        })
    })
}

/// Whether a side moved a line out of `range` of the base, or into it: one edit
/// takes the line out, and another puts the same line in.
fn moves_a_line(base: &[&str], side: &[&str], edits: &[Edit], range: &Range<usize>) -> bool {
    let shared = |old: &[&str], new: &[&str]| {
        old.iter()
            .map(|line| line.trim())
            .any(|line| !line.is_empty() && new.iter().any(|new| new.trim() == line))
    };
    let inside = |edit: &&Edit| edit.base.start >= range.start && edit.base.end <= range.end;
    edits.iter().filter(inside).any(|here| {
        edits.iter().filter(|there| *there != here).any(|there| {
            shared(&base[here.base.clone()], &side[there.side.clone()])
                || shared(&base[there.base.clone()], &side[here.side.clone()])
        })
    })
}

fn trimmed<'a, 'b>(mut text: &'b [&'a str]) -> &'b [&'a str] {
    while let [first, rest @ ..] = text {
        if !is_space(first) {
            break;
        }
        text = rest;
    }
    while let [rest @ .., last] = text {
        if !is_space(last) {
            break;
        }
        text = rest;
    }
    text
}

fn has(text: &[&str], part: &[&str]) -> bool {
    text.windows(part.len()).any(|window| window == part)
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
