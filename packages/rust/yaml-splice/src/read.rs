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

use std::collections::HashSet;
use std::fmt;

use serde::de::{Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Value};
use serde_saphyr::budget::{Budget, BudgetBreach};
use serde_saphyr::{Spanned, Tagged};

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
/// - An application's own tag (`!x`, `!!x`) is dropped. A scalar under one is
///   a string.
/// - A repeated key is an error, at the repeat. Two keys that are not strings
///   repeat when their text is the same (`1` and `01`). A string beside one
///   (`"1"` and `1`) does not repeat it: the later value stays.
/// - A second document is an error.
/// - A document with no content is `null`.
///
/// The `yaml` package reads these differently:
///
/// - `0b11`, `-0o7` and `+0x10` are numbers here and strings there.
/// - A number, a null, `.inf` or `.nan` under an application's own tag loses
///   its spelling: `!x 1.0` is `"1"`, and `!x ~` and `!x .inf` are `""`.
/// - `!!binary` keeps its base64 text here, and `!!set` and `!!omap` are a
///   mapping and a sequence. `!!timestamp` is an error, and so is a core tag on
///   a node or a value it does not fit (`!!map [1]`, `!!int a`).
/// - An application's own tag on a key is not looked at: `!x 1: a` beside
///   `1: b` repeats the key here.
/// - An alias as a key (`*k : 1`) can repeat a key here.
/// - A tab may indent a line here.
/// - A list may start on the line of an empty key here (`: - a`), and an empty
///   key at the indentation of the list before it is an error.
/// - A document nested more than 64 levels deep is an error here, and so is
///   one with more than a million nodes, aliases counted out.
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
    let json =
        serde_saphyr::from_str_with_options::<Json>(text, options()).map_err(|e| read_error(&e))?;
    json.repeat.map_or(Ok(json.value), |e| Err(*e))
}

/// How deep a document may nest, which is also the parser's default. A debug
/// build uses about 32 KB of stack for each level, so 128 levels overflow a
/// thread's usual 2 MB.
const MAX_DEPTH: usize = 64;

fn options() -> serde_saphyr::Options {
    let mut options = serde_saphyr::Options::default();
    options.strict_booleans = true;
    options.allow_numeric_underscores = false;
    options.lowercase_radix_prefixes_only = true;
    options.bom_inside_document_as_content = true;
    // The parser compares keys as written. `JsonVisitor` compares them as the
    // `yaml` package does.
    options.duplicate_keys = serde_saphyr::DuplicateKeyPolicy::PassThrough;
    // `max_events` still stops nested aliases that grow without end.
    let mut budget = Budget::default();
    budget.max_depth = MAX_DEPTH;
    budget.enforce_alias_anchor_ratio = false;
    options.budget = Some(budget);
    options.non_finite_float_policy = serde_saphyr::NonFiniteFloatPolicy::PassThrough;
    options.merge_keys = serde_saphyr::MergeKeyPolicy::AsOrdinary;
    // `!!binary` keeps its base64 text; decoded, it can be bytes no string holds.
    options.ignore_binary_tag_for_string = true;
    options.with_snippet = false;
    options
}

fn read_error(e: &serde_saphyr::Error) -> ReadError {
    use serde_saphyr::Error;
    let at = e.location().filter(|at| at.line() > 0);
    let (line, column) = (at.map(|at| at.line()), at.map(|at| at.column()));
    let message = match e.budget_breach() {
        Some(BudgetBreach::Depth { .. }) => {
            format!("the document is nested more than {MAX_DEPTH} levels deep")
        }
        Some(_) => "the document is too large, with its aliases counted out".to_string(),
        // The library names its own options and Rust types here.
        None if matches!(
            e.without_snippet(),
            Error::InvalidScalar { .. }
                | Error::InvalidBooleanStrict { .. }
                | Error::NumericUnderscoresDisabled { .. }
                | Error::UppercaseRadixPrefixDisabled { .. }
                | Error::UnexpectedValueForUnit { .. }
        ) =>
        {
            "the value does not fit its tag".to_string()
        }
        None => {
            let text = e.to_string();
            text.strip_suffix(&At(line, column).to_string())
                .unwrap_or(&text)
                .to_string()
        }
    };
    ReadError {
        message,
        line,
        column,
    }
}

/// A node as JSON, and the first repeated key in it. `serde_json::Value` alone
/// refuses a null key.
struct Json {
    value: Value,
    /// Carried as data: an error made in a visitor has no position.
    repeat: Option<Box<ReadError>>,
}

impl From<Value> for Json {
    fn from(value: Value) -> Self {
        Json {
            value,
            repeat: None,
        }
    }
}

impl<'de> Deserialize<'de> for Json {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let Tagged(Untagged(json), tag) = Tagged::deserialize(deserializer)?;
        Ok(match tag {
            Some(tag) if is_own_tag(&tag) => Json {
                value: own_tagged(json.value),
                ..json
            },
            _ => json,
        })
    }
}

/// Whether `tag` is an application's own. The parser gives a tag resolved:
/// `!!str` is `tag:yaml.org,2002:str`.
fn is_own_tag(tag: &str) -> bool {
    let core = tag.strip_prefix("tag:yaml.org,2002:").is_some_and(|name| {
        matches!(
            name,
            "str"
                | "int"
                | "float"
                | "bool"
                | "null"
                | "binary"
                | "set"
                | "omap"
                | "pairs"
                | "seq"
                | "map"
                | "merge"
                | "value"
                | "timestamp"
        )
    });
    !core
}

struct Untagged(Json);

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

/// A mapping key.
struct Key {
    /// The text [`Scalar::key_text`] gives it.
    text: String,
    /// Whether two of these are the same key when their text is: not `.nan`,
    /// which is not equal to itself.
    repeats: bool,
    is_string: bool,
}

impl Key {
    fn string(text: String) -> Self {
        Key {
            text,
            repeats: true,
            is_string: true,
        }
    }

    fn other(scalar: &Scalar) -> Self {
        Key {
            text: scalar.key_text().unwrap_or_default(),
            repeats: !matches!(scalar, Scalar::Float(v) if v.is_nan()),
            is_string: false,
        }
    }
}

impl<'de> Deserialize<'de> for Key {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(KeyVisitor)
    }
}

struct JsonVisitor;

impl<'de> Visitor<'de> for JsonVisitor {
    type Value = Json;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a YAML value")
    }

    fn visit_unit<E>(self) -> Result<Json, E> {
        Ok(Value::Null.into())
    }

    fn visit_none<E>(self) -> Result<Json, E> {
        Ok(Value::Null.into())
    }

    fn visit_some<D: Deserializer<'de>>(self, deserializer: D) -> Result<Json, D::Error> {
        deserializer.deserialize_any(self)
    }

    fn visit_bool<E>(self, v: bool) -> Result<Json, E> {
        Ok(Value::from(v).into())
    }

    fn visit_i64<E>(self, v: i64) -> Result<Json, E> {
        Ok(Value::from(v).into())
    }

    fn visit_u64<E>(self, v: u64) -> Result<Json, E> {
        Ok(Value::from(v).into())
    }

    fn visit_i128<E>(self, v: i128) -> Result<Json, E> {
        Ok(Value::from(v as f64).into())
    }

    fn visit_u128<E>(self, v: u128) -> Result<Json, E> {
        Ok(Value::from(v as f64).into())
    }

    /// A non-finite float is `null`.
    fn visit_f64<E>(self, v: f64) -> Result<Json, E> {
        Ok(Value::from(v).into())
    }

    fn visit_str<E>(self, v: &str) -> Result<Json, E> {
        Ok(Value::from(v).into())
    }

    fn visit_string<E>(self, v: String) -> Result<Json, E> {
        Ok(Value::from(v).into())
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Json, A::Error> {
        let mut out = Vec::new();
        let mut repeat = None;
        while let Some(item) = seq.next_element::<Json>()? {
            repeat = repeat.or(item.repeat);
            out.push(item.value);
        }
        Ok(Json {
            value: Value::Array(out),
            repeat,
        })
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Json, A::Error> {
        let mut out = Map::new();
        let mut repeat = None;
        let mut seen = HashSet::new();
        while let Some(key) = map.next_key::<Spanned<Key>>()? {
            let at = key.referenced;
            let key = key.value;
            if key.repeats && !seen.insert((key.is_string, key.text.clone())) {
                repeat = repeat.or_else(|| {
                    Some(Box::new(ReadError {
                        message: format!("duplicate mapping key: {}", key.text),
                        line: Some(at.line()),
                        column: Some(at.column()),
                    }))
                });
            }
            let item: Json = map.next_value()?;
            repeat = repeat.or(item.repeat);
            out.insert(key.text, item.value);
        }
        Ok(Json {
            value: Value::Object(out),
            repeat,
        })
    }
}

struct KeyVisitor;

impl<'de> Visitor<'de> for KeyVisitor {
    type Value = Key;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a scalar as a mapping key")
    }

    fn visit_unit<E>(self) -> Result<Key, E> {
        Ok(Key::other(&Scalar::Null))
    }

    fn visit_none<E>(self) -> Result<Key, E> {
        Ok(Key::other(&Scalar::Null))
    }

    fn visit_some<D: Deserializer<'de>>(self, deserializer: D) -> Result<Key, D::Error> {
        deserializer.deserialize_any(self)
    }

    fn visit_bool<E>(self, v: bool) -> Result<Key, E> {
        Ok(Key::other(&Scalar::Bool(v)))
    }

    // JavaScript has one number type, so an integer key past 2^53 is rounded.

    fn visit_i64<E>(self, v: i64) -> Result<Key, E> {
        Ok(Key::other(&Scalar::Float(v as f64)))
    }

    fn visit_u64<E>(self, v: u64) -> Result<Key, E> {
        Ok(Key::other(&Scalar::Float(v as f64)))
    }

    fn visit_i128<E>(self, v: i128) -> Result<Key, E> {
        Ok(Key::other(&Scalar::Float(v as f64)))
    }

    fn visit_u128<E>(self, v: u128) -> Result<Key, E> {
        Ok(Key::other(&Scalar::Float(v as f64)))
    }

    fn visit_f64<E>(self, v: f64) -> Result<Key, E> {
        Ok(Key::other(&Scalar::Float(v)))
    }

    fn visit_str<E>(self, v: &str) -> Result<Key, E> {
        Ok(Key::string(v.to_string()))
    }

    fn visit_string<E>(self, v: String) -> Result<Key, E> {
        Ok(Key::string(v))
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
    fn only_a_lowercase_radix_prefix_makes_a_number() {
        assert_eq!(
            read("[0X1F, 0O17, 0B11, 0x1f, 0o17, 0b11, -0o7]"),
            json!(["0X1F", "0O17", "0B11", 31, 15, 3, -7])
        );
    }

    #[test]
    fn a_key_repeats_by_its_javascript_text() {
        for (text, line) in [
            ("a: 1\nb: 2\na: 3\n", 3),
            ("true: a\nTrue: b\n", 2),
            ("1.5: a\n1.50: b\n", 2),
            (".inf: a\n.Inf: b\n", 2),
            ("1: a\n01: b\n", 2),
            ("1: a\n1.0: b\n", 2),
            ("0x10: a\n16: b\n", 2),
            ("~: a\nnull: b\n", 2),
            ("x:\n  - k: 1\n    k: 2\n", 3),
            ("x: { k: 1,\n  k: 2 }\n", 2),
            ("&k a: 1\nb: 2\n*k : 3\n", 3),
        ] {
            let e = to_json(text).expect_err(text);
            assert_eq!(e.line(), Some(line), "{text:?}: {e}");
            assert!(e.message().starts_with("duplicate mapping key: "), "{e}");
        }
        assert_eq!(
            to_json("title: a\ntitle: b\n").unwrap_err().to_string(),
            "duplicate mapping key: title at line 2, column 1"
        );
        // The later value stays, as in JavaScript.
        for text in ["1: a\n'1': b\n", "'1': a\n1: b\n"] {
            assert_eq!(read(text), json!({ "1": "b" }), "{text:?}");
        }
        assert_eq!(read("true: a\n'true': b\n"), json!({ "true": "b" }));
        assert_eq!(read("~: a\n'': b\n"), json!({ "": "b" }));
        assert_eq!(read(".nan: a\n.NaN: b\n"), json!({ "NaN": "b" }));
    }

    #[test]
    fn an_integer_key_past_2_to_the_53_is_rounded() {
        assert_eq!(
            read("9007199254740993: a\n"),
            json!({ "9007199254740992": "a" })
        );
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
        for text in [
            "!!foo 42",
            "!!python/name:x 42",
            "!<tag:example.com,2000:x> 42",
            "%TAG !e! tag:example.com,2000:\n---\n!e!x 42",
        ] {
            assert_eq!(read(text), json!("42"), "{text:?}");
        }
        assert_eq!(
            read("[!!int 42, !!bool true, !!null ~]"),
            json!([42, true, null])
        );
        assert_eq!(read("[!x 1.0, !x .inf, !x ~]"), json!(["1", "", ""]));
        assert_eq!(to_json("!x { k: 1, k: 2 }").unwrap_err().line(), Some(1));
    }

    #[test]
    fn a_byte_order_mark_inside_a_document_is_text() {
        assert_eq!(read("\u{feff}a: \u{feff}b\n"), json!({ "a": "\u{feff}b" }));
    }

    #[test]
    fn limits() {
        let nested = |depth: usize| format!("{}{}", "[".repeat(depth), "]".repeat(depth));
        let (deepest, too_deep) = (nested(MAX_DEPTH), nested(MAX_DEPTH + 1));
        // A test thread's 2 MB is close to what a debug build needs for this.
        std::thread::Builder::new()
            .stack_size(8 * 1024 * 1024)
            .spawn(move || {
                assert!(to_json(&deepest).is_ok());
                assert_eq!(
                    to_json(&too_deep).unwrap_err().message(),
                    "the document is nested more than 64 levels deep"
                );
            })
            .unwrap()
            .join()
            .unwrap();
        let aliases = format!("x: &a 1\ny: [{}]\n", vec!["*a"; 500].join(", "));
        assert_eq!(read(&aliases)["y"].as_array().map(Vec::len), Some(500));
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
    fn a_core_tag_on_a_value_it_does_not_fit() {
        for text in [
            "!!int a",
            "!!int 1_0",
            "!!int 0X1",
            "!!float a",
            "!!bool yes",
            "!!null 'a'",
        ] {
            let e = to_json(text).unwrap_err();
            assert_eq!(e.message(), "the value does not fit its tag", "{text:?}");
            assert_eq!(e.line(), Some(1), "{text:?}");
        }
    }

    #[test]
    fn layouts_around_an_empty_key() {
        assert_eq!(read(": - a\n"), json!({ "": ["a"] }));
        assert!(to_json("a:\n  - b\n  : 2\n").is_err());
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
        assert_eq!(
            to_json(&bomb).unwrap_err().message(),
            "the document is too large, with its aliases counted out"
        );
        assert!(to_json(&"- ".repeat(100_000)).is_err());
    }
}
