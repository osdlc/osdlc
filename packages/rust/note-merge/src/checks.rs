//! Checks on merged body text. Each finds a merge that applied cleanly and
//! still looks wrong.

use std::collections::HashMap;

use markdown_link::code::{CodeRules, FenceLine, Fences};

use crate::Reason;
use crate::text::{Piece, lines};

/// Which lines of a text are fenced code, fences included.
pub(crate) fn code_lines(text: &str) -> Vec<bool> {
    let mut fences = Fences::new(CodeRules::CommonMark);
    lines(text)
        .into_iter()
        .map(|line| {
            fences.line(line.trim_end_matches(['\n', '\r']).as_bytes()) != FenceLine::Outside
        })
        .collect()
}

/// Looks at a body merged from `a` and `b`. Gives what is wrong and where in
/// the merged text.
pub(crate) fn check_body(merged: &str, a: &str, b: &str) -> Option<(Reason, Piece)> {
    if !a.contains("<<<<<<<") && !b.contains("<<<<<<<") {
        // No side has markers, and the merge writes none.
    } else if let Some(marker) = conflict_marker(merged) {
        return Some((Reason::ConflictMarkers, marker));
    }
    if open_fence(merged) && !open_fence(a) && !open_fence(b) {
        let line = lines(merged).len().max(1);
        let text = String::new();
        return Some((Reason::OpenCodeFence, Piece { line, text }));
    }
    repeated_line(merged, a, b).map(|piece| (Reason::RepeatedText, piece))
}

/// Whether the text ends inside a code fence.
fn open_fence(text: &str) -> bool {
    let mut fences = Fences::new(CodeRules::CommonMark);
    for line in text.lines() {
        fences.line(line.as_bytes());
    }
    // Only an open fence makes a plain line at the margin code.
    fences.line(b"x") == FenceLine::Inside
}

/// The first line of a conflict that Git, or a tool like it, left behind.
fn conflict_marker(text: &str) -> Option<Piece> {
    let mut start = None;
    let mut middle = false;
    for (i, line) in text.lines().enumerate() {
        if line.starts_with("<<<<<<<") {
            start = Some((i, line));
            middle = false;
        } else if line.starts_with("=======") {
            middle = start.is_some();
        } else if let (true, Some((i, line)), true) = (middle, start, line.starts_with(">>>>>>>")) {
            return Some(Piece {
                line: i + 1,
                text: line.to_string(),
            });
        }
    }
    None
}

/// A line that no side has twice and the merged text does: both sides added
/// or moved the same text, to two places.
fn repeated_line(merged: &str, a: &str, b: &str) -> Option<Piece> {
    let count = |text| {
        let mut counts: HashMap<&str, usize> = HashMap::new();
        for line in str::lines(text).map(str::trim) {
            *counts.entry(line).or_default() += 1;
        }
        counts
    };
    let (in_a, in_b, in_merged) = (count(a), count(b), count(merged));
    let once = |side: &HashMap<&str, usize>, line| side.get(line).is_none_or(|n| *n < 2);
    merged.lines().enumerate().find_map(|(i, line)| {
        let line = line.trim();
        let repeated = in_merged.get(line).is_some_and(|n| *n > 1)
            && once(&in_a, line)
            && once(&in_b, line)
            && line.contains(char::is_alphanumeric);
        repeated.then(|| Piece {
            line: i + 1,
            text: line.to_string(),
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reason(merged: &str, a: &str, b: &str) -> Option<Reason> {
        check_body(merged, a, b).map(|(reason, _)| reason)
    }

    #[test]
    fn a_line_both_sides_put_in_two_places_is_found() {
        assert_eq!(
            reason("x\na\nx\n", "x\na\n", "a\nx\n"),
            Some(Reason::RepeatedText)
        );
        // One side already repeats it.
        assert_eq!(reason("x\na\nx\nb\n", "x\na\nx\n", "x\na\nb\n"), None);
        // A rule or an empty line is no text.
        assert_eq!(reason("---\na\n---\n", "---\na\n", "a\n---\n"), None);
    }

    #[test]
    fn a_fence_only_the_merge_leaves_open_is_found() {
        assert_eq!(
            reason("```\na\n", "a\n", "a\n"),
            Some(Reason::OpenCodeFence)
        );
        assert_eq!(reason("```\na\nb\n", "```\na\n", "a\nb\n"), None);
        assert_eq!(reason("```\na\n```\n", "a\n", "a\n"), None);
    }

    #[test]
    fn markers_of_an_old_conflict_are_found() {
        let old = "<<<<<<< ours\na\n=======\nb\n>>>>>>> theirs\n";
        assert_eq!(reason(old, old, "a\n"), Some(Reason::ConflictMarkers));
        // A setext heading is no conflict.
        assert_eq!(reason("Title\n=======\n", "Title\n=======\n", ""), None);
    }
}
