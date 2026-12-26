//! Merging a front matter block: the fields decide, the text follows.
//!
//! The merge by key says which values are right. Then a text with exactly
//! those fields is looked for, first by merging the lines, which keeps
//! comments and quotes, and then by writing the changed fields into one side.
//! A text that would lose a comment is not taken.

use std::collections::{BTreeMap, BTreeSet};

use yaml_splice::parse::{Parsed, parse_with_spans};
use yaml_splice::{EditOptions, FieldEdit, Mapping, PathSegment, Value, edit_yaml_with};

use crate::fields::{FieldRules, merge_fields, same, same_fields};
use crate::text::merge_text;
use crate::{Change, Clash, Excerpt, Place, Reason, Side};

/// The merged block and what changed, or why there is none.
pub(crate) type BlockMerge = Result<(Option<String>, Vec<Change>), Vec<Clash>>;

/// A block read: its text and its fields.
struct Block<'a> {
    text: &'a str,
    fields: Mapping,
    parsed: Parsed,
}

impl<'a> Block<'a> {
    fn read(text: &'a str) -> Option<Self> {
        let parsed = parse_with_spans(text).ok()?;
        let fields = match &parsed.root {
            Value::Map(fields) => fields.clone(),
            Value::Null => Mapping::new(),
            _ => return None,
        };
        Some(Self {
            text,
            fields,
            parsed,
        })
    }

    /// A field as it is written, `key: value`.
    fn excerpt(&self, key: &str) -> Option<Excerpt> {
        let span = self.parsed.top_level.iter().find(|span| span.key == key)?;
        let end = span.value_range.end.max(span.assign_end);
        Some(Excerpt {
            line: line_at(self.text, span.key_range.start),
            text: self.text[span.key_range.start..end].to_string(),
        })
    }
}

/// The line of a place in the block, counted in the note: the opening fence
/// is line 1.
fn line_at(text: &str, at: usize) -> usize {
    text[..at].matches('\n').count() + 2
}

/// Merges three blocks, each the lines between the fences with their line
/// breaks. `None` is a note with no block. `ours` and `theirs` here are the
/// sides in the caller's fixed order.
pub(crate) fn merge_block(
    base: Option<&str>,
    ours: Option<&str>,
    theirs: Option<&str>,
    rules: &FieldRules,
) -> BlockMerge {
    if ours == theirs || theirs == base {
        let side = if ours == theirs {
            Side::Both
        } else {
            Side::Ours
        };
        return Ok((ours.map(str::to_string), one_sided(base, ours, side)));
    }
    if ours == base {
        return Ok((
            theirs.map(str::to_string),
            one_sided(base, theirs, Side::Theirs),
        ));
    }
    let clash = |reason| {
        let whole = |text: Option<&str>| {
            text.map(|text| Excerpt {
                line: 2,
                text: text.to_string(),
            })
        };
        vec![Clash {
            reason,
            place: Place::FrontMatter,
            base: whole(base),
            ours: whole(ours),
            theirs: whole(theirs),
        }]
    };
    let (Some(ours_text), Some(theirs_text)) = (ours, theirs) else {
        return Err(clash(Reason::RemovedAndChanged));
    };
    let read = [base.unwrap_or_default(), ours_text, theirs_text].map(Block::read);
    let [Some(base_block), Some(ours_block), Some(theirs_block)] = read else {
        return Err(clash(Reason::UnreadableFrontMatter));
    };

    let merged = merge_fields(
        Some(&base_block.fields),
        &ours_block.fields,
        &theirs_block.fields,
        rules,
    );
    if !merged.clashes.is_empty() {
        let clashes = merged.clashes.into_iter().map(|key| {
            let [base, ours, theirs] =
                [&base_block, &ours_block, &theirs_block].map(|block| block.excerpt(&key));
            Clash {
                reason: match (&ours, &theirs) {
                    (Some(_), Some(_)) => Reason::BothChanged,
                    // Two spellings of one name, one on each side.
                    _ if base.is_none() => Reason::BothChanged,
                    _ => Reason::RemovedAndChanged,
                },
                place: Place::Field(key),
                base,
                ours,
                theirs,
            }
        });
        return Err(clashes.collect());
    }

    let texts = [base_block.text, ours_block.text, theirs_block.text];
    let expected_comments = merged_comments(texts);
    let right = |text: &String| {
        Block::read(text).is_some_and(|block| same_fields(&block.fields, &merged.fields))
            && comments(text) == expected_comments
    };
    let by_text = || {
        let whole = Vec::new();
        let merge = merge_text(texts[0], texts[1], texts[2], [&whole; 3]);
        merge.clashes.is_empty().then_some(merge.text)
    };
    let text = by_text()
        .filter(right)
        .or_else(|| write_fields(&ours_block, &merged.fields).filter(right))
        .or_else(|| write_fields(&theirs_block, &merged.fields).filter(right))
        .ok_or_else(|| clash(Reason::FrontMatterText))?;

    let Some(result) = Block::read(&text) else {
        return Err(clash(Reason::FrontMatterText));
    };
    let mut changes: Vec<Change> = merged
        .changed
        .into_iter()
        .map(|(key, side)| field_change(&base_block, &result, key, side))
        .collect();
    for (side, block) in [(Side::Ours, &ours_block), (Side::Theirs, &theirs_block)] {
        changes.extend(comment_change(base_block.text, block.text, side));
    }
    Ok((Some(text), changes))
}

/// The changes of a block that only one side changed, or both the same way.
fn one_sided(base: Option<&str>, after: Option<&str>, side: Side) -> Vec<Change> {
    if base == after {
        return Vec::new();
    }
    let (before, now) = (base.unwrap_or_default(), after.unwrap_or_default());
    let whole = || {
        vec![Change {
            side,
            place: Place::FrontMatter,
            line: 1,
            before: before.to_string(),
            after: now.to_string(),
        }]
    };
    let (Some(from), Some(to)) = (Block::read(before), Block::read(now)) else {
        return whole();
    };
    let keys: BTreeSet<&str> = from.fields.keys().chain(to.fields.keys()).collect();
    let mut changes: Vec<Change> = keys
        .into_iter()
        .filter(|key| !same(from.fields.get(key), to.fields.get(key)))
        .map(|key| field_change(&from, &to, key.to_string(), side))
        .collect();
    changes.extend(comment_change(before, now, side));
    // Only quotes, order or spacing changed, or the block itself came or went.
    if changes.is_empty() { whole() } else { changes }
}

fn field_change(base: &Block<'_>, merged: &Block<'_>, key: String, side: Side) -> Change {
    let after = merged.excerpt(&key);
    Change {
        side,
        line: after.as_ref().map_or(1, |excerpt| excerpt.line),
        before: base.excerpt(&key).map(|e| e.text).unwrap_or_default(),
        after: after.map(|e| e.text).unwrap_or_default(),
        place: Place::Field(key),
    }
}

fn comment_change(base: &str, after: &str, side: Side) -> Option<Change> {
    let (before, now) = (comments(base), comments(after));
    let only = |x: &BTreeMap<String, usize>, y: &BTreeMap<String, usize>| {
        x.iter()
            .filter(|(text, count)| y.get(*text) != Some(count))
            .map(|(text, _)| text.clone())
            .collect::<Vec<_>>()
            .join("\n")
    };
    (before != now).then(|| Change {
        side,
        place: Place::FrontMatter,
        line: 1,
        before: only(&before, &now),
        after: only(&now, &before),
    })
}

/// Writes `fields` into a block, changing only the fields that differ.
fn write_fields(block: &Block<'_>, fields: &Mapping) -> Option<String> {
    let removed = block
        .fields
        .keys()
        .filter(|key| !fields.contains_key(key))
        .map(|key| FieldEdit::Remove {
            key: key.to_string(),
        });
    let set = fields
        .iter()
        .filter(|(key, value)| !same(block.fields.get(key), Some(value)))
        .flat_map(|(key, value)| {
            item_edits(key, block.fields.get(key), value).unwrap_or_else(|| {
                vec![FieldEdit::Set {
                    key: key.to_string(),
                    value: value.clone(),
                }]
            })
        });
    let edits: Vec<FieldEdit> = removed.chain(set).collect();
    let options = EditOptions::default().case_sensitive(true);
    let outcome = edit_yaml_with(block.text.as_bytes(), &edits, &options).ok()?;
    String::from_utf8(outcome.bytes).ok()
}

/// The edits that turn one list into another by removing items and adding some
/// at the end, so that `[a, b]` stays on one line and a comment beside an item
/// stays. `None` when it takes more than that.
fn item_edits(key: &str, from: Option<&Value>, to: &Value) -> Option<Vec<FieldEdit>> {
    let (from, to) = (from?.as_seq()?, to.as_seq()?);
    let is_in = |list: &[Value], item: &Value| list.iter().any(|x| same(Some(x), Some(item)));
    let kept: Vec<&Value> = from.iter().filter(|item| is_in(to, item)).collect();
    let in_order =
        kept.len() <= to.len() && kept.iter().zip(to).all(|(x, y)| same(Some(x), Some(y)));
    if !in_order {
        return None;
    }
    let path = |index: usize| vec![PathSegment::from(key), PathSegment::from(index)];
    let removed = (0..from.len())
        .rev()
        .filter(|i| !is_in(to, &from[*i]))
        .map(|i| FieldEdit::RemovePath { path: path(i) });
    let added = (kept.len()..to.len()).map(|i| FieldEdit::SetPath {
        path: path(i),
        value: to[i].clone(),
    });
    Some(removed.chain(added).collect())
}

/// Everything in a block that may be a comment, with how often it is there: a
/// `#` at the start of a line or after white space, to the end of the line. A
/// `#` inside a quoted text counts too. That can only make the merge refuse
/// more, never lose a comment.
fn comments(text: &str) -> BTreeMap<String, usize> {
    let mut out = BTreeMap::new();
    for line in text.lines() {
        let mut before = ' ';
        for (at, c) in line.char_indices() {
            if c == '#' && before.is_whitespace() {
                *out.entry(line[at..].trim_end().to_string()).or_insert(0) += 1;
                break;
            }
            before = c;
        }
    }
    out
}

/// The comments a merged block must have: each one's count merged three ways.
fn merged_comments([base, ours, theirs]: [&str; 3]) -> BTreeMap<String, usize> {
    let [base, ours, theirs] = [base, ours, theirs].map(comments);
    let texts: BTreeSet<&String> = base
        .keys()
        .chain(ours.keys())
        .chain(theirs.keys())
        .collect();
    texts
        .into_iter()
        .filter_map(|text| {
            let [b, o, t] = [&base, &ours, &theirs].map(|m| m.get(text).copied().unwrap_or(0));
            let count = if o == t || t == b {
                o
            } else if o == b {
                t
            } else {
                (o + t).saturating_sub(b)
            };
            (count > 0).then(|| (text.clone(), count))
        })
        .collect()
}
