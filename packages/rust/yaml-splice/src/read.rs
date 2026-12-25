//! Read a YAML document as the JSON value the npm `yaml` package's `parse`
//! gives, for a program that only reads. Behind the `read` feature.
//!
//! The parser is `serde-saphyr`, not the `saphyr-parser` layer the edits use:
//! it reads documents that layer refuses (a tab after a `:`, a surrogate pair
//! written as two escapes). Its settings are in one place here, because its
//! defaults read `yes` as a boolean and `1_000` as a number. No type of
//! `serde-saphyr` is in this module's API.
//!
//! **Stability:** unstable.

use std::fmt;

use serde::de::{Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Value};
use serde_saphyr::Tagged;

use crate::value::Value as Scalar;

/// Why a document did not read.
///
/// **Stability:** unstable.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}{}", At(*.line, *.column))]
pub struct ReadError {
    message: String,
    line: Option<u64>,
    column: Option<u64>,
}

struct At(Option<u64>, Option<u64>);

impl fmt::Display for At {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match (self.0, self.1) {
            (Some(line), Some(column)) => write!(f, " at line {line}, column {column}"),
            _ => Ok(()),
        }
    }
}

impl ReadError {
    /// What is wrong, without the position. The text is the parser's and may
    /// change in any release.
    pub fn message(&self) -> &str {
        &self.message
    }

    /// The 1-based line, when it is known. For a repeated key, it is the line
    /// of the repeat.
    pub fn line(&self) -> Option<u64> {
        self.line
    }

    /// The 1-based column, when it is known.
    pub fn column(&self) -> Option<u64> {
        self.column
    }
}

/// Read one YAML document as YAML 1.2's core schema says.
///
/// - Only `true` and `false` (and `True`, `TRUE`, …) are booleans. `yes`,
///   `1_000`, `12:30` and `2026-12-25` are strings.
/// - A key is the text the `yaml` package gives it: `~` is `""`, `1.0` is
///   `"1"`, `.inf` is `"Infinity"`. A sequence or a mapping as a key is an
///   error.
/// - `<<` is an ordinary key. Nothing is merged.
/// - `.inf` and `.nan` are `null`, since JSON cannot hold them. An integer
///   outside `i64` and `u64` becomes the nearest float.
/// - An application's own tag (`!x`) is dropped. A scalar under one is a
///   string.
/// - `0b11`, `-0o7` and `+0x10` are numbers, which the core schema leaves as
///   strings.
/// - `!!binary` keeps its base64 text, and `!!set` and `!!omap` are a mapping
///   and a sequence. `!!timestamp` is an error.
/// - A repeated key is an error, and so is a second document.
/// - A document with no content is `null`.
///
/// Mapping keys stay in the order written only when `serde_json`'s
/// `preserve_order` feature is on.
///
/// ```
/// use serde_json::json;
/// use yaml_splice::read::to_json;
///
/// assert_eq!(to_json("a: yes\n1.0: [2, ~]\n")?, json!({ "a": "yes", "1": [2, null] }));
/// assert_eq!(to_json("a: 1\nb: [\n").unwrap_err().line(), Some(2));
/// # Ok::<(), yaml_splice::read::ReadError>(())
/// ```
///
/// **Stability:** unstable.
///
/// # Errors
///
/// [`ReadError`] when `text` is not one well-formed YAML document.
pub fn to_json(text: &str) -> Result<Value, ReadError> {
    serde_saphyr::from_str_with_options::<Json>(text, options())
        .map(|json| json.0)
        .map_err(|e| read_error(&e))
}

fn options() -> serde_saphyr::Options {
    let mut options = serde_saphyr::Options::default();
    options.strict_booleans = true;
    options.allow_numeric_underscores = false;
    options.non_finite_float_policy = serde_saphyr::NonFiniteFloatPolicy::PassThrough;
    options.merge_keys = serde_saphyr::MergeKeyPolicy::AsOrdinary;
    // `!!binary` keeps its base64 text; decoded, it can be bytes no string holds.
    options.ignore_binary_tag_for_string = true;
    options.with_snippet = false;
    options
}

fn read_error(e: &serde_saphyr::Error) -> ReadError {
    let at = e.location().filter(|at| at.line() > 0);
    let (line, column) = (at.map(|at| at.line()), at.map(|at| at.column()));
    let text = e.to_string();
    let message = text
        .strip_suffix(&At(line, column).to_string())
        .unwrap_or(&text)
        .to_string();
    ReadError {
        message,
        line,
        column,
    }
}

/// A node as JSON. `serde_json::Value` alone refuses a null key.
struct Json(Value);

impl<'de> Deserialize<'de> for Json {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let Tagged(Untagged(value), tag) = Tagged::deserialize(deserializer)?;
        // A core tag such as `!!str` arrives as `tag:yaml.org,2002:str`.
        Ok(Json(match tag {
            Some(tag) if tag.starts_with('!') => own_tagged(value),
            _ => value,
        }))
    }
}

struct Untagged(Value);

impl<'de> Deserialize<'de> for Untagged {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(JsonVisitor).map(Untagged)
    }
}

/// The `yaml` package cannot resolve an application's tag, so it reads a scalar
/// under one as text. The parser has resolved the scalar already, so one with
/// another spelling (`!x 0x10`) is approximate.
fn own_tagged(value: Value) -> Value {
    match value {
        Value::Null | Value::Bool(_) | Value::Number(_) => {
            Scalar::from(&value).key_text().map_or(value, Value::String)
        }
        other => other,
    }
}

/// A mapping key, as the text [`Scalar::key_text`] gives it.
struct Key(String);

impl<'de> Deserialize<'de> for Key {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(KeyVisitor).map(Key)
    }
}

struct JsonVisitor;

impl<'de> Visitor<'de> for JsonVisitor {
    type Value = Value;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a YAML value")
    }

    fn visit_unit<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }

    fn visit_none<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }

    fn visit_some<D: Deserializer<'de>>(self, deserializer: D) -> Result<Value, D::Error> {
        deserializer.deserialize_any(self)
    }

    fn visit_bool<E>(self, v: bool) -> Result<Value, E> {
        Ok(v.into())
    }

    fn visit_i64<E>(self, v: i64) -> Result<Value, E> {
        Ok(v.into())
    }

    fn visit_u64<E>(self, v: u64) -> Result<Value, E> {
        Ok(v.into())
    }

    fn visit_i128<E>(self, v: i128) -> Result<Value, E> {
        Ok((v as f64).into())
    }

    fn visit_u128<E>(self, v: u128) -> Result<Value, E> {
        Ok((v as f64).into())
    }

    /// A non-finite float is `null`.
    fn visit_f64<E>(self, v: f64) -> Result<Value, E> {
        Ok(v.into())
    }

    fn visit_str<E>(self, v: &str) -> Result<Value, E> {
        Ok(v.into())
    }

    fn visit_string<E>(self, v: String) -> Result<Value, E> {
        Ok(v.into())
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Value, A::Error> {
        let mut out = Vec::new();
        while let Some(Json(item)) = seq.next_element()? {
            out.push(item);
        }
        Ok(Value::Array(out))
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Value, A::Error> {
        let mut out = Map::new();
        while let Some(Key(key)) = map.next_key()? {
            let Json(value) = map.next_value()?;
            out.insert(key, value);
        }
        Ok(Value::Object(out))
    }
}

struct KeyVisitor;

impl KeyVisitor {
    fn text(scalar: &Scalar) -> String {
        scalar.key_text().unwrap_or_default()
    }
}

impl<'de> Visitor<'de> for KeyVisitor {
    type Value = String;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a scalar as a mapping key")
    }

    fn visit_unit<E>(self) -> Result<String, E> {
        Ok(String::new())
    }

    fn visit_none<E>(self) -> Result<String, E> {
        Ok(String::new())
    }

    fn visit_some<D: Deserializer<'de>>(self, deserializer: D) -> Result<String, D::Error> {
        deserializer.deserialize_any(self)
    }

    fn visit_bool<E>(self, v: bool) -> Result<String, E> {
        Ok(v.to_string())
    }

    fn visit_i64<E>(self, v: i64) -> Result<String, E> {
        Ok(v.to_string())
    }

    fn visit_u64<E>(self, v: u64) -> Result<String, E> {
        Ok(v.to_string())
    }

    fn visit_i128<E>(self, v: i128) -> Result<String, E> {
        Ok(Self::text(&Scalar::Float(v as f64)))
    }

    fn visit_u128<E>(self, v: u128) -> Result<String, E> {
        Ok(Self::text(&Scalar::Float(v as f64)))
    }

    fn visit_f64<E>(self, v: f64) -> Result<String, E> {
        Ok(Self::text(&Scalar::Float(v)))
    }

    fn visit_str<E>(self, v: &str) -> Result<String, E> {
        Ok(v.to_string())
    }

    fn visit_string<E>(self, v: String) -> Result<String, E> {
        Ok(v)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn read(text: &str) -> Value {
        to_json(text).unwrap_or_else(|e| panic!("{text:?}: {e}"))
    }

    #[test]
    fn plain_scalars_follow_the_core_schema() {
        assert_eq!(
            read(
                "a: [yes, no, on, off, y, n]\nb: [1_000, 12:30, 2026-12-25]\nc: [True, FALSE, NULL, ~]\nd: [0x1F, 0o10, 010, 1e3, .5, +5]\n"
            ),
            json!({
                "a": ["yes", "no", "on", "off", "y", "n"],
                "b": ["1_000", "12:30", "2026-12-25"],
                "c": [true, false, null, null],
                "d": [31, 8, 10.0, 1000.0, 0.5, 5],
            })
        );
    }

    #[test]
    fn a_number_json_cannot_hold_is_null_or_the_nearest_float() {
        assert_eq!(read("[.inf, -.inf, .nan]"), json!([null, null, null]));
        assert_eq!(
            read("[18446744073709551615, 123456789012345678901234567890]"),
            json!([u64::MAX, 1.234_567_890_123_456_8e29])
        );
    }

    #[test]
    fn a_scalar_key_is_its_javascript_text() {
        assert_eq!(
            read("~: a\n1: b\n1.0e2: c\n2.5: d\ntrue: e\n0x10: f\n.inf: g\n"),
            json!({ "": "a", "1": "b", "100": "c", "2.5": "d", "true": "e", "16": "f", "Infinity": "g" })
        );
        assert_eq!(read(": y\nname: n\n"), json!({ "": "y", "name": "n" }));
        assert!(to_json("? [1, 2]\n: x\n").is_err());
    }

    #[test]
    fn a_merge_key_is_an_ordinary_key() {
        assert_eq!(
            read("b: &b { x: 1 }\na: { <<: *b, y: 2 }\n"),
            json!({ "b": { "x": 1 }, "a": { "<<": { "x": 1 }, "y": 2 } })
        );
    }

    #[test]
    fn an_applications_tag_is_dropped() {
        assert_eq!(
            read("a: !x 42\nb: !x true\nc: !x [1]\nd: !!str 5\n"),
            json!({ "a": "42", "b": "true", "c": [1], "d": "5" })
        );
    }

    #[test]
    fn core_tags_with_no_json_type() {
        assert_eq!(
            read("a: !!binary //79\nb: !!set {x, y}\nc: !!omap [{ z: 1 }]\n"),
            json!({ "a": "//79", "b": { "x": null, "y": null }, "c": [{ "z": 1 }] })
        );
        assert!(to_json("a: !!timestamp 2026-12-25\n").is_err());
    }

    #[test]
    fn no_content_is_null_and_a_second_document_is_an_error() {
        for text in ["", "\n", "# only a comment\n", "---\n"] {
            assert_eq!(read(text), Value::Null, "{text:?}");
        }
        assert!(to_json("a: 1\n---\nb: 2\n").is_err());
    }

    #[test]
    fn documents_the_edit_parser_refuses() {
        assert_eq!(read("a:\t1\n"), json!({ "a": 1 }));
        assert_eq!(read(r#"a: "\ud83d\ude00""#), json!({ "a": "😀" }));
    }

    #[test]
    fn an_error_has_a_position_and_a_message_without_it() {
        let e = to_json("title: a\nowner: b\ntitle: c\n").unwrap_err();
        assert_eq!((e.line(), e.column()), (Some(3), Some(1)));
        assert!(!e.message().contains("line 3"), "{e}");
        assert!(e.to_string().ends_with(" at line 3, column 1"), "{e}");
        // Nested aliases stop at the parser's budget.
        let mut bomb = "a0: &a0 [x, x, x, x, x, x, x, x, x, x]\n".to_string();
        for i in 1..9 {
            let items = vec![format!("*a{}", i - 1); 10].join(", ");
            bomb += &format!("a{i}: &a{i} [{items}]\n");
        }
        assert!(to_json(&bomb).is_err());
        assert!(to_json(&"- ".repeat(100_000)).is_err());
    }
}
