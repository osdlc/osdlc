//! [`scaffold`]: a starting document from a contract, with the frontmatter keys, sections
//! and blocks it asks for. The TypeScript package's `Contract.scaffold` writes the same text
//! for the same YAML contract.
//!
//! The walk reads the grammar through `slots.rs`, as validation does. A value is one of a few
//! candidates, each tried against its schema; when none passes, it is `TODO`, which
//! validation then reports. Rules are functions, so nothing here tries to satisfy them.

use std::collections::HashSet;

use serde_json::{Value, json};

use crate::camel::to_camel_key;
use crate::contract::{Contract, EveryItem, LeafConfig, LeafSpec, SectionSeq, Spec};
use crate::js;
use crate::schema::{ConstValue, Schema, StringFormat};
use crate::slots::{Slot, content_leaves, select_key, slots_of};
use crate::tree::BlockKind;

/// The text written where the contract does not say what to write.
const TODO: &str = "TODO";

/// The most items, rows or sections written for one minimum, so an absurd one cannot run
/// away.
const MAX_REPEAT: f64 = 1000.0;

/// The deepest heading markdown has.
const MAX_DEPTH: usize = 6;

/// Write a document to start from: the frontmatter keys the schema requires, the required
/// sections in declared order, and a block for each content leaf (a table's header, a list, a
/// code fence, a paragraph). Optional keys and sections are left out. The text is the same on
/// every call, and empty when the contract asks for nothing.
///
/// A value that cannot be worked out, such as one for a `pattern`, is `TODO`. Custom rules,
/// `requires` and `forbids` are not looked at. Validate the text to list what is left to fill
/// in. The text it writes may change in a minor release.
///
/// ```
/// use markdown_contract::{load_contract, scaffold, validate};
///
/// let contract = load_contract("\
/// mcVersion: 2
/// kind: contract
/// frontmatter:
///   type: object
///   required: [status]
///   properties:
///     status: { enum: [open, accepted] }
/// body:
///   sections:
///     - section: Context
/// ")?;
/// let document = scaffold(&contract);
/// assert_eq!(document, "---\nstatus: open\n---\n\n## Context\n");
/// assert!(validate(&document, &contract, "new.md").is_empty());
/// # Ok::<(), markdown_contract::DeclarativeError>(())
/// ```
pub fn scaffold(contract: &Contract) -> String {
    let mut blocks = Vec::new();
    if let Some(frontmatter) = &contract.frontmatter {
        let schema = &frontmatter.schema;
        if !accepts(schema, &json!({})) {
            let lines = yaml_lines(&starter_value(schema));
            blocks.push(format!("---\n{}\n---", lines.join("\n")));
        }
    }
    if let Some(body) = &contract.body {
        write_level(body, 2, &mut blocks);
    }
    if blocks.is_empty() {
        String::new()
    } else {
        blocks.join("\n\n") + "\n"
    }
}

/// How many of a thing to write for a declared minimum.
fn repeat_count(min: Option<f64>) -> usize {
    let n = min.unwrap_or(0.0).ceil();
    if n > 0.0 {
        n.min(MAX_REPEAT) as usize
    } else {
        0
    }
}

/// `TODO`, `TODO 2`, `TODO 3` and so on, without those that are `taken`.
fn placeholders(taken: impl Fn(&str) -> bool) -> impl Iterator<Item = String> {
    (1..)
        .map(|n| match n {
            1 => TODO.to_string(),
            n => format!("{TODO} {n}"),
        })
        .filter(move |text| !taken(text))
}

// ── The body ──────────────────────────────────────────────────────────────────────────

/// Write one level's required sections, in declared order, with headings at `depth`.
fn write_level(seq: &SectionSeq, depth: usize, blocks: &mut Vec<String>) {
    if depth > MAX_DEPTH {
        return;
    }
    let heading = |name: &str| format!("{} {}", "#".repeat(depth), escape_inline(name));
    // A gap's sections are undeclared, and no two at a level may share a camelCase key.
    let declared: HashSet<String> = slots_of(&seq.specs)
        .iter()
        .flat_map(|slot| slot.names.iter().map(|name| to_camel_key(name)))
        .collect();
    let mut unknown = placeholders(|text| declared.contains(&to_camel_key(text)));
    for spec in &seq.specs {
        if let Spec::Gap(gap) = spec {
            let count = repeat_count(gap.min.map(|n| n as f64));
            blocks.extend(unknown.by_ref().take(count).map(|name| heading(&name)));
            continue;
        }
        for slot in slots_of(std::slice::from_ref(spec)) {
            if slot.optional {
                continue;
            }
            for _ in 0..repeat_count(slot.min.map(|n| n as f64)).max(1) {
                blocks.push(heading(slot.names.first().map_or("", String::as_str)));
                write_section(&slot, depth, blocks);
            }
        }
    }
}

/// Write what goes under a slot's heading: its anchor, its content and its child sections.
/// The leaves bound by `^anchor` come before the labelled ones, so that something always
/// stands between two lists, which markdown would otherwise read as one.
fn write_section(slot: &Slot<'_>, depth: usize, blocks: &mut Vec<String>) {
    let Some(opts) = slot.opts else { return };
    if let Some(anchor) = &opts.anchor {
        blocks.push(format!("^{anchor}"));
    }
    let mut leaves = opts
        .content
        .as_ref()
        .map(content_leaves)
        .unwrap_or_default();
    leaves.sort_by_key(|(key, _)| key.map(js::key_order));
    // A paragraph that reads as a leaf's label would be taken for it.
    let labels: Vec<String> = leaves
        .iter()
        .filter_map(|(_, leaf)| leaf.label.as_deref().map(|l| select_key(l, ':')))
        .collect();
    let paragraph = placeholders(|text| labels.contains(&select_key(text, ':')))
        .next()
        .expect("there is always a next number");
    for (key, leaf) in &leaves {
        if leaf.label.is_some() {
            continue;
        }
        blocks.push(match leaf.kind {
            BlockKind::Paragraph => paragraph.clone(),
            _ => leaf_block(leaf),
        });
        if let Some(key) = key {
            blocks.push(format!("^{key}"));
        }
    }
    for (_, leaf) in &leaves {
        let Some(label) = &leaf.label else { continue };
        let label = format!("{}:", escape_line(strip_colon(label)));
        if leaf.kind == BlockKind::Paragraph {
            blocks.push(format!("{label} {}", leaf_block(leaf)));
        } else {
            blocks.push(label);
            blocks.push(leaf_block(leaf));
        }
    }
    if let Some(children) = &opts.children {
        write_level(children, depth + 1, blocks);
    }
}

/// `label` as `select_key` reads it, in its own case.
fn strip_colon(label: &str) -> &str {
    let trimmed = js::trim(label);
    js::trim(trimmed.strip_suffix(':').unwrap_or(trimmed))
}

/// The smallest block of the leaf's kind.
fn leaf_block(leaf: &LeafSpec) -> String {
    match leaf.kind {
        BlockKind::Table => table_block(leaf),
        BlockKind::List => list_block(leaf),
        BlockKind::Code => {
            let lang = match &leaf.config {
                Some(LeafConfig::Code(cfg)) => cfg.lang.as_deref().unwrap_or(""),
                _ => "",
            };
            format!("```{lang}\n```")
        }
        BlockKind::Paragraph => TODO.into(),
    }
}

/// A table's header, and `min_rows` rows of empty cells or, where a cell may not be empty,
/// text.
fn table_block(leaf: &LeafSpec) -> String {
    let todo = [TODO.to_string()];
    let (columns, cells, min_rows) = match &leaf.config {
        Some(LeafConfig::Table(cfg)) => (&cfg.columns[..], &cfg.cells[..], cfg.min_rows),
        _ => (&[][..], &[][..], None),
    };
    let columns = if columns.is_empty() { &todo } else { columns };
    let row = |cells: Vec<String>| format!("| {} |", cells.join(" | "));
    let cell = |column: &String| {
        cells
            .iter()
            .find(|(name, _)| name == column)
            .map_or(String::new(), |(_, schema)| {
                escape_inline(&starter_text(schema, ""))
            })
    };
    let mut rows = vec![
        row(columns.iter().map(|c| escape_inline(c)).collect()),
        row(columns.iter().map(|_| "---".into()).collect()),
    ];
    let body = row(columns.iter().map(cell).collect());
    rows.extend(std::iter::repeat_n(body, repeat_count(min_rows)));
    rows.join("\n")
}

/// A list of `min_items` items, at least one.
fn list_block(leaf: &LeafSpec) -> String {
    let (every_item, min_items, ordered) = match &leaf.config {
        Some(LeafConfig::List(cfg)) => (
            cfg.every_item.as_ref(),
            cfg.min_items,
            cfg.ordered == Some(true),
        ),
        _ => (None, None, false),
    };
    let text = match every_item {
        None => TODO.into(),
        Some(EveryItem::Checkbox) => format!("[ ] {TODO}"),
        Some(EveryItem::Schema(schema)) => escape_line(&starter_text(schema, TODO)),
    };
    let items: Vec<String> = (1..=repeat_count(min_items).max(1))
        .map(|i| {
            if ordered {
                format!("{i}. {text}")
            } else {
                format!("- {text}")
            }
        })
        .collect();
    items.join("\n")
}

/// Plain text as markdown that reads back as the same text on one line: a character that
/// could start inline markup gets a backslash. A `_` between two letters or digits cannot.
fn escape_inline(text: &str) -> String {
    let mut chars: Vec<char> = Vec::new();
    for c in text.chars() {
        // A run of line breaks is one space.
        if !matches!(c, '\r' | '\n') {
            chars.push(c);
        } else if !matches!(chars.last(), Some('\n')) {
            chars.push('\n');
        }
    }
    for c in &mut chars {
        if *c == '\n' {
            *c = ' ';
        }
    }
    let is_word = |c: Option<&char>| c.is_some_and(char::is_ascii_alphanumeric);
    let is_gap = |c: Option<&char>| c.is_none_or(|c| matches!(c, ' ' | '\t'));
    let mut out = String::with_capacity(text.len());
    for (i, &c) in chars.iter().enumerate() {
        let prev = i.checked_sub(1).and_then(|i| chars.get(i));
        let next = chars.get(i + 1);
        let escape = match c {
            '\\' | '`' | '*' | '[' | '|' | '~' => true,
            '<' | '&' => !is_gap(next),
            '#' => is_gap(prev),
            '_' => !(is_word(prev) && is_word(next)),
            _ => false,
        };
        if escape {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// [`escape_inline`] for text that starts a line, where `1.`, `-` or `>` would start a block.
fn escape_line(text: &str) -> String {
    let mut out = escape_inline(text);
    let digits = out.bytes().take_while(u8::is_ascii_digit).count();
    let mut rest = out[digits..].chars();
    let (first, second) = (rest.next(), rest.next());
    let starts_block = match first {
        Some('.' | ')') if digits > 0 => matches!(second, None | Some(' ' | '\t')),
        Some('>') => digits == 0,
        Some('-' | '+' | '=') if digits == 0 => {
            matches!(second, None | Some(' ' | '\t')) || second == first
        }
        _ => false,
    };
    if starts_block {
        out.insert(digits, '\\');
    }
    out
}

// ── Starter values ────────────────────────────────────────────────────────────────────

/// A starter value, with an object's keys in the order they are written.
enum Starter {
    /// a string, boolean, null or finite number
    Scalar(Value),
    /// a constant, which may be infinite or NaN, as a JSON number may not
    Number(f64),
    List(Vec<Starter>),
    Map(Vec<(String, Starter)>),
}

fn accepts(schema: &Schema, value: &Value) -> bool {
    schema.safe_parse(Some(value)).is_ok()
}

/// The first candidate `schema` accepts, else `fallback`.
fn first_accepted(schema: &Schema, candidates: Vec<Value>, fallback: Value) -> Starter {
    let found = candidates.into_iter().find(|c| accepts(schema, c));
    Starter::Scalar(found.unwrap_or(fallback))
}

/// A starter value for a frontmatter schema. An object holds only the keys it cannot do
/// without.
fn starter_value(schema: &Schema) -> Starter {
    match schema {
        // The empty string where it passes, else a value of the format, else `TODO`.
        Schema::String { .. } => first_accepted(schema, vec![json!(""), json!(TODO)], json!(TODO)),
        Schema::Format { format, .. } => first_accepted(
            schema,
            vec![json!(""), json!(format_value(*format)), json!(TODO)],
            json!(TODO),
        ),
        // 0 where it passes, else the nearest bound.
        Schema::Number { min, max, .. } => {
            let mut candidates = vec![json!(0.0)];
            for bound in [min, max].into_iter().flatten() {
                candidates.extend([json!(bound), json!(bound.ceil()), json!(bound.floor())]);
            }
            first_accepted(schema, candidates, json!(0.0))
        }
        Schema::Boolean => Starter::Scalar(json!(false)),
        Schema::Array { of, min, .. } => {
            Starter::List((0..repeat_count(*min)).map(|_| starter_value(of)).collect())
        }
        Schema::Object { fields, .. } => {
            let mut required: Vec<_> = fields
                .iter()
                .filter(|(_, field)| field.safe_parse(None).is_err())
                .collect();
            required.sort_by_key(|(key, _)| js::key_order(key));
            let value = |(key, field): &(String, Schema)| (key.clone(), starter_value(field));
            Starter::Map(required.into_iter().map(value).collect())
        }
        // Zod keeps the options as object keys, so the TypeScript package's first is this one.
        Schema::Enum(options) => {
            Starter::Scalar(json!(options.iter().min_by_key(|o| js::key_order(o))))
        }
        Schema::Const(value) => match value {
            ConstValue::String(s) => Starter::Scalar(json!(s)),
            ConstValue::Number(n) => Starter::Number(*n),
            ConstValue::Bool(b) => Starter::Scalar(json!(b)),
            ConstValue::Null => Starter::Scalar(Value::Null),
        },
        Schema::Nullable(_) => Starter::Scalar(Value::Null),
        Schema::Default(inner) | Schema::Optional(inner) | Schema::Described { inner, .. } => {
            starter_value(inner)
        }
    }
}

/// Starter text for a table cell or list item: `preferred` when `schema` accepts it, else the
/// text of its starter value, else `TODO`.
fn starter_text(schema: &Schema, preferred: &str) -> String {
    let text = match starter_value(schema) {
        Starter::Scalar(Value::String(s)) => s,
        Starter::Scalar(Value::Bool(b)) => b.to_string(),
        Starter::Scalar(Value::Number(n)) => js::num(n.as_f64().unwrap_or(0.0)),
        Starter::Number(n) => js::num(n),
        _ => String::new(),
    };
    [preferred.to_string(), text]
        .into_iter()
        .find(|t| accepts(schema, &json!(t)))
        .unwrap_or_else(|| TODO.into())
}

/// One value of each string format.
fn format_value(format: StringFormat) -> &'static str {
    match format {
        StringFormat::Email => "name@example.com",
        StringFormat::Url => "https://example.com",
        StringFormat::Uuid => "00000000-0000-0000-0000-000000000000",
        StringFormat::Hostname => "example.com",
        StringFormat::Datetime => "1970-01-01T00:00:00Z",
        StringFormat::Date => "1970-01-01",
        StringFormat::Time => "00:00:00",
        StringFormat::Duration => "PT0S",
        StringFormat::Ipv4 => "0.0.0.0",
        StringFormat::Ipv6 => "::",
        StringFormat::Cidrv4 => "0.0.0.0/0",
        StringFormat::Cidrv6 => "::/0",
        StringFormat::Nanoid => "000000000000000000000",
        StringFormat::Cuid => "c00000000",
        StringFormat::Cuid2 => "a0",
        StringFormat::Ulid => "00000000000000000000000000",
        StringFormat::Base64 => "",
        StringFormat::Emoji => "📝",
        StringFormat::E164 => "+10000000000",
    }
}

// ── YAML ──────────────────────────────────────────────────────────────────────────────

/// `value` as block YAML lines. An empty map or list is one line. Written by hand because the
/// TypeScript package has to give the same bytes, and the two YAML libraries quote and wrap
/// differently.
fn yaml_lines(value: &Starter) -> Vec<String> {
    match value {
        Starter::Scalar(Value::String(s)) => vec![yaml_string(s)],
        Starter::Scalar(Value::Number(n)) => vec![js::num(n.as_f64().unwrap_or(0.0))],
        Starter::Number(n) if n.is_nan() => vec![".nan".into()],
        Starter::Number(n) if n.is_infinite() => {
            vec![if *n > 0.0 { ".inf" } else { "-.inf" }.into()]
        }
        Starter::Number(n) => vec![js::num(*n)],
        Starter::Scalar(other) => vec![other.to_string()],
        Starter::List(items) if items.is_empty() => vec!["[]".into()],
        Starter::List(items) => items
            .iter()
            .flat_map(|item| {
                yaml_lines(item)
                    .into_iter()
                    .enumerate()
                    .map(|(i, line)| format!("{}{line}", if i == 0 { "- " } else { "  " }))
            })
            .collect(),
        Starter::Map(entries) if entries.is_empty() => vec!["{}".into()],
        Starter::Map(entries) => entries
            .iter()
            .flat_map(|(key, item)| {
                let key = yaml_string(key);
                let lines = yaml_lines(item);
                let nested = match item {
                    Starter::Scalar(_) | Starter::Number(_) => false,
                    Starter::List(items) => !items.is_empty(),
                    Starter::Map(entries) => !entries.is_empty(),
                };
                if nested {
                    std::iter::once(format!("{key}:"))
                        .chain(lines.iter().map(|line| format!("  {line}")))
                        .collect()
                } else {
                    vec![format!("{key}: {}", lines[0])]
                }
            })
            .collect(),
    }
}

/// A string, in double quotes unless it is plain words that start with a letter and that no
/// YAML version reads as something else.
fn yaml_string(text: &str) -> String {
    const RESERVED: [&str; 9] = ["true", "false", "null", "yes", "no", "on", "off", "y", "n"];
    let plain = text.starts_with(|c: char| c.is_ascii_alphabetic())
        && text.split(' ').all(|word| {
            !word.is_empty()
                && word
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '/' | '-'))
        })
        && !RESERVED.iter().any(|w| text.eq_ignore_ascii_case(w));
    if plain {
        return text.into();
    }
    // Characters JSON leaves as they are and a YAML reader may refuse or fold.
    json!(text)
        .to_string()
        .chars()
        .map(|c| match c {
            '\u{7f}'..='\u{9f}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{feff}'
            | '\u{fffe}'
            | '\u{ffff}' => {
                format!("\\u{:04x}", c as u32)
            }
            c => c.into(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::FrontmatterSpec;
    use crate::declarative::load_contract;

    // Not in the suite: only a contract built in code can hold these numbers here, since
    // YAML's `.inf` and `.nan` are read as null.
    #[test]
    fn numbers_that_are_not_finite() {
        let constant = |n: f64| Schema::Const(ConstValue::Number(n));
        let list = Schema::Array {
            of: Box::new(Schema::Boolean),
            min: Some(f64::NAN),
            max: None,
        };
        let schema = Schema::Object {
            fields: vec![
                ("a".into(), constant(f64::INFINITY)),
                ("b".into(), constant(f64::NEG_INFINITY)),
                ("c".into(), constant(f64::NAN)),
                ("d".into(), list),
            ],
            strict: false,
        };
        assert_eq!(
            scaffold(&Contract::new().frontmatter(FrontmatterSpec { schema })),
            "---\na: .inf\nb: -.inf\nc: .nan\nd: []\n---\n"
        );
    }

    #[test]
    fn numbers_that_are_not_finite_are_refused_in_yaml() {
        for frontmatter in ["{ const: .inf }", "{ type: array, minItems: .nan }"] {
            let yaml = format!(
                "mcVersion: 2\nkind: contract\nfrontmatter:\n  type: object\n  properties:\n    a: {frontmatter}\n"
            );
            assert!(load_contract(&yaml).is_err(), "{frontmatter}");
        }
    }
}
