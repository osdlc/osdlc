//! What each side changed, lined up over the base.
//!
//! `diffy` finds the edits of one side. This module puts the edits of both
//! sides in order and groups those that touch.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::ops::Range;

use diffy::{DiffOptions, Line};

/// Which of the two changed texts, in the order they were given.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Side {
    A,
    B,
}

/// Who changed a group.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Who {
    A,
    B,
    /// Both sides, to the same text.
    Same,
    /// Both sides, to different texts.
    Clash,
}

/// Edits that touch, as one run of the base and what each side has there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Group {
    pub who: Who,
    pub base: Range<usize>,
    pub a: Range<usize>,
    pub b: Range<usize>,
}

/// One replaced run: `base` in the base became `side` in the changed text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Edit {
    pub base: Range<usize>,
    pub side: Range<usize>,
}

/// Gives each distinct piece a number. `diffy` compares lines, so a list of
/// pieces is handed to it as one number a line, and the same code then serves
/// lines and words.
#[derive(Default)]
struct Numbers<'a>(HashMap<&'a str, usize>);

impl<'a> Numbers<'a> {
    fn lines(&mut self, pieces: &[&'a str]) -> String {
        let mut out = String::new();
        for piece in pieces {
            let next = self.0.len();
            let number = *self.0.entry(piece).or_insert(next);
            // Writing to a String cannot fail.
            let _ = writeln!(out, "{number}");
        }
        out
    }
}

/// The edits that turn `base` into `side`, in order. No two of them touch.
pub(crate) fn edits(base: &[&str], side: &[&str]) -> Vec<Edit> {
    let mut numbers = Numbers::default();
    let (from, to) = (numbers.lines(base), numbers.lines(side));
    if from == to {
        return Vec::new();
    }
    let mut options = DiffOptions::new();
    // Every unchanged line is context, so the patch is one hunk from the
    // start and counting its lines gives the positions.
    options.set_context_len(base.len() + side.len());
    let patch = options.create_patch(&from, &to);

    let mut out: Vec<Edit> = Vec::new();
    let (mut at_base, mut at_side) = (0, 0);
    let mut open = false;
    for line in patch.hunks().iter().flat_map(|hunk| hunk.lines()) {
        if let Line::Context(_) = line {
            at_base += 1;
            at_side += 1;
            open = false;
            continue;
        }
        if !open {
            out.push(Edit {
                base: at_base..at_base,
                side: at_side..at_side,
            });
            open = true;
        }
        match line {
            Line::Delete(_) => at_base += 1,
            _ => at_side += 1,
        }
        if let Some(edit) = out.last_mut() {
            edit.base.end = at_base;
            edit.side.end = at_side;
        }
    }
    out
}

/// The edits by line, with text added below a blank line in one form.
///
/// When a side rewords a line and adds a paragraph under it, a diff may match
/// the blank line of the base to the one after the new paragraph. The new
/// paragraph is then part of the reworded line, and would come before a
/// paragraph that the other side added at the same place. Here it is an edit of
/// its own, after the blank line of the base.
pub(crate) fn line_edits(base: &[&str], side: &[&str]) -> Vec<Edit> {
    let found = edits(base, side);
    let mut out: Vec<Edit> = Vec::new();
    for edit in found {
        if let Some(last) = out.last_mut()
            && last.base.end == edit.base.start
        {
            last.base.end = edit.base.end;
            last.side.end = edit.side.end;
        } else {
            out.push(edit);
        }
        let last = out.len() - 1;
        let edit = out[last].clone();
        let Some(kept) = base
            .get(edit.base.end)
            .filter(|kept| kept.trim().is_empty())
        else {
            continue;
        };
        let blank = edit.side.clone().skip(1).find(|at| side[*at] == *kept);
        if let Some(blank) = blank.filter(|_| !edit.base.is_empty()) {
            let after = edit.base.end + 1;
            out[last].side.end = blank;
            out.push(Edit {
                base: after..after,
                side: blank + 1..edit.side.end + 1,
            });
        }
    }
    out
}

/// The pieces of some lines of the base and of one side, and the edits between
/// them. `lines` are the edits by line, and only inside each of those are the
/// pieces compared: a line that the side kept stays matched to itself, however
/// much the line beside it looks like it.
pub(crate) fn edits_inside<'a>(
    base: (&[&'a str], Range<usize>),
    side: (&[&'a str], Range<usize>),
    lines: &[Edit],
    cut: impl Fn(&'a str) -> Vec<&'a str>,
) -> (Vec<&'a str>, Vec<&'a str>, Vec<Edit>) {
    let pieces =
        |lines: &[&'a str]| -> Vec<&'a str> { lines.iter().copied().flat_map(&cut).collect() };
    let (mut base_out, mut side_out) = (Vec::new(), Vec::new());
    let mut out = Vec::new();
    let mut at = base.1.start;
    let inside = |edit: &&Edit| edit.base.start >= base.1.start && edit.base.end <= base.1.end;
    let inside_side = |edit: &&Edit| edit.side.start >= side.1.start && edit.side.end <= side.1.end;
    for line in lines.iter().filter(inside).filter(inside_side) {
        let kept = pieces(&base.0[at..line.base.start]);
        base_out.extend(&kept);
        side_out.extend(&kept);
        at = line.base.end;
        let old = pieces(&base.0[line.base.clone()]);
        let new = pieces(&side.0[line.side.clone()]);
        let (from, to) = (base_out.len(), side_out.len());
        out.extend(edits(&old, &new).into_iter().map(|e| Edit {
            base: from + e.base.start..from + e.base.end,
            side: to + e.side.start..to + e.side.end,
        }));
        base_out.extend(old);
        side_out.extend(new);
    }
    let kept = pieces(&base.0[at..base.1.end]);
    base_out.extend(&kept);
    side_out.extend(&kept);
    slide_to_lines(&base_out, &side_out, &mut out);
    (base_out, side_out, out)
}

/// Moves each edit that only adds or only removes to where it is whole lines,
/// if it can be read so. A diff may give a line added below another as
/// `line break, line` or as `line, line break`, and both sides must give the
/// same place for the same thing.
fn slide_to_lines(base: &[&str], side: &[&str], edits: &mut [Edit]) {
    for i in 0..edits.len() {
        let before = if i == 0 { 0 } else { edits[i - 1].base.end + 1 };
        let after = edits.get(i + 1).map_or(base.len(), |e| e.base.start - 1);
        let edit = &edits[i];
        let (text, range) = match (edit.base.is_empty(), edit.side.is_empty()) {
            (true, false) => (side, edit.side.clone()),
            (false, true) => (base, edit.base.clone()),
            _ => continue,
        };
        let at_line = |start: usize| start == 0 || text[start - 1] == "\n";
        let back = (0..=edit.base.start.saturating_sub(before))
            .take_while(|n| *n == 0 || text[range.start - n] == text[range.end - n])
            .find(|n| at_line(range.start - n));
        let ahead = (0..=after.saturating_sub(edit.base.end))
            .take_while(|n| *n == 0 || text[range.start + n - 1] == text[range.end + n - 1])
            .find(|n| at_line(range.start + n));
        let edit = &mut edits[i];
        let shift = |range: &Range<usize>, back: usize, ahead: usize| {
            range.start - back + ahead..range.end - back + ahead
        };
        let (back, ahead) = match (back, ahead) {
            (_, Some(ahead)) => (0, ahead),
            (Some(back), None) => (back, 0),
            (None, None) => continue,
        };
        edit.base = shift(&edit.base, back, ahead);
        edit.side = shift(&edit.side, back, ahead);
    }
}

/// The edits of both sides in base order, those that touch as one group.
///
/// Two edits touch when no unchanged piece is between them. That includes two
/// insertions at one place, whose order nobody can know.
pub(crate) fn groups(edits_a: &[Edit], edits_b: &[Edit], a: &[&str], b: &[&str]) -> Vec<Group> {
    let (mut next_a, mut next_b) = (edits_a.iter().peekable(), edits_b.iter().peekable());
    // Where the last edit taken from each side ended, in the base and in that
    // side. Past it the two run in step.
    let (mut end_a, mut end_b) = ((0, 0), (0, 0));
    let mut out = Vec::new();

    loop {
        let start = match (next_a.peek(), next_b.peek()) {
            (None, None) => return out,
            (Some(e), None) | (None, Some(e)) => e.base.start,
            (Some(x), Some(y)) => x.base.start.min(y.base.start),
        };
        let a_start = end_a.1 + (start - end_a.0);
        let b_start = end_b.1 + (start - end_b.0);
        let mut end = start;
        let (mut by_a, mut by_b) = (false, false);
        loop {
            if let Some(e) = next_a.next_if(|e| e.base.start <= end) {
                end = end.max(e.base.end);
                end_a = (e.base.end, e.side.end);
                by_a = true;
            } else if let Some(e) = next_b.next_if(|e| e.base.start <= end) {
                end = end.max(e.base.end);
                end_b = (e.base.end, e.side.end);
                by_b = true;
            } else {
                break;
            }
        }
        let a_range = a_start..end_a.1 + (end - end_a.0);
        let b_range = b_start..end_b.1 + (end - end_b.0);
        let who = match (by_a, by_b) {
            (true, false) => Who::A,
            (false, _) => Who::B,
            (true, true) if a[a_range.clone()] == b[b_range.clone()] => Who::Same,
            (true, true) => Who::Clash,
        };
        out.push(Group {
            who,
            base: start..end,
            a: a_range,
            b: b_range,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chars(s: &str) -> Vec<&str> {
        s.split("").filter(|c| !c.is_empty()).collect()
    }

    fn found(base: &str, a: &str, b: &str) -> Vec<(Who, String, String, String)> {
        let (base, a, b) = (chars(base), chars(a), chars(b));
        groups(&edits(&base, &a), &edits(&base, &b), &a, &b)
            .into_iter()
            .map(|g| {
                (
                    g.who,
                    base[g.base].concat(),
                    a[g.a].concat(),
                    b[g.b].concat(),
                )
            })
            .collect()
    }

    fn group(who: Who, base: &str, a: &str, b: &str) -> (Who, String, String, String) {
        (who, base.into(), a.into(), b.into())
    }

    #[test]
    fn edits_apart_stay_apart() {
        assert_eq!(
            found("abcdef", "Xbcdef", "abcdYf"),
            [group(Who::A, "a", "X", "a"), group(Who::B, "e", "e", "Y")]
        );
    }

    #[test]
    fn edits_that_touch_are_one_clash() {
        assert_eq!(
            found("abc", "Xbc", "aYc"),
            [group(Who::Clash, "ab", "Xb", "aY")]
        );
    }

    #[test]
    fn two_insertions_at_one_place_are_a_clash() {
        assert_eq!(found("ab", "aXb", "aYb"), [group(Who::Clash, "", "X", "Y")]);
    }

    #[test]
    fn the_same_edit_on_both_sides_is_one_group() {
        assert_eq!(
            found("abc", "aXc", "aXc"),
            [group(Who::Same, "b", "X", "X")]
        );
    }

    #[test]
    fn a_deletion_over_an_edit_covers_it() {
        assert_eq!(
            found("abcde", "ae", "abXde"),
            [group(Who::Clash, "bcd", "", "bXd")]
        );
    }

    #[test]
    fn an_empty_base_and_an_emptied_side_work() {
        assert_eq!(found("", "x", ""), [group(Who::A, "", "x", "")]);
        assert_eq!(found("x", "", "x"), [group(Who::A, "x", "", "x")]);
        assert_eq!(found("", "", ""), []);
    }
}
