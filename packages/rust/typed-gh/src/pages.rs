//! Reading what `gh api --paginate` prints.

use std::borrow::Cow;

use serde_json::Value;

/// The JSON values `gh api --paginate` printed, in order, or `None` when the
/// output is empty or any part of it does not parse.
///
/// gh writes one response after another with nothing between them:
///
/// - GraphQL pages, and REST pages that are objects, are concatenated:
///   `{…}{…}`.
/// - Older gh (seen on 2.4.0 and 2.23.0) concatenates REST array pages too:
///   `[1][2]`.
/// - Newer gh (seen on 2.45.0 to 2.103.3) splices REST array pages into one
///   array: `[1,2]`. It does this on the bytes, so empty first pages leave a
///   comma with nothing before it, `[,1]`, which is not JSON and is read here
///   as `[1]`. A run that fails partway leaves the array open.
///
/// So there is one value per response, except that newer gh has already joined
/// REST array pages. Flatten a REST list; do not count its values. Output cut
/// between two values reads as complete, so check how the run ended first.
///
/// ```
/// use serde_json::json;
///
/// let pages = typed_gh::parse_json_pages(br#"["a]["]["}{"]"#);
/// assert_eq!(pages, Some(vec![json!(["a]["]), json!(["}{"])]));
/// ```
pub fn parse_json_pages(stdout: &[u8]) -> Option<Vec<Value>> {
    read_pages(stdout).ok()
}

/// [`parse_json_pages`], saying what is wrong.
pub(crate) fn read_pages(stdout: &[u8]) -> Result<Vec<Value>, String> {
    let text = without_leading_comma(stdout);
    let pages = serde_json::Deserializer::from_slice(&text)
        .into_iter::<Value>()
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    let Some((_, before_last)) = pages.split_last() else {
        return Err("gh printed nothing".to_owned());
    };
    // Two bare scalars could be one cut in two: only a last value may be one.
    if before_last.iter().any(|v| !v.is_array() && !v.is_object()) {
        return Err("a value that is not an object or array is followed by another".to_owned());
    }
    Ok(pages)
}

/// `stdout`, with the comma dropped from an output that starts `[,`: newer
/// gh's splice of an empty first page. No JSON starts that way.
fn without_leading_comma(stdout: &[u8]) -> Cow<'_, [u8]> {
    let after_comma = trim_json_start(stdout)
        .strip_prefix(b"[")
        .and_then(|rest| trim_json_start(rest).strip_prefix(b","));
    match after_comma {
        Some(rest) => Cow::Owned([b"[", rest].concat()),
        None => Cow::Borrowed(stdout),
    }
}

/// `text` from its first byte that is not JSON's white space.
/// `trim_ascii_start` drops a form feed too, which JSON does not allow.
fn trim_json_start(text: &[u8]) -> &[u8] {
    let start = text
        .iter()
        .position(|byte| !matches!(byte, b' ' | b'\t' | b'\n' | b'\r'))
        .unwrap_or(text.len());
    &text[start..]
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn flat(stdout: &str) -> Option<Vec<Value>> {
        let pages = parse_json_pages(stdout.as_bytes())?;
        Some(
            pages
                .into_iter()
                .flat_map(|page| match page {
                    Value::Array(items) => items,
                    other => vec![other],
                })
                .collect(),
        )
    }

    #[test]
    fn a_scalar_is_only_read_as_the_last_value() {
        for bad in ["1 2", "1[2]", r#""a""b""#, "[1] 2 [3]"] {
            assert_eq!(parse_json_pages(bad.as_bytes()), None, "{bad}");
        }
        assert_eq!(parse_json_pages(b"[1] 2"), Some(vec![json!([1]), json!(2)]));
    }

    #[test]
    fn values_printed_one_after_another() {
        assert_eq!(
            parse_json_pages(b"[1][2]"),
            Some(vec![json!([1]), json!([2])])
        );
        assert_eq!(
            parse_json_pages(br#"{"a":1}{"a":2}"#),
            Some(vec![json!({"a": 1}), json!({"a": 2})])
        );
        assert_eq!(
            parse_json_pages(b"[\n  1\n]\n[\n  2\n]\n"),
            Some(vec![json!([1]), json!([2])])
        );
    }

    #[test]
    fn brackets_braces_and_quotes_in_strings_are_not_boundaries() {
        let pages = [
            json!([{ "s": "a][b", "t": "\"]" }]),
            json!([{ "s": "c}{d", "t": "\\" }]),
            json!([{ "}{": "] [ \\\"}{", "u": "é 😀" }]),
        ];
        let printed: String = pages.iter().map(Value::to_string).collect();
        assert_eq!(parse_json_pages(printed.as_bytes()), Some(pages.to_vec()));
    }

    #[test]
    fn what_newer_gh_splices() {
        // Recorded from gh 2.45.0 to 2.103.3.
        let cases = [
            (
                r#"[{"s":"a][b"},{"s":"c}{d"}]"#,
                json!([{"s": "a][b"}, {"s": "c}{d"}]),
            ),
            ("[1 ,2]", json!([1, 2])),
            ("[ ]", json!([])),
            ("[1  ]", json!([1])),
            ("[,1]", json!([1])),
            ("[ ,1,2]", json!([1, 2])),
        ];
        for (stdout, items) in cases {
            assert_eq!(flat(stdout).map(Value::from), Some(items), "{stdout}");
        }
    }

    #[test]
    fn a_comma_is_dropped_only_where_gh_leaves_one() {
        assert_eq!(
            parse_json_pages(br#"["[,1]"]"#),
            Some(vec![json!(["[,1]"])])
        );
        for bad in ["[[,1]]", "[1,,2]", "[,,1]"] {
            assert_eq!(parse_json_pages(bad.as_bytes()), None, "{bad}");
        }
    }

    #[test]
    fn none_for_what_does_not_parse() {
        for bad in [
            "",
            "  \n",
            "not json",
            "[1][2",
            r#"{"a":"}""#,
            "[1]]",
            "[1}[2]",
            // Newer gh, a failure after some pages.
            r#"[1,2{"message":"Server Error"}"#,
        ] {
            assert_eq!(parse_json_pages(bad.as_bytes()), None, "{bad:?}");
        }
    }
}
