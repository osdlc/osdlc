//! Reading untyped JSON the way the TypeScript twin reads it, and writing
//! values the way `JSON.stringify` and `String()` write them.
//!
//! The agents print JSON whose shape changes between releases, so the parsers
//! read it field by field. `None` here stands for JavaScript's `undefined`, and
//! `Some(Value::Null)` for `null`: the parsers tell the two apart where the
//! TypeScript does.

use serde_json::Value;

/// A JavaScript value read from JSON: `None` is `undefined`.
pub(crate) type Js<'a> = Option<&'a Value>;

/// Deserializes a field that is there, `null` included, so `undefined`
/// (absent: `None`) and `null` (`Some(Value::Null)`) stay apart.
pub(crate) fn present<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Value>, D::Error> {
    <Value as serde::Deserialize>::deserialize(d).map(Some)
}

/// Reads a nested field. `undefined` when a step is not an object or an
/// array; an array takes an index as its key, as JavaScript does.
pub(crate) fn get<'a>(value: Js<'a>, path: &[&str]) -> Js<'a> {
    let mut current = value;
    for key in path {
        current = match current? {
            Value::Object(map) => map.get(*key),
            Value::Array(items) => key
                .parse::<usize>()
                .ok()
                .filter(|_| is_index(key))
                .and_then(|i| items.get(i)),
            _ => return None,
        };
    }
    current
}

/// A canonical array index: digits with no leading zero.
fn is_index(key: &str) -> bool {
    !key.is_empty()
        && key.bytes().all(|b| b.is_ascii_digit())
        && (key == "0" || !key.starts_with('0'))
}

/// `typeof value === 'string' ? value : undefined`.
pub(crate) fn as_str(value: Js<'_>) -> Option<&str> {
    value.and_then(Value::as_str)
}

/// A finite number, else `undefined`.
pub(crate) fn as_num(value: Js<'_>) -> Option<f64> {
    value.and_then(Value::as_f64).filter(|n| n.is_finite())
}

/// `value === true`.
pub(crate) fn is_true(value: Js<'_>) -> bool {
    matches!(value, Some(Value::Bool(true)))
}

/// `value != null`: neither `undefined` nor `null`.
pub(crate) fn defined(value: Js<'_>) -> Js<'_> {
    value.filter(|v| !v.is_null())
}

/// `a ?? b` over values.
pub(crate) fn or<'a>(a: Js<'a>, b: Js<'a>) -> Js<'a> {
    defined(a).or(b)
}

/// `value === s`.
pub(crate) fn is_str(value: Js<'_>, s: &str) -> bool {
    as_str(value) == Some(s)
}

/// Whether `value` is a non-null object (an array included), as
/// `value !== null && typeof value === 'object'` reads it.
pub(crate) fn is_object(value: Js<'_>) -> bool {
    matches!(value, Some(Value::Object(_) | Value::Array(_)))
}

/// The items of `value` when it is an array, else none.
pub(crate) fn items(value: Js<'_>) -> &[Value] {
    match value {
        Some(Value::Array(items)) => items,
        _ => &[],
    }
}

/// The characters `String.prototype.trim` removes.
fn js_space(c: char) -> bool {
    matches!(
        c,
        '\u{9}'..='\u{d}'
            | ' '
            | '\u{a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

/// An object's entries in JavaScript's own-key order: keys that are array
/// indexes first, ascending, then the rest in insertion order. This is the
/// order `Object.entries` and `JSON.stringify` use.
pub(crate) fn entries(map: &serde_json::Map<String, Value>) -> Vec<(&String, &Value)> {
    let index = |key: &str| {
        if is_index(key) {
            key.parse::<u32>().ok().filter(|i| *i != u32::MAX)
        } else {
            None
        }
    };
    let mut numeric: Vec<(u32, (&String, &Value))> = map
        .iter()
        .filter_map(|(k, v)| index(k).map(|i| (i, (k, v))))
        .collect();
    numeric.sort_by_key(|(i, _)| *i);
    numeric
        .into_iter()
        .map(|(_, kv)| kv)
        .chain(map.iter().filter(|(k, _)| index(k).is_none()))
        .collect()
}

/// `String.prototype.trim`.
pub(crate) fn trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

/// Strips one surrounding markdown code fence, if present.
pub(crate) fn strip_code_fence(text: &str) -> String {
    let trimmed = trim(text);
    if !trimmed.starts_with("```") {
        return trimmed.to_string();
    }
    let mut lines: Vec<&str> = trimmed.split('\n').collect();
    if lines.first().is_some_and(|l| l.starts_with("```")) {
        lines.remove(0);
    }
    if lines.last().is_some_and(|l| trim(l).starts_with("```")) {
        lines.pop();
    }
    trim(&lines.join("\n")).to_string()
}

/// `JSON.parse`, `None` when it throws. JavaScript cuts a string between the
/// two halves of a character such as an emoji and writes the half as an escape,
/// `\ud83d`, which `serde_json` refuses. Such a half reads as U+FFFD here, so one
/// does not lose the whole document.
fn parse_json(text: &str) -> Option<Value> {
    serde_json::from_str(text)
        .ok()
        .or_else(|| serde_json::from_str(&replace_lone_surrogates(text)?).ok())
}

/// `text` with each `\uXXXX` escape of an unpaired surrogate written as
/// `\ufffd`. `None` when it has none.
fn replace_lone_surrogates(text: &str) -> Option<String> {
    let escape_at = |at: usize| -> Option<u32> {
        let hex = text.get(at..at + 6)?.strip_prefix("\\u")?;
        let is_hex = hex.bytes().all(|b| b.is_ascii_hexdigit());
        is_hex.then(|| u32::from_str_radix(hex, 16).ok())?
    };
    let mut out = String::with_capacity(text.len());
    // The end of what `out` has.
    let mut copied = 0;
    let mut at = 0;
    while let Some(found) = text[at..].find('\\') {
        at += found;
        match escape_at(at) {
            Some(0xd800..=0xdbff) if matches!(escape_at(at + 6), Some(0xdc00..=0xdfff)) => at += 12,
            Some(0xd800..=0xdfff) => {
                out.push_str(&text[copied..at]);
                out.push_str("\\ufffd");
                at += 6;
                copied = at;
            }
            Some(_) => at += 6,
            // A one-character escape, `\\` among them: the character after it
            // starts none.
            None => at += 1 + text[at + 1..].chars().next().map_or(0, char::len_utf8),
        }
    }
    (copied > 0).then(|| out + &text[copied..])
}

/// Parses JSON, tolerating a surrounding code fence. `None` on failure;
/// `Some(Value::Null)` for `null`.
pub(crate) fn try_parse_json(text: &str) -> Option<Value> {
    parse_json(&strip_code_fence(text))
}

/// Parses line-delimited JSON, skipping lines that are not JSON objects.
pub(crate) fn parse_json_lines(stdout: &str) -> Vec<Value> {
    stdout
        .split('\n')
        .map(trim)
        .filter(|line| line.starts_with('{'))
        .filter_map(parse_json)
        .collect()
}

/// JavaScript's `\s`: the characters `String.prototype.trim` removes.
const JS_SPACE_CLASS: &str = r"\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

/// Translates a JavaScript regular expression (no `u` flag) to the `regex`
/// crate's syntax with the same meaning: `\d`, `\w` and `\b` are ASCII, `\s`
/// is JavaScript's set of spaces, and `.` stops at the four line terminators.
/// Escaped punctuation the crate does not take, such as `\/`, is unescaped.
pub(crate) fn js_regex(pattern: &str) -> String {
    let mut out = String::with_capacity(pattern.len() * 2);
    let mut in_class = false;
    let mut chars = pattern.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => {
                let Some(next) = chars.next() else {
                    out.push('\\');
                    break;
                };
                let text = match (next, in_class) {
                    ('d', false) => "[0-9]".to_string(),
                    ('d', true) => "0-9".to_string(),
                    ('D', false) => "[^0-9]".to_string(),
                    ('w', false) => "[0-9A-Za-z_]".to_string(),
                    ('w', true) => "0-9A-Za-z_".to_string(),
                    ('W', false) => "[^0-9A-Za-z_]".to_string(),
                    ('s', _) => format!("[{JS_SPACE_CLASS}]"),
                    ('S', _) => format!("[^{JS_SPACE_CLASS}]"),
                    ('b', false) => r"(?-u:\b)".to_string(),
                    ('B', false) => r"(?-u:\B)".to_string(),
                    ('/', _) => "/".to_string(),
                    (other, _) => format!("\\{other}"),
                };
                out.push_str(&text);
            }
            '[' if !in_class => {
                in_class = true;
                out.push('[');
                // A leading `^` or `]` belongs to the class syntax.
                if chars.as_str().starts_with('^') {
                    out.push('^');
                    chars.next();
                }
            }
            ']' if in_class => {
                in_class = false;
                out.push(']');
            }
            '[' if in_class => out.push_str(r"\["),
            '.' if !in_class => out.push_str(r"[^\n\r\x{2028}\x{2029}]"),
            other => out.push(other),
        }
    }
    out
}

/// The largest integer a JavaScript number holds exactly.
const MAX_SAFE: f64 = 9_007_199_254_740_991.0;

/// `Number.prototype.toString()`: the shortest digits that read back as the
/// same number, in fixed notation from 1e-7 to below 1e21, else exponential.
pub fn js_number(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    if x == 0.0 {
        return "0".into();
    }
    let sign = if x < 0.0 { "-" } else { "" };
    // Rust's `{:e}` writes the shortest round-trip digits, as JavaScript does.
    let formatted = format!("{:e}", x.abs());
    let (mantissa, exp) = formatted.split_once('e').unwrap_or((&formatted, "0"));
    let digits: String = mantissa.chars().filter(char::is_ascii_digit).collect();
    let exp: i64 = exp.parse().unwrap_or(0);
    let k = i64::try_from(digits.len()).unwrap_or(i64::MAX);
    let n = exp + 1;
    let body = if k <= n && n <= 21 {
        format!(
            "{digits}{}",
            "0".repeat(usize::try_from(n - k).unwrap_or(0))
        )
    } else if 0 < n && n <= 21 {
        let at = usize::try_from(n).unwrap_or(0);
        format!("{}.{}", &digits[..at], &digits[at..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat(usize::try_from(-n).unwrap_or(0)))
    } else {
        let e = n - 1;
        let e = if e >= 0 {
            format!("+{e}")
        } else {
            e.to_string()
        };
        if k == 1 {
            format!("{digits}e{e}")
        } else {
            format!("{}.{}e{e}", &digits[..1], &digits[1..])
        }
    };
    format!("{sign}{body}")
}

/// A JSON number as JavaScript writes it: an integer beyond 2^53 has been
/// read as the nearest double.
fn number_text(n: &serde_json::Number) -> String {
    if let Some(i) = n.as_i64() {
        #[allow(
            clippy::cast_precision_loss,
            reason = "a JavaScript number is a double"
        )]
        let f = i as f64;
        if f.abs() <= MAX_SAFE {
            return i.to_string();
        }
        return js_number(f);
    }
    if let Some(u) = n.as_u64() {
        #[allow(
            clippy::cast_precision_loss,
            reason = "a JavaScript number is a double"
        )]
        let f = u as f64;
        if f <= MAX_SAFE {
            return u.to_string();
        }
        return js_number(f);
    }
    js_number(n.as_f64().unwrap_or(f64::NAN))
}

fn write_string(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

fn write_value(out: &mut String, value: &Value, indent: usize, depth: usize) {
    let newline = |out: &mut String, depth: usize| {
        if indent > 0 {
            out.push('\n');
            out.push_str(&" ".repeat(indent * depth));
        }
    };
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => out.push_str(&number_text(n)),
        Value::String(s) => write_string(out, s),
        Value::Array(items) => {
            if items.is_empty() {
                out.push_str("[]");
                return;
            }
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                newline(out, depth + 1);
                write_value(out, item, indent, depth + 1);
            }
            newline(out, depth);
            out.push(']');
        }
        Value::Object(map) => {
            if map.is_empty() {
                out.push_str("{}");
                return;
            }
            out.push('{');
            for (i, (key, item)) in entries(map).into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                newline(out, depth + 1);
                write_string(out, key);
                out.push(':');
                if indent > 0 {
                    out.push(' ');
                }
                write_value(out, item, indent, depth + 1);
            }
            newline(out, depth);
            out.push('}');
        }
    }
}

/// `JSON.stringify(value)`.
pub fn stringify(value: &Value) -> String {
    let mut out = String::new();
    write_value(&mut out, value, 0, 0);
    out
}

/// `JSON.stringify(value, null, 2)`.
pub fn stringify_pretty(value: &Value) -> String {
    let mut out = String::new();
    write_value(&mut out, value, 2, 0);
    out
}

/// `JSON.stringify` of anything serde can write.
pub(crate) fn stringify_ser<T: serde::Serialize + ?Sized>(value: &T) -> String {
    serde_json::to_value(value).map_or_else(|_| "null".into(), |v| stringify(&v))
}

/// `String(value)`.
pub(crate) fn js_string(value: Js<'_>) -> String {
    match value {
        None => "undefined".into(),
        Some(Value::Null) => "null".into(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => number_text(n),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| match item {
                Value::Null => String::new(),
                other => js_string(Some(other)),
            })
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Object(_)) => "[object Object]".into(),
    }
}

/// `s.slice(0, units)`, counting UTF-16 code units as JavaScript does. A
/// character the cut would split is left out, where JavaScript keeps half of
/// it.
pub(crate) fn slice_head(s: &str, units: usize) -> &str {
    let mut count = 0;
    for (i, c) in s.char_indices() {
        count += c.len_utf16();
        if count > units {
            return &s[..i];
        }
    }
    s
}

/// `s.slice(-units)`, counting UTF-16 code units. A character the cut would
/// split is left out.
pub(crate) fn slice_tail(s: &str, units: usize) -> &str {
    let mut count = 0;
    for (i, c) in s.char_indices().rev() {
        count += c.len_utf16();
        if count > units {
            return &s[i + c.len_utf8()..];
        }
    }
    s
}

/// The number of UTF-16 code units in `s`, its JavaScript `length`.
#[allow(dead_code, reason = "kept beside the slices it measures for")]
pub(crate) fn utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// Serializes an `f64` as an integer when it is one, so `12.0` is written
/// `12`, as JavaScript writes it.
pub(crate) mod num {
    use serde::Serializer;

    use super::MAX_SAFE;

    /// For `#[serde(serialize_with)]` on an `f64`.
    pub(crate) fn ser<S: Serializer>(value: &f64, s: S) -> Result<S::Ok, S::Error> {
        if value.fract() == 0.0 && value.abs() <= MAX_SAFE {
            #[allow(
                clippy::cast_possible_truncation,
                reason = "checked to be a safe integer"
            )]
            return s.serialize_i64(*value as i64);
        }
        s.serialize_f64(*value)
    }

    /// For `#[serde(serialize_with)]` on an `Option<f64>`.
    pub(crate) fn ser_opt<S: Serializer>(value: &Option<f64>, s: S) -> Result<S::Ok, S::Error> {
        match value {
            Some(v) => ser(v, s),
            None => s.serialize_none(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn numbers_are_written_as_javascript_writes_them() {
        for (x, s) in [
            (2.0, "2"),
            (0.5, "0.5"),
            (1e21, "1e+21"),
            (1e20, "100000000000000000000"),
            (1.5e-7, "1.5e-7"),
            (0.000001, "0.000001"),
            (-3.25, "-3.25"),
            (123_456.789, "123456.789"),
            (0.1 + 0.2, "0.30000000000000004"),
        ] {
            assert_eq!(js_number(x), s);
        }
    }

    #[test]
    fn stringify_matches_json_stringify() {
        let v: Value = serde_json::from_str(r#"{"b":1.0,"a":[1,"x\u0001\n"],"c":{}}"#).unwrap();
        assert_eq!(stringify(&v), r#"{"b":1,"a":[1,"x\u0001\n"],"c":{}}"#);
        let v: Value = serde_json::from_str(r#"{"b":1,"10":2,"2":3,"01":4}"#).unwrap();
        assert_eq!(stringify(&v), r#"{"2":3,"10":2,"b":1,"01":4}"#);
        assert_eq!(
            stringify_pretty(&json!({"a": [1], "b": []})),
            "{\n  \"a\": [\n    1\n  ],\n  \"b\": []\n}"
        );
    }

    #[test]
    fn half_a_character_reads_as_the_replacement_character() {
        for (text, want) in [
            (r#"{"a":"cut \ud83d"}"#, json!({"a": "cut \u{fffd}"})),
            (r#"{"a":"\uDE00 cut"}"#, json!({"a": "\u{fffd} cut"})),
            (r#""\ud83d\ud83d\ude00""#, json!("\u{fffd}😀")),
            (r#"["\ud83d","\ude00"]"#, json!(["\u{fffd}", "\u{fffd}"])),
            (r#""\ud83dé""#, json!("\u{fffd}é")),
            // Whole characters and an escaped backslash are left alone.
            (r#""\ud83d\ude00 \ud83d""#, json!("😀 \u{fffd}")),
            (r#""\\ud83d \ud83d""#, json!("\\ud83d \u{fffd}")),
        ] {
            assert_eq!(try_parse_json(text), Some(want), "{text}");
        }
        assert_eq!(parse_json_lines("{\"a\":\"\\ud83d\"}\n{\"b\":1}").len(), 2);
        for bad in [
            r#"{"a":"\ud83d"#,
            r#""\ud83d\"#,
            r#""\ud8"#,
            r#""\é\ud83d""#,
        ] {
            assert_eq!(try_parse_json(bad), None, "{bad}");
        }
    }

    #[test]
    fn javascript_regexes_translate() {
        let re = regex::Regex::new(&js_regex(r"^a\b.\d[\s,]*\/$")).unwrap();
        assert!(re.is_match("a 1\u{feff},/"));
        assert!(!re.is_match("a\n1/"));
        let word = regex::Regex::new(&js_regex(r"\bé")).unwrap();
        assert!(!word.is_match("é"));
        assert!(word.is_match("xé"));
    }

    #[test]
    fn get_reads_objects_and_array_indexes() {
        let v = json!({"a": [{"b": 1}]});
        assert_eq!(get(Some(&v), &["a", "0", "b"]), Some(&json!(1)));
        assert_eq!(get(Some(&v), &["a", "01"]), None);
        assert_eq!(get(Some(&json!("s")), &["a"]), None);
    }

    #[test]
    fn trim_and_slices_count_as_javascript_does() {
        assert_eq!(trim("\u{feff} a \u{2028}"), "a");
        assert_eq!(trim("\u{85}a"), "\u{85}a");
        assert_eq!(slice_head("a😀b", 2), "a");
        assert_eq!(slice_head("a😀b", 3), "a😀");
        assert_eq!(slice_tail("a😀b", 2), "b");
        assert_eq!(slice_tail("abc", 9), "abc");
    }
}
