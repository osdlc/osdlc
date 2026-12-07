//! The check for an extra redaction pattern. [`Redactor::new`](super::Redactor::new)
//! runs it on each extra pattern. It needs nothing else, so a config loader
//! can run it to report a bad pattern at load.
//!
//! The shape check reads the pattern over UTF-16 code units, as the
//! TypeScript twin does, so both twins give one verdict on a shape. Whether a
//! pattern compiles is each engine's own answer: this crate compiles with the
//! `regex` crate, the twin with JavaScript's `RegExp`.

use std::sync::LazyLock;

use regex::Regex;

/// An inline modifier group's opening, such as `(?i:` or `(?-i:`. It also
/// matches an escaped `\(?i:`, which only makes the check stricter.
static MODIFIER_GROUP: LazyLock<Regex> = LazyLock::new(|| {
    #[allow(clippy::unwrap_used, reason = "a fixed pattern")]
    Regex::new(r"\(\?(?:[a-zA-Z]+(?:-[a-zA-Z]*)?|-[a-zA-Z]+):").unwrap()
});

/// A bounded repeat of at most this many times is cheap enough that its
/// inner variable-width quantifiers are allowed.
const SMALL_REPEAT_MAX: f64 = 3.0;

/// The start of a branch: a code-unit string, `*` when it could match many,
/// or empty for an empty branch.
type Start = Vec<u16>;

const ANY: u16 = b'*' as u16;

#[derive(Debug, Clone, Default)]
struct Group {
    unbounded: bool,
    variable: bool,
    overlapping: bool,
    starts: Vec<Start>,
    at_start: bool,
    body_start: usize,
}

fn new_group() -> Group {
    Group {
        at_start: true,
        ..Group::default()
    }
}

fn start_branch(group: &mut Group, token: Start) {
    if !group.at_start {
        return;
    }
    group.starts.push(token);
    group.at_start = false;
}

fn lower(start: &[u16]) -> Start {
    String::from_utf16(start)
        .map(|s| s.to_lowercase().encode_utf16().collect())
        .unwrap_or_else(|_| start.to_vec())
}

fn branches_overlap(group: &mut Group, caseless: bool) -> bool {
    if group.at_start && !group.starts.is_empty() {
        group.starts.push(Vec::new());
    }
    if group.starts.len() < 2 {
        return false;
    }
    let starts: Vec<Start> = if caseless {
        group.starts.iter().map(|s| lower(s)).collect()
    } else {
        group.starts.clone()
    };
    if starts.iter().any(|s| s.as_slice() == [ANY] || s.is_empty()) {
        return true;
    }
    let mut seen: Vec<&Start> = Vec::new();
    for s in &starts {
        if seen.contains(&s) {
            return true;
        }
        seen.push(s);
    }
    false
}

#[derive(Debug, Clone, Copy)]
struct Quantifier {
    end: usize,
    unbounded: bool,
    max: f64,
    variable: bool,
}

fn digits_at(s: &[u16], mut i: usize) -> (usize, String) {
    let start = i;
    while i < s.len() && (u16::from(b'0')..=u16::from(b'9')).contains(&s[i]) {
        i += 1;
    }
    (
        i,
        s[start..i]
            .iter()
            .map(|&u| char::from(u8::try_from(u).unwrap_or(b'0')))
            .collect(),
    )
}

/// The quantifier at `i` (after a group or atom).
fn quantifier_at(s: &[u16], i: usize) -> Option<Quantifier> {
    let c = *s.get(i)?;
    if c == u16::from(b'+') || c == u16::from(b'*') {
        return Some(Quantifier {
            end: i + 1,
            unbounded: true,
            max: f64::INFINITY,
            variable: false,
        });
    }
    if c == u16::from(b'?') {
        return Some(Quantifier {
            end: i + 1,
            unbounded: false,
            max: 1.0,
            variable: true,
        });
    }
    if c != u16::from(b'{') {
        return None;
    }
    // `^\{(\d+)(?:(,)(\d*))?\}`
    let (after_min, min_text) = digits_at(s, i + 1);
    if min_text.is_empty() {
        return None;
    }
    let min: f64 = min_text.parse().unwrap_or(f64::INFINITY);
    let (end, comma, max_text) = if s.get(after_min) == Some(&u16::from(b',')) {
        let (after_max, max_text) = digits_at(s, after_min + 1);
        if s.get(after_max) == Some(&u16::from(b'}')) {
            (after_max + 1, true, max_text)
        } else if s.get(after_min) == Some(&u16::from(b'}')) {
            (after_min + 1, false, String::new())
        } else {
            return None;
        }
    } else if s.get(after_min) == Some(&u16::from(b'}')) {
        (after_min + 1, false, String::new())
    } else {
        return None;
    };
    let unbounded = comma && max_text.is_empty();
    let max = if unbounded {
        f64::INFINITY
    } else if comma {
        max_text.parse().unwrap_or(f64::INFINITY)
    } else {
        min
    };
    Some(Quantifier {
        end,
        unbounded,
        max,
        variable: !unbounded && max > min,
    })
}

fn mark_quantifier(group: &mut Group, q: Option<Quantifier>) {
    if q.is_some_and(|q| q.unbounded) {
        group.unbounded = true;
    }
    if q.is_some_and(|q| q.variable) {
        group.variable = true;
    }
}

/// Inclusive UTF-16 code-unit ranges; `None` when unknown or anything.
type CharSet = Option<Vec<(u16, u16)>>;

fn escape_set(e: Option<u16>) -> CharSet {
    let e = e?;
    let digit = vec![(0x30, 0x39)];
    match u8::try_from(e).map(char::from) {
        Ok('d') => return Some(digit),
        Ok('w') => return Some(vec![(0x30, 0x39), (0x41, 0x5a), (0x5f, 0x5f), (0x61, 0x7a)]),
        Ok('s') => {
            return Some(vec![
                (0x09, 0x0d),
                (0x20, 0x20),
                (0xa0, 0xa0),
                (0x1680, 0x1680),
                (0x2000, 0x200a),
                (0x2028, 0x2029),
                (0x202f, 0x202f),
                (0x205f, 0x205f),
                (0x3000, 0x3000),
                (0xfeff, 0xfeff),
            ]);
        }
        Ok('t') => return Some(vec![(9, 9)]),
        Ok('n') => return Some(vec![(10, 10)]),
        Ok('v') => return Some(vec![(11, 11)]),
        Ok('f') => return Some(vec![(12, 12)]),
        Ok('r') => return Some(vec![(13, 13)]),
        Ok(c) if c.is_ascii_alphanumeric() => return None,
        _ => {}
    }
    Some(vec![(e, e)])
}

fn single_unit(set: &[(u16, u16)]) -> Option<u16> {
    match set {
        [(lo, hi)] if lo == hi => Some(*lo),
        _ => None,
    }
}

/// The set the class whose body is `body` matches; `None` for a negated class.
fn class_set(body: &[u16]) -> CharSet {
    if body.first() == Some(&u16::from(b'^')) {
        return None;
    }
    let mut set = Vec::new();
    let mut i = 0;
    let single = |i: &mut usize| -> CharSet {
        if body[*i] != u16::from(b'\\') {
            let code = body[*i];
            *i += 1;
            return Some(vec![(code, code)]);
        }
        let e = body.get(*i + 1).copied();
        *i += 2;
        if e == Some(u16::from(b'b')) {
            None
        } else {
            escape_set(e)
        }
    };
    while i < body.len() {
        let from = single(&mut i)?;
        let lo = single_unit(&from);
        if let Some(lo) = lo.filter(|_| body.get(i) == Some(&u16::from(b'-')) && i + 1 < body.len())
        {
            i += 1;
            let to = single(&mut i)?;
            let hi = single_unit(&to).filter(|&hi| hi >= lo)?;
            set.push((lo, hi));
        } else {
            set.extend(from);
        }
    }
    Some(set)
}

fn escape_start(e: Option<u16>) -> Start {
    match escape_set(e).as_deref().and_then(single_unit) {
        Some(unit) => vec![unit],
        None => vec![ANY],
    }
}

fn disjoint(a: &CharSet, b: &CharSet) -> bool {
    let (Some(a), Some(b)) = (a, b) else {
        return false;
    };
    a.iter()
        .all(|&(lo, hi)| b.iter().all(|&(blo, bhi)| hi < blo || bhi < lo))
}

fn is_unit(u: Option<&u16>, c: u8) -> bool {
    u == Some(&u16::from(c))
}

/// Whether a repeated group with this `body` ends in a separator no earlier
/// atom can match, after a plain run of atoms with at most one
/// variable-width quantifier.
fn ends_in_separator(body: &[u16]) -> bool {
    let mut atoms: Vec<(CharSet, Option<Quantifier>)> = Vec::new();
    let mut i = 0;
    while i < body.len() {
        let c = body[i];
        let set: CharSet;
        if c == u16::from(b'\\') {
            set = escape_set(body.get(i + 1).copied());
            i += 2;
        } else if c == u16::from(b'[') {
            let mut j = i + 1;
            while j < body.len() && body[j] != u16::from(b']') {
                j += if body[j] == u16::from(b'\\') { 2 } else { 1 };
            }
            if j >= body.len() {
                return false;
            }
            set = class_set(&body[i + 1..j]);
            i = j + 1;
        } else if "()|^$.*+?{}".encode_utf16().any(|m| m == c) {
            return false;
        } else {
            set = Some(vec![(c, c)]);
            i += 1;
        }
        if set.is_none() {
            return false;
        }
        let quantifier = quantifier_at(body, i);
        if let Some(q) = quantifier {
            i = q.end;
            if is_unit(body.get(i), b'?') {
                i += 1;
            }
        }
        atoms.push((set, quantifier));
    }
    let Some((separator_set, separator_q)) = atoms.pop() else {
        return false;
    };
    if separator_q.is_some() || atoms.is_empty() {
        return false;
    }
    let variable = atoms
        .iter()
        .filter(|(_, q)| q.is_some_and(|q| q.unbounded || q.variable))
        .count();
    if variable > 1 {
        return false;
    }
    atoms.iter().all(|(set, _)| disjoint(set, &separator_set))
}

/// The length of a group prefix at `i` (after `(`):
/// `^\?(?:[a-zA-Z]*(?:-[a-zA-Z]+)?:|=|!|<=|<!|<[A-Za-z_]\w*>)`, or 0.
fn group_prefix_len(s: &[u16], i: usize) -> usize {
    if !is_unit(s.get(i), b'?') {
        return 0;
    }
    let letter = |u: Option<&u16>| {
        u.and_then(|&u| u8::try_from(u).ok())
            .is_some_and(|b| b.is_ascii_alphabetic())
    };
    let word = |u: Option<&u16>| {
        u.and_then(|&u| u8::try_from(u).ok())
            .is_some_and(|b| b.is_ascii_alphanumeric() || b == b'_')
    };
    // `[a-zA-Z]*(?:-[a-zA-Z]+)?:`
    let mut j = i + 1;
    while letter(s.get(j)) {
        j += 1;
    }
    if is_unit(s.get(j), b'-') && letter(s.get(j + 1)) {
        let mut k = j + 1;
        while letter(s.get(k)) {
            k += 1;
        }
        if is_unit(s.get(k), b':') {
            return k + 1 - i;
        }
    }
    if is_unit(s.get(j), b':') {
        return j + 1 - i;
    }
    let next = s.get(i + 1);
    if is_unit(next, b'=') || is_unit(next, b'!') {
        return 2;
    }
    if is_unit(next, b'<') {
        let after = s.get(i + 2);
        if is_unit(after, b'=') || is_unit(after, b'!') {
            return 3;
        }
        let first = after
            .and_then(|&u| u8::try_from(u).ok())
            .is_some_and(|b| b.is_ascii_alphabetic() || b == b'_');
        if first {
            let mut k = i + 3;
            while word(s.get(k)) {
                k += 1;
            }
            if is_unit(s.get(k), b'>') {
                return k + 1 - i;
            }
        }
    }
    0
}

/// Whether some group is repeated in a way that can blow up.
fn has_catastrophic_repeat(source: &str) -> bool {
    let modifiers = MODIFIER_GROUP.is_match(source);
    let s: Vec<u16> = source.encode_utf16().collect();
    let mut stack: Vec<Group> = vec![new_group()];
    let mut i = 0;
    while i < s.len() {
        let c = s[i];
        if c == u16::from(b'\\') {
            let start = escape_start(s.get(i + 1).copied());
            if let Some(top) = stack.last_mut() {
                start_branch(top, start);
            }
            i += 2;
            let q = quantifier_at(&s, i);
            if let Some(top) = stack.last_mut() {
                mark_quantifier(top, q);
            }
        } else if c == u16::from(b'[') {
            if let Some(top) = stack.last_mut() {
                start_branch(top, vec![ANY]);
            }
            i += 1;
            // Without `v`, `[]` matches nothing and `[^]` anything: a leading `]` closes the class.
            if is_unit(s.get(i), b'^') {
                i += 1;
            }
            while i < s.len() && s[i] != u16::from(b']') {
                i += if s[i] == u16::from(b'\\') { 2 } else { 1 };
            }
            i += 1;
            let q = quantifier_at(&s, i);
            if let Some(top) = stack.last_mut() {
                mark_quantifier(top, q);
            }
        } else if c == u16::from(b'(') {
            if let Some(top) = stack.last_mut() {
                start_branch(top, vec![ANY]);
            }
            i += 1;
            i += group_prefix_len(&s, i);
            stack.push(Group {
                body_start: i,
                ..new_group()
            });
        } else if c == u16::from(b'|') {
            if let Some(group) = stack.last_mut() {
                if group.at_start {
                    group.starts.push(Vec::new());
                }
                group.at_start = true;
            }
            i += 1;
        } else if c == u16::from(b')') {
            let mut group = if stack.len() > 1 {
                stack.pop().unwrap_or_else(new_group)
            } else {
                new_group()
            };
            group.overlapping = group.overlapping || branches_overlap(&mut group, modifiers);
            let q = quantifier_at(&s, i + 1);
            if let Some(q) = q {
                let body = s.get(group.body_start..i).unwrap_or(&[]);
                if modifiers || !ends_in_separator(body) {
                    if q.unbounded && (group.unbounded || group.variable || group.overlapping) {
                        return true;
                    }
                    if !q.unbounded && q.max > 1.0 && group.unbounded {
                        return true;
                    }
                    if !q.unbounded && q.max > SMALL_REPEAT_MAX && group.variable {
                        return true;
                    }
                }
            }
            mark_quantifier(&mut group, q);
            if let Some(top) = stack.last_mut() {
                top.unbounded = top.unbounded || group.unbounded;
                top.variable = top.variable || group.variable;
                top.overlapping = top.overlapping || group.overlapping;
            }
            i = q.map_or(i + 1, |q| q.end);
        } else {
            let start = if c == u16::from(b'.') {
                vec![ANY]
            } else {
                vec![c]
            };
            if let Some(top) = stack.last_mut() {
                start_branch(top, start);
            }
            let q = quantifier_at(&s, i + 1);
            if let Some(top) = stack.last_mut() {
                mark_quantifier(top, q);
            }
            i += 1;
        }
    }
    false
}

/// What [`redact_pattern_problem`] says of a pattern with a risky shape.
pub const CATASTROPHIC_PROBLEM: &str = "a repeated group holding a nested unbounded quantifier, a variable-width bounded quantifier or an overlapping alternation, and not ending in a separator the rest of the group cannot match, risks catastrophic backtracking";

/// Why `regex` cannot be a redaction pattern, or `None` when it can: it has
/// a shape known to backtrack catastrophically (an unbounded repeat of a
/// group that holds an unbounded quantifier, `(x+)+`, a variable-width
/// bounded quantifier, `(a{1,2})+`, or an alternation whose branches can
/// start alike, `(a|aa)*`; a bounded repeat of a group holding an unbounded
/// quantifier, `(?:a+){3}b`; or a large bounded repeat of a variable-width
/// one, `(a{1,2}){20}`), or it does not compile. A group that ends in a
/// separator the rest of it cannot match is allowed (`(?:[0-9a-f]{1,4}:){7}`).
///
/// The `regex` crate cannot backtrack catastrophically, but the check is the
/// same as the TypeScript twin's, so a pattern shared between the twins is
/// accepted or refused by both. A static check, best effort rather than a
/// proof.
///
/// ```
/// use agent_observe::redact::redact_pattern_problem;
///
/// assert_eq!(redact_pattern_problem("ghp_[A-Za-z0-9]{36}"), None);
/// assert!(redact_pattern_problem("(a+)+$").is_some());
/// ```
pub fn redact_pattern_problem(regex: &str) -> Option<String> {
    if has_catastrophic_repeat(regex) {
        return Some(CATASTROPHIC_PROBLEM.to_string());
    }
    Regex::new(regex).err().map(|e| e.to_string())
}
