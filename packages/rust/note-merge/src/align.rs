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

use crate::edits::{Edit, edits};
use crate::tokens::{is_space, is_word_token, starts_block, tokens};

/// Lines of the base that became lines of a side.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LineEdit {
    pub edit: Edit,
    pub how: How,
    /// Whether some of the text went to or came from another edit.
    pub moved: bool,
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

/// More pairs of blocks than this in one place are not compared.
const MOST_PAIRS: usize = 10_000;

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
                moved: false,
            }));
        } else {
            matched(base, side, &all, &mut out);
        }
    }
    mark_moved(base, side, &mut out);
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
pub(crate) fn marker(line: &str) -> usize {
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

fn words_of<'a>(lines: &[&'a str]) -> impl Iterator<Item = &'a str> {
    lines
        .iter()
        .flat_map(|line| {
            let text = &line[marker(line)..];
            let boxed = ["[ ] ", "[x] ", "[X] "]
                .iter()
                .find_map(|x| text.strip_prefix(x));
            tokens(boxed.unwrap_or(text))
        })
        .filter(|token| is_word_token(token))
}

/// How many words of `old` are in `new`, leaving out those in `but`.
fn shared(old: &Block, new: &Block, but: Option<&Block>) -> usize {
    old.words
        .iter()
        .map(|(word, count)| {
            let of = |block: &Block| block.words.get(word).copied().unwrap_or(0);
            let left = count.saturating_sub(but.map_or(0, of));
            left.min(of(new))
        })
        .sum()
}

fn matched(base: &[&str], side: &[&str], all: &Edit, out: &mut Vec<LineEdit>) {
    let old = blocks(base, all.base.clone());
    let new = blocks(side, all.side.clone());
    let pairs = if old.len() * new.len() > MOST_PAIRS {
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
        // split, and an edit in it may belong to either part.
        let left = |k: usize| shared(x, &new[k], Some(&new[j]));
        let is_whole = (0..new.len()).all(|k| k == j || left(k) * 4 <= best);
        if best * 2 >= x.count && best > 0 && is_best && is_whole {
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
            moved: false,
        });
    }
}

/// Marks the edits by line that text went between.
fn mark_moved(base: &[&str], side: &[&str], edits: &mut [LineEdit]) {
    let old: Vec<Vec<&str>> = edits
        .iter()
        .map(|e| words_of(&base[e.edit.base.clone()]).collect())
        .collect();
    let new: Vec<Vec<&str>> = edits
        .iter()
        .map(|e| words_of(&side[e.edit.side.clone()]).collect())
        .collect();
    let all = [base, side].map(|lines| words_of(lines).collect::<Vec<_>>());
    for at in moves(&all[0], &all[1], &old, &new) {
        edits[at].moved = true;
    }
}

/// The edits that text went between: a word from one edit to one beside it, or
/// two words in a row to any other. `base` and `side` are all the words of the
/// two texts, `old` and `new` those of each edit. Only words that each text has
/// once are sure to be the same ones.
pub(crate) fn moves<'a>(
    base: &[&'a str],
    side: &[&'a str],
    old: &[Vec<&'a str>],
    new: &[Vec<&'a str>],
) -> HashSet<usize> {
    let mut out = HashSet::new();
    if old.len() < 2 {
        return out;
    }
    let [one_base, one_side] = [base, side].map(|words| only_once(words.iter().copied()));
    let [two_base, two_side] = [base, side].map(|words| only_once(two(words)));
    let mut from: HashMap<(&str, &str), usize> = HashMap::new();
    let mut from_word: HashMap<&str, usize> = HashMap::new();
    for (i, old) in old.iter().enumerate() {
        from.extend(two(old).filter(|w| two_base.contains(w)).map(|w| (w, i)));
        from_word.extend(
            old.iter()
                .filter(|w| one_base.contains(*w))
                .map(|w| (*w, i)),
        );
    }
    for (j, new) in new.iter().enumerate() {
        let far = two(new)
            .filter(|w| two_side.contains(w))
            .filter_map(|w| from.get(&w));
        let near = new
            .iter()
            .filter(|w| one_side.contains(*w))
            .filter_map(|w| from_word.get(w))
            .filter(|i| i.abs_diff(j) <= 2);
        for i in far.chain(near).filter(|i| **i != j) {
            out.extend([*i, j]);
        }
    }
    out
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
