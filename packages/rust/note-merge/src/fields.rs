//! Merging the fields of a record or of front matter, key by key.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use yaml_splice::{Mapping, Value};

use crate::Side;

/// How two different edits to one field merge.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[non_exhaustive]
pub enum FieldRule {
    /// The field holds one value. Two different edits are a clash.
    #[default]
    One,
    /// The field is a list whose order carries no meaning, such as tags. What
    /// either side added is kept, and what either side removed is gone. It is
    /// a clash when both replaced the same item, or both reordered the list,
    /// or a value is not a list of plain values without repeats.
    Set,
    /// The larger value wins, such as for `updated`. It compares two numbers,
    /// or two dates or times written in one format. Anything else is a clash,
    /// and so is a side that removed the field.
    Largest,
}

/// The rule for each field. A field with no rule is [`FieldRule::One`].
///
/// The default gives [`FieldRule::Set`] to the three lists Obsidian knows:
/// `tags`, `aliases` and `cssclasses`. Names are matched without regard to
/// case.
///
/// ```
/// use note_merge::{FieldRule, FieldRules};
///
/// let rules = FieldRules::default().with("updated", FieldRule::Largest);
/// assert_eq!(rules.get("Updated"), FieldRule::Largest);
/// assert_eq!(rules.get("tags"), FieldRule::Set);
/// assert_eq!(rules.get("title"), FieldRule::One);
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FieldRules(HashMap<String, FieldRule>);

impl Default for FieldRules {
    fn default() -> Self {
        Self::none()
            .with("tags", FieldRule::Set)
            .with("aliases", FieldRule::Set)
            .with("cssclasses", FieldRule::Set)
    }
}

impl FieldRules {
    /// No rules: every field is [`FieldRule::One`].
    pub fn none() -> Self {
        Self(HashMap::new())
    }

    /// Sets the rule for one field.
    #[must_use]
    pub fn with(mut self, field: &str, rule: FieldRule) -> Self {
        self.0.insert(field.to_lowercase(), rule);
        self
    }

    /// The rule for a field.
    pub fn get(&self, field: &str) -> FieldRule {
        self.0
            .get(&field.to_lowercase())
            .copied()
            .unwrap_or_default()
    }
}

/// What [`merge_fields`] made of two sets of fields.
#[derive(Debug, Clone, PartialEq)]
#[non_exhaustive]
pub struct FieldMerge {
    /// The merged fields, without those in `clashes`. Fields of the base come
    /// first, in its order.
    pub fields: Mapping,
    /// The fields that differ from the base, and whose edit each one is.
    pub changed: Vec<(String, Side)>,
    /// The fields the two sides changed in ways that cannot both hold.
    pub clashes: Vec<String>,
}

/// Merges two sets of fields that came from one base.
///
/// A field changed on one side takes that side's value. The same change on
/// both is taken once. Two different changes follow the field's rule. A field
/// that one side removed and the other changed is a clash, unless its rule is
/// [`FieldRule::Set`]: then the items the other side added are kept.
///
/// With no base, nothing says which side changed what. A field with a value on
/// one side only, or the same value on both, is taken. Two different values
/// are a clash, whatever the rule. A null, an empty text and an empty list
/// count as no value.
///
/// Swapping the sides gives the same fields, in an order that may differ.
///
/// ```
/// use note_merge::{FieldRules, merge_fields};
/// use yaml_splice::parse::parse_mapping;
///
/// let base = parse_mapping("status: draft\ntags: [a]\n")?;
/// let ours = parse_mapping("status: done\ntags: [a, b]\n")?;
/// let theirs = parse_mapping("status: draft\ntags: [a, c]\n")?;
///
/// let merge = merge_fields(Some(&base), &ours, &theirs, &FieldRules::default());
/// assert!(merge.clashes.is_empty());
/// assert_eq!(merge.fields, parse_mapping("status: done\ntags: [a, b, c]\n")?);
/// # Ok::<(), yaml_splice::parse::ParseError>(())
/// ```
pub fn merge_fields(
    base: Option<&Mapping>,
    ours: &Mapping,
    theirs: &Mapping,
    rules: &FieldRules,
) -> FieldMerge {
    let mut out = FieldMerge {
        fields: Mapping::new(),
        changed: Vec::new(),
        clashes: Vec::new(),
    };
    let mut seen = HashSet::new();
    let keys = base
        .iter()
        .flat_map(|m| m.keys())
        .chain(ours.keys())
        .chain(theirs.keys());
    for key in keys.filter(|key| seen.insert(*key)) {
        let (o, t) = (ours.get(key), theirs.get(key));
        let merged = match base {
            Some(base) => merge_field(base.get(key), o, t, rules.get(key)),
            None => first_contact(o, t),
        };
        let Some((value, side)) = merged else {
            out.clashes.push(key.to_string());
            continue;
        };
        if let Some(side) = side {
            out.changed.push((key.to_string(), side));
        }
        if let Some(value) = value {
            out.fields.insert(key, value);
        }
    }
    let twins = case_twins(&out.fields, ours, theirs);
    for key in twins {
        out.fields.remove(&key);
        out.changed.retain(|(changed, _)| *changed != key);
        out.clashes.push(key);
    }
    out
}

/// The value a field ends with (`None`: it is gone) and whose edit that is
/// (`None`: nobody's). No result at all is a clash.
type Merged = Option<(Option<Value>, Option<Side>)>;

fn merge_field(
    base: Option<&Value>,
    ours: Option<&Value>,
    theirs: Option<&Value>,
    rule: FieldRule,
) -> Merged {
    let take = |value: Option<&Value>, side| Some((value.cloned(), side));
    match (same(ours, base), same(theirs, base)) {
        (true, true) => take(base, None),
        (true, false) => take(theirs, Some(Side::Theirs)),
        (false, true) => take(ours, Some(Side::Ours)),
        (false, false) if same(ours, theirs) => take(ours, Some(Side::Both)),
        (false, false) => match rule {
            FieldRule::One => None,
            FieldRule::Set => {
                let merged = merge_set(items(base)?, items(ours)?, items(theirs)?)?;
                let gone = merged.is_empty() && (ours.is_none() || theirs.is_none());
                Some(((!gone).then_some(Value::Seq(merged)), Some(Side::Both)))
            }
            FieldRule::Largest => match compare(ours?, theirs?)? {
                Ordering::Less => take(theirs, Some(Side::Theirs)),
                _ => take(ours, Some(Side::Ours)),
            },
        },
    }
}

/// A field seen on both sides with no base.
fn first_contact(ours: Option<&Value>, theirs: Option<&Value>) -> Merged {
    let blank = |v: Option<&Value>| match v {
        None | Some(Value::Null) => true,
        Some(Value::Str(s)) => s.trim().is_empty(),
        Some(v) => v.is_empty_collection(),
    };
    let ours_wins = match (blank(ours), blank(theirs)) {
        _ if same(ours, theirs) => return Some((ours.cloned(), Some(Side::Both))),
        (false, false) => return None,
        (false, true) => true,
        (true, false) => false,
        // Two ways to write no value: the text decides, not which side is which.
        (true, true) => {
            theirs.is_none() || (ours.is_some() && format!("{ours:?}") < format!("{theirs:?}"))
        }
    };
    Some(if ours_wins {
        (ours.cloned(), Some(Side::Ours))
    } else {
        (theirs.cloned(), Some(Side::Theirs))
    })
}

/// Merged keys that differ only in case and that no single side has together,
/// such as `Tags` from one and `tags` from the other. Most readers would take
/// them for one field.
fn case_twins(merged: &Mapping, ours: &Mapping, theirs: &Mapping) -> Vec<String> {
    let mut by_name: HashMap<String, Vec<&str>> = HashMap::new();
    for key in merged.keys() {
        by_name.entry(key.to_lowercase()).or_default().push(key);
    }
    let mut out: Vec<String> = by_name
        .into_values()
        .filter(|keys| {
            let in_one = |side: &Mapping| keys.iter().all(|key| side.contains_key(key));
            keys.len() > 1 && !in_one(ours) && !in_one(theirs)
        })
        .flatten()
        .map(str::to_string)
        .collect();
    out.sort();
    out
}

/// The items of a list of plain values with no repeats. No value is no items.
fn items(value: Option<&Value>) -> Option<&[Value]> {
    let list = match value {
        None | Some(Value::Null) => &[],
        Some(value) => value.as_seq()?,
    };
    let plain = list.iter().all(|item| !item.is_collection());
    let repeats = list
        .iter()
        .enumerate()
        .any(|(i, item)| has(&list[..i], item));
    (plain && !repeats).then_some(list)
}

fn has(list: &[Value], item: &Value) -> bool {
    list.iter().any(|other| same(Some(other), Some(item)))
}

fn merge_set(base: &[Value], ours: &[Value], theirs: &[Value]) -> Option<Vec<Value>> {
    let without = |list: &[Value], other: &[Value]| -> Vec<Value> {
        list.iter().filter(|i| !has(other, i)).cloned().collect()
    };
    let (added_o, added_t) = (without(ours, base), without(theirs, base));
    let replaced = base.iter().any(|i| !has(ours, i) && !has(theirs, i));
    if replaced && !added_o.is_empty() && !added_t.is_empty() && !same_items(&added_o, &added_t) {
        return None;
    }
    let reordered = |side: &[Value]| {
        let kept = side.iter().filter(|i| has(base, i));
        let expected = base.iter().filter(|i| has(side, i));
        !kept.zip(expected).all(|(x, y)| same(Some(x), Some(y)))
    };
    // The list of one side is the start, so that an order it chose stays. With
    // no such order the text decides, not which side is which.
    let start_with_ours = match (reordered(ours), reordered(theirs)) {
        (true, true) => return None,
        (true, false) => true,
        (false, true) => false,
        (false, false) => format!("{ours:?}") <= format!("{theirs:?}"),
    };
    let (first, second, added) = if start_with_ours {
        (ours, theirs, added_t)
    } else {
        (theirs, ours, added_o)
    };
    let mut out: Vec<Value> = first
        .iter()
        .filter(|i| has(second, i) || !has(base, i))
        .cloned()
        .collect();
    let new = without(&added, first);
    out.extend(new);
    Some(out)
}

fn same_items(x: &[Value], y: &[Value]) -> bool {
    x.len() == y.len() && x.iter().all(|i| has(y, i))
}

/// Compares two numbers, or two dates or times in one format.
fn compare(x: &Value, y: &Value) -> Option<Ordering> {
    match (x, y) {
        (Value::Int(x), Value::Int(y)) => Some(x.cmp(y)),
        (Value::Float(x), Value::Float(y)) => x.partial_cmp(y),
        (Value::Str(x), Value::Str(y)) => {
            // `2026-12-26T10:30:00Z` as `0000-00-00T00:00:00Z`. No offset such
            // as `+02:00` gets through, because text order is wrong for those.
            let format = |s: &str| -> Option<String> {
                let shape = s.replace(|c: char| c.is_ascii_digit(), "0");
                let known = shape.starts_with("0000-00-00")
                    && shape
                        .chars()
                        .skip(10)
                        .all(|c| matches!(c, '0' | ':' | '.' | ' ' | 'T' | 'Z'));
                known.then_some(shape)
            };
            (format(x)? == format(y)?).then(|| x.cmp(y))
        }
        _ => None,
    }
}

/// Whether two values are the same. The order of keys in a mapping does not
/// count, the order of a list does, and not-a-number equals itself.
pub(crate) fn same(x: Option<&Value>, y: Option<&Value>) -> bool {
    match (x, y) {
        (Some(Value::Float(x)), Some(Value::Float(y))) => x == y || (x.is_nan() && y.is_nan()),
        (Some(Value::Seq(x)), Some(Value::Seq(y))) => {
            x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same(Some(x), Some(y)))
        }
        (Some(Value::Map(x)), Some(Value::Map(y))) => same_fields(x, y),
        _ => x == y,
    }
}

/// Whether two mappings hold the same fields, in any order.
pub(crate) fn same_fields(x: &Mapping, y: &Mapping) -> bool {
    x.len() == y.len() && x.iter().all(|(key, value)| same(Some(value), y.get(key)))
}
