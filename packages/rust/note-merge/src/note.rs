//! Merging whole notes.

use std::borrow::Cow;

use frontmatter_lossless::{Split, compose, split};

use crate::checks::{check_body, code_lines};
use crate::edits;
use crate::fields::FieldRules;
use crate::frontmatter::merge_block;
use crate::text::{Piece, merge_text};
use crate::{Change, Clash, Conflict, Excerpt, Merged, Outcome, Place, Reason, Side, Source};

/// Merges two versions of a note over the version both started from.
///
/// `base` is the last version both sides had. Pass `None` when there is none,
/// such as for a daily note created on two devices. The two are then one note
/// if their texts are the same, and a conflict if not: with no base, nothing
/// says what either side changed.
///
/// See the [crate documentation](crate) for how it merges and what it
/// guarantees.
pub fn merge_notes(base: Option<&str>, ours: &str, theirs: &str, rules: &FieldRules) -> Outcome {
    let whole = |text: &str, source| {
        Outcome::Merged(Merged {
            text: text.to_string(),
            source,
            changes: Vec::new(),
        })
    };
    if ours == theirs {
        return whole(ours, Source::Same);
    }
    let Some(base) = base else {
        let excerpt = |text: &str| {
            Some(Excerpt {
                line: 1,
                text: text.to_string(),
            })
        };
        return conflict(
            None,
            ours,
            theirs,
            vec![Clash {
                reason: Reason::NoBase,
                place: Place::Note,
                base: None,
                ours: excerpt(ours),
                theirs: excerpt(theirs),
            }],
        );
    };
    if theirs == base {
        return whole(ours, Source::Ours);
    }
    if ours == base {
        return whole(theirs, Source::Theirs);
    }

    // The two sides are merged in an order that the texts decide, so that a
    // device that calls its own version "theirs" gets the same bytes.
    let swap = ours > theirs;
    let (a, b) = if swap { (theirs, ours) } else { (ours, theirs) };
    match merge_sides(base, a, b, rules) {
        Ok((text, mut changes)) => {
            if swap {
                for change in &mut changes {
                    change.side = change.side.swapped();
                }
            }
            Outcome::Merged(Merged {
                text,
                source: Source::Merge,
                changes,
            })
        }
        Err(mut clashes) => {
            if swap {
                for clash in &mut clashes {
                    std::mem::swap(&mut clash.ours, &mut clash.theirs);
                }
            }
            conflict(Some(base), ours, theirs, clashes)
        }
    }
}

fn conflict(base: Option<&str>, ours: &str, theirs: &str, clashes: Vec<Clash>) -> Outcome {
    Outcome::Conflict(Conflict {
        base: base.map(str::to_string),
        ours: ours.to_string(),
        theirs: theirs.to_string(),
        clashes,
    })
}

/// A value that at most one side changed, or both the same way. When both
/// changed it differently, `a` is taken.
fn pick<T: PartialEq>(base: T, a: T, b: T) -> T {
    if a == base { b } else { a }
}

fn merge_sides(
    base: &str,
    a: &str,
    b: &str,
    rules: &FieldRules,
) -> Result<(String, Vec<Change>), Vec<Clash>> {
    let crlf = shared_ending([base, a, b]);
    let [base, a, b] = [base, a, b].map(|text| match crlf {
        Some(_) => Cow::Owned(text.replace("\r\n", "\n")),
        None => Cow::Borrowed(text),
    });
    let (text, changes) = merge_split(&base, &a, &b, rules)?;
    let text = match crlf {
        Some(true) => text.replace('\n', "\r\n"),
        _ => text,
    };
    Ok((text, changes))
}

/// Whether the merged note gets `\r\n` line endings, when each text uses one
/// style throughout and one of them uses `\r\n`. The merge then runs on `\n`,
/// so that an editor that rewrote every line ending does not clash with every
/// edit. `None` leaves line endings as they are.
fn shared_ending(texts: [&str; 3]) -> Option<bool> {
    let mut styles = [None; 3];
    for (style, text) in styles.iter_mut().zip(texts) {
        let all = text.matches('\n').count();
        let crlf = text.matches("\r\n").count();
        if crlf != 0 && crlf != all {
            return None;
        }
        // A text with one line says nothing about its style.
        *style = (all > 0).then_some(crlf > 0);
    }
    if !styles.contains(&Some(true)) {
        return None;
    }
    let [base, a, b] = styles;
    let base = base.or(a).or(b)?;
    Some(pick(base, a.unwrap_or(base), b.unwrap_or(base)))
}

/// The lines between the fences, each with its line break.
fn block<'a>(text: &'a str, split: &Split<'_>) -> Option<&'a str> {
    split.yaml?;
    let end = split.yaml_range.end + usize::from(split.shape.close_sep);
    Some(&text[split.yaml_range.start..end])
}

fn merge_split(
    base: &str,
    a: &str,
    b: &str,
    rules: &FieldRules,
) -> Result<(String, Vec<Change>), Vec<Clash>> {
    let texts = [base, a, b];
    let splits = texts.map(split);
    let mut clashes = Vec::new();

    let blocks = [0, 1, 2].map(|i| block(texts[i], &splits[i]));
    let (merged_block, mut changes) = merge_block(blocks[0], blocks[1], blocks[2], rules)
        .unwrap_or_else(|found| {
            clashes.extend(found);
            (None, Vec::new())
        });

    let bodies = [splits[0].body, splits[1].body, splits[2].body];
    let code = bodies.map(code_lines);
    let body = merge_text(
        bodies[0],
        bodies[1],
        bodies[2],
        Some([&code[0], &code[1], &code[2]]),
    );
    // The lines above each body.
    let above = [0, 1, 2].map(|i| texts[i][..splits[i].body_start].matches('\n').count());
    clashes.extend(body.clashes.into_iter().map(|clash| {
        let excerpt = |piece: Piece, above| {
            Some(Excerpt {
                line: above + piece.line,
                text: piece.text,
            })
        };
        Clash {
            reason: if clash.base.text.is_empty() {
                Reason::BothAdded
            } else if clash.a.text.is_empty() || clash.b.text.is_empty() {
                Reason::RemovedAndChanged
            } else {
                Reason::BothChanged
            },
            place: Place::Body,
            base: excerpt(clash.base, above[0]),
            ours: excerpt(clash.a, above[1]),
            theirs: excerpt(clash.b, above[2]),
        }
    }));
    if !clashes.is_empty() {
        return Err(clashes);
    }

    let joined = bodies[1] != bodies[0] && bodies[2] != bodies[0] && bodies[1] != bodies[2];
    if let Some((reason, piece)) = joined
        .then(|| check_body(&body.text, bodies[1], bodies[2]))
        .flatten()
    {
        return Err(vec![found_in_body(reason, &piece, bodies, above)]);
    }

    let text = join(&splits, merged_block.as_deref(), &body.text);
    let read = split(&text);
    if block(&text, &read) != merged_block.as_deref() || read.body != body.text {
        return Err(vec![Clash {
            reason: Reason::NoteShape,
            place: Place::Note,
            base: None,
            ours: None,
            theirs: None,
        }]);
    }

    let above = text[..read.body_start].matches('\n').count();
    changes.extend(body.changes.into_iter().map(|change| Change {
        side: match change.side {
            Some(edits::Side::A) => Side::Ours,
            Some(edits::Side::B) => Side::Theirs,
            None => Side::Both,
        },
        place: Place::Body,
        line: above + change.line,
        before: change.before,
        after: change.after,
    }));
    Ok((text, changes))
}

/// A clash from a check on the merged body, with the line each version has.
fn found_in_body(reason: Reason, piece: &Piece, bodies: [&str; 3], above: [usize; 3]) -> Clash {
    let [base, ours, theirs] = [0, 1, 2].map(|i| {
        let at = bodies[i]
            .lines()
            .position(|line| !piece.text.is_empty() && line.trim() == piece.text)?;
        Some(Excerpt {
            line: above[i] + at + 1,
            text: piece.text.clone(),
        })
    });
    Clash {
        reason,
        place: Place::Body,
        base,
        ours,
        theirs,
    }
}

/// Puts a merged block and body together, with the framing of the side that
/// changed it.
fn join(splits: &[Split<'_>; 3], block: Option<&str>, body: &str) -> String {
    let [base, a, b] = splits;
    // A note with no block has no fences to go by.
    let mut shape = if a.yaml.is_some() { a.shape } else { b.shape };
    if a.yaml.is_some() && b.yaml.is_some() {
        let from = if base.yaml.is_some() {
            base.shape
        } else {
            a.shape
        };
        shape.open_eol = pick(from.open_eol, a.shape.open_eol, b.shape.open_eol);
        shape.close_eol = pick(from.close_eol, a.shape.close_eol, b.shape.close_eol);
    }
    shape.bom = pick(base.shape.bom, a.shape.bom, b.shape.bom);
    // `compose` writes the last line break of the block itself.
    let yaml = block.map(|block| block.strip_suffix('\n').unwrap_or(block));
    shape.close_sep = block.is_some_and(|block| block.ends_with('\n'));
    compose(yaml, body, shape)
}
