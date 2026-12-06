//! JSON helpers shared by the readers.

use std::cmp::Ordering;

use serde_json::{Map, Number, Value};

/// A JSON object.
pub type Json = Map<String, Value>;

/// A non-empty string, or `None`.
pub(crate) fn str_of(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

/// Any string, or `None`.
pub(crate) fn string_of(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).map(str::to_owned)
}

/// The string items of an array; empty for anything else.
pub(crate) fn strings(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect(),
        _ => Vec::new(),
    }
}

/// Split a plugin id `<name>@<marketplace>` at its first `@`.
pub(crate) fn split_plugin_id(id: &str) -> (String, Option<String>) {
    match id.split_once('@') {
        Some((name, market)) => (name.to_owned(), Some(market.to_owned())),
        None => (id.to_owned(), None),
    }
}

/// Whether `key` is an array index as JavaScript counts one: a canonical
/// decimal below 2^32 - 1. JavaScript lists such keys first, in numeric order.
fn is_array_index(key: &str) -> bool {
    if key.is_empty() || key.len() > 10 || (key.len() > 1 && key.starts_with('0')) {
        return false;
    }
    key.bytes().all(|b| b.is_ascii_digit()) && key.parse::<u64>().is_ok_and(|n| n < 4_294_967_295)
}

/// The entries of `map` in the order JavaScript's `Object.entries` gives them:
/// array-index keys first in numeric order, then the rest in file order.
pub(crate) fn js_entries(map: &Json) -> Vec<(&String, &Value)> {
    let mut indexed: Vec<(u64, (&String, &Value))> = map
        .iter()
        .filter(|(k, _)| is_array_index(k))
        .map(|(k, v)| (k.parse().unwrap_or(0), (k, v)))
        .collect();
    indexed.sort_by_key(|(n, _)| *n);
    indexed
        .into_iter()
        .map(|(_, e)| e)
        .chain(map.iter().filter(|(k, _)| !is_array_index(k)))
        .collect()
}

/// The keys of `map`, in [`js_entries`] order.
pub(crate) fn js_keys(map: &Json) -> Vec<String> {
    js_entries(map)
        .into_iter()
        .map(|(k, _)| k.clone())
        .collect()
}

/// `value` reordered as JavaScript would hold it, recursively: see [`js_entries`].
pub(crate) fn js_ordered(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            let keys = js_keys(&map);
            let mut map = map;
            let mut out = Json::new();
            for k in keys {
                if let Some(v) = map.remove(&k) {
                    out.insert(k, js_ordered(v));
                }
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(items.into_iter().map(js_ordered).collect()),
        Value::Number(n) => Value::Number(js_number(&n)),
        other => other,
    }
}

/// `n` as JavaScript holds it: an integral float becomes an integer, so
/// `1.0` reads back as `1` as `JSON.parse` gives it, and an integer beyond
/// 2^53 loses the precision a JavaScript number does not have.
pub(crate) fn js_number(n: &Number) -> Number {
    const SAFE: u64 = 1 << 53;
    if n.as_u64().is_some_and(|u| u <= SAFE) || n.as_i64().is_some_and(|i| i.unsigned_abs() <= SAFE)
    {
        return n.clone();
    }
    let Some(f) = n.as_f64() else {
        return n.clone();
    };
    if f.fract() == 0.0 && f.abs() < 1e21 {
        // Rust writes the shortest text that reads back as `f`, as
        // JavaScript does, so the digits are the ones JavaScript prints.
        let text = format!("{f}");
        if let Ok(i) = text.parse::<i64>() {
            return Number::from(i);
        }
        if let Ok(u) = text.parse::<u64>() {
            return Number::from(u);
        }
    }
    Number::from_f64(f).unwrap_or_else(|| n.clone())
}

/// A number as JavaScript's `String(n)` writes it, for the values this crate
/// prints: integers and ordinary floats.
pub(crate) fn js_number_text(n: &Number) -> String {
    let n = js_number(n);
    if let Some(f) = n.as_f64().filter(|_| n.is_f64()) {
        if f.is_finite() && (f.abs() >= 1e21 || (f != 0.0 && f.abs() < 1e-6)) {
            // JavaScript switches to exponent form here: `1e+21`, `1e-7`.
            let s = format!("{f:e}");
            return match s.split_once('e') {
                Some((m, e)) if !e.starts_with('-') => format!("{m}e+{e}"),
                _ => s,
            };
        }
        return format!("{f}");
    }
    n.to_string()
}

/// `value` as JavaScript's `String(value)` writes it: a string as itself,
/// `null` as `null`, an array joined with commas, an object as
/// `[object Object]`.
pub(crate) fn js_string(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => js_number_text(n),
        Value::Array(items) => items
            .iter()
            .map(|v| match v {
                Value::Null => String::new(),
                other => js_string(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// `value` as `JSON.stringify` writes it, with every object's keys sorted
/// and `null` members dropped: the form Codex hashes.
pub(crate) fn sorted_json(value: &Value) -> String {
    match value {
        Value::Array(items) => format!(
            "[{}]",
            items.iter().map(sorted_json).collect::<Vec<_>>().join(",")
        ),
        Value::Object(map) => {
            let mut keys: Vec<&String> = map
                .iter()
                .filter(|(_, v)| !v.is_null())
                .map(|(k, _)| k)
                .collect();
            keys.sort_by(|a, b| utf16_cmp(a, b));
            let parts: Vec<String> = keys
                .into_iter()
                .map(|k| {
                    format!(
                        "{}:{}",
                        Value::String(k.clone()),
                        sorted_json(&map[k.as_str()])
                    )
                })
                .collect();
            format!("{{{}}}", parts.join(","))
        }
        Value::Number(n) => js_number_text(n),
        other => other.to_string(),
    }
}

/// Compare two strings by UTF-16 code units, as JavaScript's default sort does.
pub(crate) fn utf16_cmp(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn javascript_strings_and_numbers() {
        assert_eq!(js_string(&json!([1, null, ["a", 2.5]])), "1,,a,2.5");
        assert_eq!(js_string(&json!({"a": 1})), "[object Object]");
        assert_eq!(js_number_text(&Number::from_f64(1e21).unwrap()), "1e+21");
        assert_eq!(js_number_text(&Number::from_f64(1e-7).unwrap()), "1e-7");
        assert_eq!(js_number(&Number::from_f64(2.0).unwrap()), Number::from(2));
        assert_eq!(
            js_number(&Number::from(9_007_199_254_740_993_u64)),
            Number::from(9_007_199_254_740_992_u64)
        );
    }

    #[test]
    fn array_index_keys_come_first() {
        let v: Value = serde_json::from_str(r#"{"b":1,"10":2,"2":3,"01":4}"#).unwrap();
        let keys: Vec<String> = js_ordered(v).as_object().unwrap().keys().cloned().collect();
        assert_eq!(keys, ["2", "10", "b", "01"]);
    }
}
