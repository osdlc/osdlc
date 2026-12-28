//! Which changed lines of a side are which lines of the base.
//!
//! A diff by line says that some lines became some other lines. When a side
//! rewords a task and adds one above it, that is one line that became two, and
//! nothing in the diff says which of the two is the old task. An edit by the
//! other side would then go on whichever comes first. Here each block of
//! changed lines is matched to the block it shares most words with. Where that
//! is not clear, the lines are one edit that no word merge may enter.

use std::collections::{HashMap, HashSet};
use std::ops::Range;

use crate::edits::{Edit, edits, word_edits};
use crate::tokens::{is_space, is_word_token, starts_block, tokens};

/// Lines of the base that became lines of a side.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LineEdit {
    pub edit: Edit,
    pub how: How,
    /// The edits between the pieces of the old lines and those of the new ones.
    pub inside: Vec<Edit>,
}

/// A place in the base: a line, and a piece of it.
pub(crate) type Place = (usize, usize);

/// All that a side changed.
#[derive(Debug, Default)]
pub(crate) struct Changes {
    pub edits: Vec<LineEdit>,
    /// Where the side took text away and where it put it, in order and apart
    /// from each other. An edit of the other side there has no sure place.
    pub moved: Vec<(Place, Place)>,
}

/// How the new lines of an edit come from the old ones.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum How {
    /// The same block, with other words.
    Reworded,
    /// Another block in the place of the old one.
    Replaced,
    /// Lines were only added or only removed, or nothing says which new lines
    /// are which old ones.
    Whole,
}

/// More words than this, over all pairs of blocks in one place, are not
/// compared.
const MOST_WORDS: usize = 5_000_000;

/// The edits that turn `base` into `side`, in order. `code` marks the lines of
/// each that are code: those are not matched by their words.
pub(crate) fn line_edits(base: &[&str], side: &[&str], code: [&[bool]; 2]) -> Vec<LineEdit> {
    let mut out = Vec::new();
    for region in regions(base, side) {
        let Region { found, all } = region;
        let has_code = [(code[0], &all.base), (code[1], &all.side)]
            .iter()
            .any(|(code, range)| code.iter().skip(range.start).take(range.len()).any(|c| *c));
        if has_code {
            out.extend(found.into_iter().map(|edit| LineEdit {
                edit,
                how: How::Whole,
                inside: Vec::new(),
            }));
        } else {
            matched(base, side, &all, &mut out);
        }
    }
    out
}

/// Edits that only blank lines keep apart, and the lines they span with the
/// blank lines after them. A blank line of the base says nothing about where
/// text went: any blank line is like any other.
struct Region {
    found: Vec<Edit>,
    all: Edit,
}

fn regions(base: &[&str], side: &[&str]) -> Vec<Region> {
    let mut out: Vec<Region> = Vec::new();
    for edit in edits(base, side) {
        match out.last_mut() {
            Some(last) if edit.base.start <= last.all.base.end => {
                last.all.base.end = edit.base.end;
                last.all.side.end = edit.side.end;
                last.found.push(edit);
            }
            _ => out.push(Region {
                all: edit.clone(),
                found: vec![edit],
            }),
        }
        if let Some(last) = out.last_mut() {
            let blank = base[last.all.base.end..]
                .iter()
                .take_while(|line| is_space(line))
                .count();
            last.all.base.end += blank;
            last.all.side.end += blank;
        }
    }
    out
}

/// A block of lines, with the blank lines after it, and its words.
struct Block<'a> {
    lines: Range<usize>,
    words: HashMap<&'a str, usize>,
    count: usize,
}

fn blocks<'a>(lines: &[&'a str], range: Range<usize>) -> Vec<Block<'a>> {
    let mut out: Vec<Range<usize>> = Vec::new();
    for at in range {
        let line = lines[at];
        let starts = match out.last() {
            None => true,
            Some(_) if is_space(line) => false,
            Some(_) => {
                let before = lines[at - 1];
                let quote = |line: &str| line.trim_start().starts_with('>');
                is_space(before) || starts_block(line) || (quote(line) && !quote(before))
            }
        };
        match out.last_mut() {
            Some(last) if !starts => last.end = at + 1,
            _ => out.push(at..at + 1),
        }
    }
    out.into_iter()
        .map(|range| {
            let mut words = HashMap::new();
            let mut count = 0;
            for word in words_of(&lines[range.clone()]) {
                *words.entry(word).or_insert(0) += 1;
                count += 1;
            }
            Block {
                lines: range,
                words,
                count,
            }
        })
        .collect()
}

/// The length of what makes a line a quote, a heading or a list item, without
/// the box of a task.
fn marker(line: &str) -> usize {
    let mut rest = line.trim_start();
    while let Some(quoted) = rest.strip_prefix('>') {
        rest = quoted.trim_start();
    }
    let marks = rest.trim_start_matches('#');
    let after = if marks.len() < rest.len() {
        Some(marks)
    } else {
        let digits = rest.trim_start_matches(|c: char| c.is_ascii_digit());
        if digits.len() < rest.len() {
            digits.strip_prefix(['.', ')'])
        } else {
            rest.strip_prefix(['-', '*', '+'])
        }
    };
    let after = after.filter(|after| after.starts_with([' ', '\t']));
    line.len() - after.map_or(rest, str::trim_start).len()
}

/// Where the text of a line starts, after its marker and the box of a task.
fn text_start(line: &str) -> usize {
    let start = marker(line);
    let boxed = ["[ ] ", "[x] ", "[X] "];
    if boxed.iter().any(|x| line[start..].starts_with(x)) {
        start + 4
    } else {
        start
    }
}

fn words_of<'a>(lines: &[&'a str]) -> impl Iterator<Item = &'a str> {
    lines
        .iter()
        .flat_map(|line| tokens(&line[text_start(line)..]))
        .filter(|token| is_word_token(token))
}

/// How many words of `old` are in `new`, leaving out those in `but`.
fn shared(old: &Block, new: &Block, but: Option<&Block>) -> usize {
    let few = if old.words.len() < new.words.len() {
        old
    } else {
        new
    };
    few.words
        .keys()
        .map(|word| {
            let of = |block: &Block| block.words.get(word).copied().unwrap_or(0);
            of(old).saturating_sub(but.map_or(0, of)).min(of(new))
        })
        .sum()
}

fn matched(base: &[&str], side: &[&str], all: &Edit, out: &mut Vec<LineEdit>) {
    let old = blocks(base, all.base.clone());
    let new = blocks(side, all.side.clone());
    // Each pair costs as many steps as the smaller of the two has words.
    let sizes = |blocks: &[Block]| blocks.iter().map(|b| b.words.len() + 1).sum::<usize>();
    let work = (sizes(&old) * new.len()).min(sizes(&new) * old.len());
    let pairs = if work > MOST_WORDS {
        Vec::new()
    } else {
        pairs(base, side, &old, &new)
    };
    // Where the blocks up to here end, as blocks and as lines.
    let (mut x, mut y) = (0, 0);
    let (mut from, mut to) = (all.base.start, all.side.start);
    for (i, j) in pairs.into_iter().chain([(old.len(), new.len())]) {
        let end = |blocks: &[Block], at: usize, all: &Range<usize>| {
            blocks.get(at).map_or(all.end, |block| block.lines.start)
        };
        let (old_end, new_end) = (end(&old, i, &all.base), end(&new, j, &all.side));
        if i - x == j - y {
            // As many new blocks as old ones: they took their places.
            for (x, y) in old[x..i].iter().zip(&new[y..j]) {
                let (from, to) = (x.lines.clone(), y.lines.clone());
                push(base, side, from, to, How::Replaced, out);
            }
        } else {
            push(base, side, from..old_end, to..new_end, How::Whole, out);
        }
        if let (Some(old), Some(new)) = (old.get(i), new.get(j)) {
            let (old, new) = (old.lines.clone(), new.lines.clone());
            (from, to) = (old.end, new.end);
            push(base, side, old, new, How::Reworded, out);
        }
        (x, y) = (i + 1, j + 1);
    }
}

/// The blocks that are clearly one block reworded, in order.
fn pairs(base: &[&str], side: &[&str], old: &[Block], new: &[Block]) -> Vec<(usize, usize)> {
    let text = |lines: &[&str], block: &Block| lines[block.lines.clone()].concat();
    let no_words = |x: &Block, y: &Block| {
        x.count == 0 && y.count == 0 && text(base, x).trim() == text(side, y).trim()
    };
    let score: Vec<Vec<usize>> = old
        .iter()
        .map(|x| new.iter().map(|y| shared(x, y, None)).collect())
        .collect();
    let mut found = Vec::new();
    for (i, x) in old.iter().enumerate() {
        // Blank lines at the start of both.
        if i == 0 && x.count == 0 && new.first().is_some_and(|y| no_words(x, y)) {
            found.push((0, 0));
            continue;
        }
        let Some(j) = (0..new.len()).max_by_key(|j| score[i][*j]) else {
            continue;
        };
        let best = score[i][j];
        let is_best = (0..new.len()).all(|k| k == j || score[i][k] < best)
            && (0..old.len()).all(|k| k == i || score[k][j] < best);
        // Words of the old block that are only in another new one: it was
        // split, and an edit in it may belong to either part. Not when that new
        // one is more like another old block.
        let left = |k: usize| shared(x, &new[k], Some(&new[j]));
        let is_whole = (0..new.len()).all(|k| {
            k == j
                || score[i][k] * 4 <= best
                || left(k) * 4 <= best
                || score.iter().any(|others| others[k] > score[i][k])
        });
        // Half of the old words are there, or the new block has no others.
        let is_same = best * 2 >= x.count || (best == new[j].count && best > 1);
        if is_same && best > 0 && is_best && is_whole {
            found.push((i, j));
        }
    }
    // Two that cross were moved.
    let crossed: Vec<bool> = found
        .iter()
        .map(|x| found.iter().any(|y| (x.0 < y.0) != (x.1 < y.1) && x != y))
        .collect();
    let mut crossed = crossed.into_iter();
    found.retain(|_| !crossed.next().unwrap_or(false));
    found
}

/// Adds one edit, without the lines at its ends that did not change.
fn push(
    base: &[&str],
    side: &[&str],
    mut from: Range<usize>,
    mut to: Range<usize>,
    how: How,
    out: &mut Vec<LineEdit>,
) {
    while !from.is_empty() && !to.is_empty() && base[from.start] == side[to.start] {
        from.start += 1;
        to.start += 1;
    }
    while !from.is_empty() && !to.is_empty() && base[from.end - 1] == side[to.end - 1] {
        from.end -= 1;
        to.end -= 1;
    }
    if !from.is_empty() || !to.is_empty() {
        out.push(LineEdit {
            edit: Edit {
                base: from,
                side: to,
            },
            how,
            inside: Vec::new(),
        });
    }
}

/// Looks inside each edit by line, and finds the text that moved.
pub(crate) fn changes(base: &[&str], side: &[&str], mut edits: Vec<LineEdit>) -> Changes {
    for line in &mut edits {
        let before = pieces(&base[line.edit.base.clone()]);
        let after = pieces(&side[line.edit.side.clone()]);
        line.inside = match line.how {
            How::Reworded => word_edits(&before, &after),
            How::Replaced => vec![replacement(&before, &after)],
            How::Whole => vec![Edit {
                base: 0..before.len(),
                side: 0..after.len(),
            }],
        };
    }
    let mut spans = moved_words(base, side, &edits);
    spans.extend(moved_lines(base, side, &edits));
    spans.sort_unstable();
    let mut moved: Vec<(Place, Place)> = Vec::new();
    for (start, end) in spans {
        match moved.last_mut() {
            Some(last) if start <= last.1 => last.1 = last.1.max(end),
            _ => moved.push((start, end)),
        }
    }
    Changes { edits, moved }
}

impl Changes {
    /// Whether an edit of the other side at these places touches text that
    /// moved.
    pub(crate) fn moved_at(&self, start: Place, end: Place) -> bool {
        let next = self.moved.partition_point(|moved| moved.1 < start);
        self.moved.get(next).is_some_and(|moved| moved.0 <= end)
    }
}

/// The pieces of some lines.
pub(crate) fn pieces<'a>(lines: &[&'a str]) -> Vec<&'a str> {
    lines.iter().copied().flat_map(tokens).collect()
}

/// The place of each piece of the lines `range`, and of their end.
pub(crate) fn places(lines: &[&str], range: &Range<usize>) -> Vec<Place> {
    range
        .clone()
        .flat_map(|line| (0..tokens(lines[line]).len()).map(move |at| (line, at)))
        .chain([(range.end, 0)])
        .collect()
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

/// An edit that removes or adds words of the text.
struct Part<'a> {
    /// The edit by line it is in, and how many runs of words that stayed are
    /// before it there.
    line: usize,
    nth: usize,
    old: Vec<&'a str>,
    new: Vec<&'a str>,
    /// Its place, up to the next word or the end of the line: what is added
    /// after a sentence belongs to it.
    span: (Place, Place),
}

fn parts<'a>(base: &[&'a str], side: &[&'a str], edits: &[LineEdit]) -> Vec<Part<'a>> {
    // Each piece of some lines, or nothing for one that is no word of the text.
    let words = |lines: &[&'a str]| -> Vec<Option<&'a str>> {
        let of_line = |line: &'a str| {
            let start = text_start(line);
            let mut at = 0;
            tokens(line).into_iter().map(move |token| {
                at += token.len();
                (at > start && is_word_token(token)).then_some(token)
            })
        };
        lines.iter().copied().flat_map(of_line).collect()
    };
    let mut out = Vec::new();
    for (line, edit) in edits.iter().enumerate() {
        let lines = &base[edit.edit.base.clone()];
        let (before, after) = (words(lines), words(&side[edit.edit.side.clone()]));
        let (text, places) = (pieces(lines), places(base, &edit.edit.base));
        let (mut nth, mut at) = (0, 0);
        for inside in &edit.inside {
            let old: Vec<&str> = before[inside.base.clone()]
                .iter()
                .copied()
                .flatten()
                .collect();
            let new: Vec<&str> = after[inside.side.clone()]
                .iter()
                .copied()
                .flatten()
                .collect();
            if old.is_empty() && new.is_empty() {
                continue;
            }
            nth += usize::from(before[at..inside.base.start].iter().any(Option::is_some));
            at = inside.base.end;
            let mut end = inside.base.end;
            while end < text.len() && !is_word_token(text[end]) {
                end += 1;
                if text[end - 1] == "\n" {
                    break;
                }
            }
            let span = (places[inside.base.start], places[end]);
            out.push(Part {
                line,
                nth,
                old,
                new,
                span,
            });
        }
    }
    out
}

/// The places that words went between: a single word that each text has once,
/// if the two are near, or two words in a row that were taken away once and
/// added once.
fn moved_words(base: &[&str], side: &[&str], edits: &[LineEdit]) -> Vec<(Place, Place)> {
    let parts = parts(base, side, edits);
    let [one_base, one_side] = [base, side].map(|lines| only_once(words_of(lines)));
    let two_old = only_once(parts.iter().flat_map(|part| two(&part.old)));
    let two_new = only_once(parts.iter().flat_map(|part| two(&part.new)));
    let mut from: HashMap<(&str, &str), usize> = HashMap::new();
    let mut from_word: HashMap<&str, usize> = HashMap::new();
    for (i, part) in parts.iter().enumerate() {
        from.extend(
            two(&part.old)
                .filter(|w| two_old.contains(w))
                .map(|w| (w, i)),
        );
        let once = part.old.iter().filter(|w| one_base.contains(*w));
        from_word.extend(once.map(|w| (*w, i)));
    }
    let mut out = Vec::new();
    for (j, to) in parts.iter().enumerate() {
        let is_near = |i: usize| {
            let from = &parts[i];
            from.line.abs_diff(to.line) <= NEAR
                && (from.line != to.line || from.nth.abs_diff(to.nth) <= NEAR)
        };
        let pairs = two(&to.new)
            .filter(|w| two_new.contains(w))
            .filter_map(|w| from.get(&w));
        let words = to
            .new
            .iter()
            .filter(|w| one_side.contains(*w))
            .filter_map(|w| from_word.get(w))
            .filter(|i| is_near(**i));
        for i in pairs.chain(words).copied().filter(|i| *i != j) {
            push_moved(parts[i].span, to.span, is_near(i), &mut out);
        }
    }
    out
}

/// The places that whole lines went between, but for their marks.
fn moved_lines(base: &[&str], side: &[&str], edits: &[LineEdit]) -> Vec<(Place, Place)> {
    // The lines of each text that were taken away, with the edit that did it.
    let mut from: HashMap<&str, Vec<(usize, usize)>> = HashMap::new();
    for (i, edit) in edits.iter().enumerate() {
        for at in edit.edit.base.clone() {
            from.entry(base[at][text_start(base[at])..].trim())
                .or_default()
                .push((i, at));
        }
    }
    let mut out = Vec::new();
    for (j, edit) in edits.iter().enumerate() {
        let to = ((edit.edit.base.start, 0), (edit.edit.base.end, 0));
        for line in &side[edit.edit.side.clone()] {
            let text = line[text_start(line)..].trim();
            let Some(from) = from
                .get(text)
                .filter(|_| tokens(text).into_iter().any(is_word_token))
            else {
                continue;
            };
            // The nearest before and after. There can be many with one text.
            let before = from.partition_point(|(i, _)| *i < j);
            let after = from.partition_point(|(i, _)| *i <= j);
            let nearest = [before.checked_sub(1), Some(after)];
            for (i, at) in nearest.into_iter().flatten().filter_map(|n| from.get(n)) {
                let is_near = i.abs_diff(j) <= NEAR;
                push_moved(((*at, 0), (at + 1, 0)), to, is_near, &mut out);
            }
        }
    }
    out
}

/// Two edits of a side with no more than this from one to the other are near.
const NEAR: usize = 2;

/// Adds the two places. When they are near, what is between them counts too:
/// there the lines may be matched another way than they were edited.
fn push_moved(
    from: (Place, Place),
    to: (Place, Place),
    is_near: bool,
    out: &mut Vec<(Place, Place)>,
) {
    if is_near {
        out.push((from.0.min(to.0), from.1.max(to.1)));
    } else {
        out.extend([from, to]);
    }
}

fn two<'a>(words: &[&'a str]) -> impl Iterator<Item = (&'a str, &'a str)> {
    words.windows(2).map(|pair| (pair[0], pair[1]))
}

fn only_once<T: std::hash::Hash + Eq + Copy>(all: impl Iterator<Item = T>) -> HashSet<T> {
    let mut counts: HashMap<T, usize> = HashMap::new();
    for one in all {
        *counts.entry(one).or_default() += 1;
    }
    counts
        .into_iter()
        .filter_map(|(one, count)| (count == 1).then_some(one))
        .collect()
}
