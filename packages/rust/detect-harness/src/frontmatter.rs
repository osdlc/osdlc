//! A minimal front matter reader, the only markdown function the readers need.
//!
//! `frontmatter-lossless` finds the front matter block; this module parses it
//! as YAML. Reads are lenient (`split_lenient` accepts a BOM, leading blank
//! lines and padded fence lines). Nothing is written back.

use std::sync::OnceLock;

use regex::{Captures, Regex};
use serde_json::Value;

use crate::json::{Json, js_ordered, js_string};

/// Split `text` into its raw front matter YAML (or `None`) and the body. With
/// no front matter the body is the whole input; otherwise it is exactly what
/// follows the closing fence line.
///
/// As lenient as [`parse_frontmatter`]: a document that parses also splits.
/// Read-only: the tolerated framing is not recorded, so never rebuild a file
/// from the pair.
pub fn split_frontmatter(text: &str) -> (Option<&str>, &str) {
    match frontmatter_lossless::split_lenient(text) {
        Some(s) => (Some(s.yaml), s.body),
        None => (None, text),
    }
}

fn re(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("a constant pattern compiles"))
}

/// `raw` with every top-level `argument-hint` whose unquoted value starts on
/// the same line quoted, so YAML reads it as the text the author typed. Claude
/// Code reads the value as text, but forms such as `[pr-number] [priority]` or
/// `[--fix] <path>` are not valid YAML. The indented lines right below continue
/// the value, joined with a space, as YAML folds them.
fn quote_argument_hint(raw: &str) -> String {
    static HINT: OnceLock<Regex> = OnceLock::new();
    static COMMENT: OnceLock<Regex> = OnceLock::new();
    // `regex` has no look-ahead, so the first character is matched and the
    // quote, block and comment indicators are left out of its class.
    // CRLF mode: `$` also ends a line before `\r\n` and `.` stops at `\r`, as
    // in JavaScript.
    let hint = re(
        &HINT,
        r"(?mR)^argument-hint:[ \t]+([^'\x22|># \t\r\n\x0B\x0C].*?)[ \t]*$((?:\r?\n[ \t]+\S.*)*)",
    );
    // A `#` at the start of a line or after a space starts a comment.
    let comment = re(&COMMENT, r"(?:^|[ \t]+)#.*$");
    hint.replace_all(raw, |c: &Captures<'_>| {
        let lines: Vec<String> = std::iter::once(&c[1])
            .chain(c[2].lines())
            .map(|l| {
                comment
                    .replace(l.trim_matches([' ', '\t']), "")
                    .into_owned()
            })
            .filter(|l| !l.is_empty())
            .collect();
        let quoted = Value::String(lines.join(" ")).to_string();
        format!("argument-hint: {quoted}")
    })
    .into_owned()
}

/// The keys [`raw_fields`] reads when the block is not valid YAML.
const RAW_KEYS: [&str; 3] = ["name", "description", "argument-hint"];

/// `name`, `description` and `argument-hint` read line by line from a block
/// that is not valid YAML. A value is the rest of its `key:` line, without a
/// comment or matching outer quotes; a `|` or `>` value is the indented lines
/// below it.
fn raw_fields(raw: &str) -> Json {
    static LINE: OnceLock<Regex> = OnceLock::new();
    static BLOCK: OnceLock<Regex> = OnceLock::new();
    static COMMENT: OnceLock<Regex> = OnceLock::new();
    static QUOTED: OnceLock<Regex> = OnceLock::new();
    let line_re = re(&LINE, r"^([A-Za-z][\w-]*):(?:[ \t]+(.*?))?[ \t]*$");
    let block_re = re(&BLOCK, r"^[|>][+-]?$");
    let comment = re(&COMMENT, r"(?:^|[ \t]+)#.*$");
    let quoted = re(&QUOTED, r"^(?:'(.*?)'|\x22(.*?)\x22)(?:[ \t]+#.*)?$");
    let mut out = Json::new();
    let lines: Vec<&str> = raw
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect();
    let mut i = 0;
    while i < lines.len() {
        let Some(m) = line_re.captures(lines[i]) else {
            i += 1;
            continue;
        };
        let key = &m[1];
        if !RAW_KEYS.contains(&key) || out.contains_key(key) {
            i += 1;
            continue;
        }
        let value = m.get(2).map_or("", |v| v.as_str());
        if block_re.is_match(value) {
            let mut block = Vec::new();
            while i + 1 < lines.len()
                && (lines[i + 1].starts_with([' ', '\t']) || lines[i + 1].is_empty())
            {
                i += 1;
                block.push(lines[i].trim());
            }
            let sep = if value.starts_with('>') { " " } else { "\n" };
            out.insert(key.into(), Value::String(block.join(sep).trim().to_owned()));
            i += 1;
            continue;
        }
        let text = match quoted.captures(value) {
            Some(q) => q
                .get(1)
                .or_else(|| q.get(2))
                .map_or("", |t| t.as_str())
                .to_owned(),
            None => comment.replace(value, "").into_owned(),
        };
        out.insert(key.into(), Value::String(text));
        i += 1;
    }
    out
}

/// Parse the leading front matter block into an object, or `None` when it is
/// absent or not a mapping. An empty block yields `{}`. Values are the raw
/// YAML types, uncoerced.
///
/// Claude Code accepts some front matter that is not valid YAML, so the parse
/// is lenient in two steps. An unquoted `argument-hint` value is always read
/// as text. When the block is still not valid YAML, `name`, `description`
/// and `argument-hint` are read from their raw lines and the other keys are
/// dropped.
pub fn parse_frontmatter(text: &str) -> Option<Json> {
    let raw = frontmatter_lossless::split_lenient(text)?.yaml;
    // The block arrives without its last line break. JavaScript's `yaml` reads
    // a block scalar that ends the text as if a break were there (`|` keeps
    // one trailing `\n`); libyaml does not, so a missing break is put back.
    let mut text = quote_argument_hint(raw);
    if !text.ends_with('\n') {
        text.push('\n');
    }
    let data = match yaml_splice::read::to_json(&text) {
        Ok(v) => v,
        Err(_) => return Some(raw_fields(raw)),
    };
    match js_ordered(data) {
        Value::Null => Some(Json::new()),
        Value::Object(map) => Some(map),
        _ => None,
    }
}

/// A front matter value as a trimmed string: a string trimmed, nothing as
/// empty, anything else as JavaScript's `String` writes it.
pub fn frontmatter_string(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(v) => js_string(v).trim().to_owned(),
    }
}

/// The `argument-hint` field, trimmed, or `None` when it is unset, blank or
/// not text. [`parse_frontmatter`] reads an unquoted value such as
/// `[pr-number] [priority]` as text, so the hint reads as the author typed it.
pub fn argument_hint_of(fm: &Json) -> Option<String> {
    let hint = fm.get("argument-hint")?.as_str()?.trim();
    (!hint.is_empty()).then(|| hint.to_owned())
}
