//! A tiny YAML-frontmatter builder tailored to the Agent Skills spec.
//!
//! Deliberately avoids pulling in a full YAML crate. Most frontmatter is a
//! flat map of strings and booleans, with a list or a nested map
//! (`metadata`, an override) here and there, so hand-emitting is simpler and
//! gives us byte-stable output for snapshot tests.
//!
//! # Usage
//!
//! ```
//! use agent_adapt::{FieldNaming, FrontmatterDialect};
//! use agent_adapt::render::FrontmatterBuilder;
//!
//! let dialect = FrontmatterDialect {
//!     field_naming: FieldNaming::Kebab,
//!     omit_fields: &[],
//!     emit_user_invocable_default: false,
//! };
//! let mut b = FrontmatterBuilder::new(&dialect);
//! b.scalar("name", "my-skill");
//! b.scalar("description", "Short description");
//! b.list("allowed_tools", &["Read".into(), "Write".into()]);
//! let yaml = b.build();
//! assert!(yaml.starts_with("---\n"));
//! assert!(yaml.contains("allowed-tools:"));
//! ```

use serde_json::Value;

use crate::{FieldNaming, FrontmatterDialect};

/// One emitted key: the name as written, the lines it produced, and the value
/// those lines stand for.
struct Entry {
    name: String,
    lines: Vec<String>,
    /// `None` for text given to [`FrontmatterBuilder::scalar`] that spells
    /// something other than a string, such as a number.
    value: Option<Value>,
}

/// Fluent builder that emits a YAML frontmatter block (`---` delimited)
/// honoring a [`FrontmatterDialect`].
///
/// Fields are added in the order the caller pushes them; insertion order
/// is preserved so output is deterministic and snapshot-testable. Field
/// names passed to the builder use the *canonical* snake_case form; the
/// builder converts to kebab-case when the dialect requires it.
pub struct FrontmatterBuilder<'a> {
    dialect: &'a FrontmatterDialect,
    /// One entry per emitted key. Grouped rather than flat so an override
    /// can replace one key in place, and compare against what it replaced —
    /// see [`FrontmatterBuilder::apply_overrides`].
    entries: Vec<Entry>,
}

impl<'a> FrontmatterBuilder<'a> {
    /// Start a new frontmatter block with the given dialect.
    pub fn new(dialect: &'a FrontmatterDialect) -> Self {
        Self {
            dialect,
            entries: Vec::new(),
        }
    }

    fn render_name(&self, canonical: &str) -> String {
        match self.dialect.field_naming {
            FieldNaming::Snake => canonical.to_string(),
            FieldNaming::Kebab => canonical.replace('_', "-"),
        }
    }

    fn emit(&mut self, name: String, lines: Vec<String>, value: Option<Value>) {
        self.entries.push(Entry { name, lines, value });
    }

    fn is_omitted(&self, canonical: &str) -> bool {
        self.dialect.omit_fields.contains(&canonical)
    }

    /// Emit a scalar field given as text. Empty strings are skipped.
    ///
    /// Text that YAML reads as a number, a boolean or a null is written
    /// plain, so it reads back as that type: that is how a number such as
    /// `temperature` goes through here. A leading `-` is the exception: it is
    /// always quoted.
    ///
    /// Multi-line values automatically use YAML block-scalar syntax
    /// (`description: |`) with indented continuation lines. One that holds a
    /// character a block scalar cannot carry is double-quoted instead.
    pub fn scalar(&mut self, canonical_name: &str, value: &str) -> &mut Self {
        if value.is_empty() || self.is_omitted(canonical_name) {
            return self;
        }
        let name = self.render_name(canonical_name);
        let (lines, reads_back) = match block_scalar(value) {
            Some((header, body)) => {
                let mut lines = vec![format!("{name}: {header}")];
                lines.extend(body.iter().map(|line| format!("  {line}")));
                // `|` ends the text with one line break, however many it had.
                let mut text = body.join("\n").trim_end_matches('\n').to_owned();
                if !text.is_empty() {
                    text.push('\n');
                }
                (lines, Some(Value::String(text)))
            }
            None => (
                vec![format!("{name}: {}", structural_scalar(value))],
                (!reads_as_another_type(value)).then(|| Value::String(value.to_owned())),
            ),
        };
        self.emit(name, lines, reads_back);
        self
    }

    /// [`FrontmatterBuilder::scalar`] for a field that is always a string,
    /// such as a name: text that YAML reads as another type (`404`, `null`,
    /// `2026-10-01`) is double-quoted, so it reads back as a string.
    pub(crate) fn text(&mut self, canonical_name: &str, value: &str) -> &mut Self {
        if reads_as_another_type(value) {
            self.scalar_quoted(canonical_name, value)
        } else {
            self.scalar(canonical_name, value)
        }
    }

    /// Emit a double-quoted scalar, escaped. Used for fields like
    /// `argument-hint` where the spec shows a quoted example. Empty
    /// strings are skipped.
    pub fn scalar_quoted(&mut self, canonical_name: &str, value: &str) -> &mut Self {
        if value.is_empty() || self.is_omitted(canonical_name) {
            return self;
        }
        let name = self.render_name(canonical_name);
        let line = format!("{name}: {}", double_quoted(value));
        self.emit(name, vec![line], Some(Value::String(value.to_owned())));
        self
    }

    /// Emit a boolean field. Unlike scalars, booleans are always written
    /// when the field is not in `omit_fields`.
    pub fn boolean(&mut self, canonical_name: &str, value: bool) -> &mut Self {
        if self.is_omitted(canonical_name) {
            return self;
        }
        let name = self.render_name(canonical_name);
        let line = format!("{name}: {value}");
        self.emit(name, vec![line], Some(Value::Bool(value)));
        self
    }

    /// Emit a list of strings as a YAML block sequence. Empty lists are
    /// skipped — no `foo: []` is emitted.
    pub fn list(&mut self, canonical_name: &str, items: &[String]) -> &mut Self {
        if items.is_empty() || self.is_omitted(canonical_name) {
            return self;
        }
        let name = self.render_name(canonical_name);
        let mut lines = vec![format!("{name}:")];
        for item in items {
            let item = if reads_as_another_type(item) {
                double_quoted(item)
            } else {
                structural_scalar(item)
            };
            lines.push(format!("  - {item}"));
        }
        self.emit(name, lines, Some(Value::from(items)));
        self
    }

    /// Emit an entry at the **top level**: a verbatim field name and an
    /// arbitrary JSON value rendered as YAML.
    ///
    /// No dialect naming conversion and no `omit_fields` check apply — the
    /// key reads back exactly as given. Nested objects render as indented
    /// block maps with sorted keys, arrays as block sequences, and strings,
    /// keys included, are double-quoted whenever a plain scalar would not
    /// parse or would re-parse as a different type.
    ///
    /// An entry whose name matches a field this builder already emitted is
    /// skipped — the modeled field wins, and the frontmatter never carries
    /// a duplicate key.
    ///
    /// # Not the route for unrecognized keys
    ///
    /// Agent Skills frontmatter is a **closed** set of six keys, so a key
    /// the model does not understand cannot be emitted beside the modelled
    /// ones — it goes under `metadata`, and
    /// [`crate::render::render_skill_md`] is what decides that. This method
    /// is the mechanism for emitting one named, spec-shaped key whose value
    /// is a map (`metadata` itself), not a place to pour arbitrary
    /// frontmatter through.
    pub fn raw_entry(&mut self, name: &str, value: &serde_json::Value) -> &mut Self {
        if self.entries.iter().any(|entry| entry.name == name) {
            return self;
        }
        let mut lines = Vec::new();
        emit_yaml_entry(name, value, 0, &mut lines);
        self.emit(name.to_string(), lines, Some(value.clone()));
        self
    }

    /// Merge one target's `sw-overrides` block over what the modelled fields
    /// already wrote, and report the keys that changed nothing.
    ///
    /// Called **last**, after every modelled field, which is the whole
    /// contract: canonical fields render first and the override has the final
    /// word for this one destination. A key the builder already emitted is
    /// replaced *in place*, so a merge never reorders the block; a key it did
    /// not is appended in sorted key order, matching how `emit_yaml_entry`
    /// orders the keys of a nested object.
    ///
    /// # An override outranks `omit_fields`
    ///
    /// No [`FrontmatterDialect::omit_fields`] check applies here, and no
    /// dialect naming conversion: the author named this target and spelled
    /// the key in that harness's own vocabulary, which is more explicit than
    /// a dialect-wide rule about what this crate normally declines to write.
    /// Which keys a target will *accept* is decided before a render, against
    /// [`crate::capabilities::RuntimeCapabilities::overrides`] — the builder
    /// never re-litigates it.
    ///
    /// # The redundancy report
    ///
    /// Returned in sorted key order: every key whose override says what the
    /// lines already written read back as, whether or not the two would be
    /// quoted the same way. The lines already there stay. That is a
    /// diagnostic and never a refusal — the note publishes unchanged, and a
    /// caller reports "this says what the projection says anyway" so the
    /// author can drop it.
    pub fn apply_overrides(
        &mut self,
        overrides: &serde_json::Map<String, serde_json::Value>,
    ) -> Vec<String> {
        let mut redundant = Vec::new();
        let mut pairs: Vec<_> = overrides.iter().collect();
        pairs.sort_by_key(|(name, _)| *name);
        for (name, value) in pairs {
            let mut lines = Vec::new();
            emit_yaml_entry(name, value, 0, &mut lines);
            match self.entries.iter_mut().find(|entry| entry.name == *name) {
                Some(entry) if entry.lines == lines || entry.value.as_ref() == Some(value) => {
                    redundant.push(name.clone());
                }
                Some(entry) => {
                    entry.lines = lines;
                    entry.value = Some(value.clone());
                }
                None => self.emit(name.clone(), lines, Some(value.clone())),
            }
        }
        redundant
    }

    /// Finalize and return the frontmatter block including the surrounding
    /// `---` delimiters.
    pub fn build(self) -> String {
        let mut out = String::from("---\n");
        for entry in &self.entries {
            for line in &entry.lines {
                out.push_str(line);
                out.push('\n');
            }
        }
        out.push_str("---\n");
        out
    }
}

/// Append `key: value` (recursing into arrays and objects) at the given
/// indent level. Object keys are sorted so output is deterministic even
/// when `serde_json` is built with `preserve_order`.
fn emit_yaml_entry(key: &str, value: &Value, indent: usize, out: &mut Vec<String>) {
    let pad = "  ".repeat(indent);
    let yaml_key = string_scalar(key);
    match value {
        Value::Array(items) if items.is_empty() => out.push(format!("{pad}{yaml_key}: []")),
        Value::Object(map) if map.is_empty() => out.push(format!("{pad}{yaml_key}: {{}}")),
        Value::Array(items) => {
            out.push(format!("{pad}{yaml_key}:"));
            for item in items {
                emit_yaml_sequence_item(item, indent + 1, out);
            }
        }
        Value::Object(map) => {
            out.push(format!("{pad}{yaml_key}:"));
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            for k in keys {
                emit_yaml_entry(k, &map[k.as_str()], indent + 1, out);
            }
        }
        scalar => out.push(format!("{pad}{yaml_key}: {}", yaml_scalar(scalar))),
    }
}

/// Append one `- item` sequence entry, recursing for nested collections.
fn emit_yaml_sequence_item(item: &Value, indent: usize, out: &mut Vec<String>) {
    let pad = "  ".repeat(indent);
    match item {
        Value::Array(items) if items.is_empty() => out.push(format!("{pad}- []")),
        Value::Object(map) if map.is_empty() => out.push(format!("{pad}- {{}}")),
        Value::Array(items) => {
            out.push(format!("{pad}-"));
            for nested in items {
                emit_yaml_sequence_item(nested, indent + 1, out);
            }
        }
        Value::Object(map) => {
            out.push(format!("{pad}-"));
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            for k in keys {
                emit_yaml_entry(k, &map[k.as_str()], indent + 1, out);
            }
        }
        scalar => out.push(format!("{pad}- {}", yaml_scalar(scalar))),
    }
}

/// Render a scalar JSON value as a YAML scalar.
fn yaml_scalar(value: &Value) -> String {
    match value {
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => string_scalar(s),
        // Arrays/objects never reach here — the emitters above match them.
        other => other.to_string(),
    }
}

/// Render a string, a map key included, as a YAML scalar that reads back as
/// the same string.
///
/// Emits plain only when re-parsing cannot change its type or structure;
/// anything ambiguous (empty, bool/null/number/date lookalikes, YAML
/// indicator characters, leading/trailing spaces, newlines) is double-quoted.
fn string_scalar(s: &str) -> String {
    if plain_scalar_safe(s) {
        s.to_owned()
    } else {
        double_quoted(s)
    }
}

/// `s` as a scalar that keeps its text: plain unless the plain form would
/// break the line's structure, double-quoted otherwise.
///
/// Narrower than [`plain_scalar_safe`] on purpose. A number or `true` stays
/// plain, because `scalar` carries typed values (`temperature`) as text, and
/// ordinary prose with commas and apostrophes stays byte-stable.
fn structural_scalar(s: &str) -> String {
    let breaks = s.is_empty()
        || s.starts_with(char::is_whitespace)
        || s.ends_with(char::is_whitespace)
        || s.starts_with([
            '-', '?', ':', ',', '[', ']', '{', '}', '#', '&', '*', '!', '|', '>', '\'', '"', '%',
            '@', '`',
        ])
        || s.contains(": ")
        || s.contains(" #")
        || s.contains(needs_escape)
        || s.ends_with(':');
    if breaks {
        double_quoted(s)
    } else {
        s.to_owned()
    }
}

/// The header (`|`, or `|2`) and the lines, not indented yet, of a multi-line
/// value's block scalar. `None` when `value` is one line, or holds a character that
/// only a double-quoted scalar can carry.
fn block_scalar(value: &str) -> Option<(&'static str, Vec<&str>)> {
    if !value.contains('\n')
        || value
            .lines()
            .any(|line| line.contains(|c| c != '\t' && needs_escape(c)))
    {
        return None;
    }
    // YAML takes the block's indentation from its first line with text, so
    // spaces of the value's own up to there have to be told apart from it. A
    // tab too: libyaml takes none before it knows the indentation.
    let mut own_spaces = false;
    for line in value.lines() {
        own_spaces |= line.starts_with([' ', '\t']);
        if !line.trim_start_matches(' ').is_empty() {
            break;
        }
    }
    let header = if own_spaces { "|2" } else { "|" };
    Some((header, value.lines().collect()))
}

/// Characters YAML does not allow in a plain scalar, reads as a line break,
/// or may drop: controls, the Unicode line and paragraph separators, the byte
/// order mark and the two noncharacters.
fn needs_escape(c: char) -> bool {
    c.is_control()
        || matches!(
            c,
            '\u{2028}' | '\u{2029}' | '\u{feff}' | '\u{fffe}' | '\u{ffff}'
        )
}

/// YAML double-quoted style: JSON string escaping, plus a `\u` escape for
/// each [`needs_escape`] character that JSON leaves as it is.
fn double_quoted(s: &str) -> String {
    let json = Value::String(s.to_owned()).to_string();
    let mut out = String::with_capacity(json.len());
    for c in json.chars() {
        if needs_escape(c) {
            out.push_str(&format!("\\u{:04x}", u32::from(c)));
        } else {
            out.push(c);
        }
    }
    out
}

/// Whether YAML reads the plain scalar `s` as something other than a string:
/// a null, a boolean, a number, a date, or YAML 1.1's `=` and `<<`. Covers
/// YAML 1.1 as well as 1.2, since harnesses parse with either.
fn reads_as_another_type(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "true" | "false" | "null" | "~" | "yes" | "no" | "on" | "off" | "y" | "n" | "=" | "<<"
    ) {
        return true;
    }
    let unsigned = lower.strip_prefix(['+', '-']).unwrap_or(&lower);
    if matches!(unsigned, ".inf" | ".nan") {
        return true;
    }
    // YAML 1.1 allows `_` between a number's digits.
    let digits = unsigned.replace('_', "");
    if unsigned.starts_with(|c: char| c.is_ascii_digit() || c == '.')
        && digits.parse::<f64>().is_ok()
    {
        return true;
    }
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if let Some(rest) = digits.strip_prefix(prefix) {
            // Nothing after the prefix counts: a parser may take `0x_`.
            return rest.chars().all(|c| c.is_digit(radix));
        }
    }
    is_sexagesimal(&digits) || is_date(&lower)
}

/// YAML 1.1's base-60 numbers: `12:30`, `1:02:03.5`.
fn is_sexagesimal(s: &str) -> bool {
    s.contains(':')
        && s.split(':').all(|part| {
            part.starts_with(|c: char| c.is_ascii_digit())
                && part.chars().all(|c| c.is_ascii_digit() || c == '.')
        })
}

/// YAML 1.1's timestamps: `2026-10-01`, alone or with a time after it.
/// `lower` is lowercased.
fn is_date(lower: &str) -> bool {
    let mut parts = lower.splitn(3, '-');
    let (Some(year), Some(month), Some(rest)) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    let all_digits = |s: &str| s.chars().all(|c| c.is_ascii_digit());
    year.len() == 4
        && all_digits(year)
        && (1..=2).contains(&month.len())
        && all_digits(month)
        && rest.starts_with(|c: char| c.is_ascii_digit())
        && rest
            .chars()
            .all(|c| c.is_ascii_digit() || matches!(c, 't' | 'z' | ' ' | ':' | '.' | '+' | '-'))
}

fn plain_scalar_safe(s: &str) -> bool {
    let Some(first) = s.chars().next() else {
        return false;
    };
    (first.is_ascii_alphanumeric() || first == '_' || first == '/')
        && !s.ends_with(' ')
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '_' | '-' | '.' | '/'))
        && !reads_as_another_type(s)
        // `nan` and `inf` too, which YAML spells with a dot.
        && s.parse::<f64>().is_err()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn kebab() -> FrontmatterDialect {
        FrontmatterDialect {
            field_naming: FieldNaming::Kebab,
            omit_fields: &[],
            emit_user_invocable_default: false,
        }
    }

    /// A JSON object as the override map the builder takes.
    fn map(value: serde_json::Value) -> serde_json::Map<String, serde_json::Value> {
        match value {
            serde_json::Value::Object(m) => m,
            other => panic!("override fixtures are objects, got {other}"),
        }
    }

    fn snake() -> FrontmatterDialect {
        FrontmatterDialect {
            field_naming: FieldNaming::Snake,
            omit_fields: &[],
            emit_user_invocable_default: false,
        }
    }

    #[test]
    fn empty_block_has_delimiters() {
        let d = kebab();
        let b = FrontmatterBuilder::new(&d);
        assert_eq!(b.build(), "---\n---\n");
    }

    #[test]
    fn a_scalar_that_would_break_the_line_is_double_quoted() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.scalar("description", "Make a page: diagrams of flows");
        b.scalar("model", "#hash-start");
        b.scalar("summary", "plain prose, with an apostrophe's comma");
        b.scalar("temperature", "0.5");
        b.scalar_quoted("argument_hint", "say \"hi\"");
        b.list("tools", &["Bash(git:*)".into(), "- dash".into()]);
        let yaml = b.build();
        assert!(
            yaml.contains("description: \"Make a page: diagrams of flows\"\n"),
            "{yaml}"
        );
        assert!(yaml.contains("model: \"#hash-start\"\n"), "{yaml}");
        assert!(
            yaml.contains("summary: plain prose, with an apostrophe's comma\n"),
            "{yaml}"
        );
        assert!(yaml.contains("temperature: 0.5\n"), "{yaml}");
        assert!(
            yaml.contains("argument-hint: \"say \\\"hi\\\"\"\n"),
            "{yaml}"
        );
        assert!(yaml.contains("  - Bash(git:*)\n  - \"- dash\"\n"), "{yaml}");
    }

    #[test]
    fn scalar_kebab_converts_name() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.scalar("allowed_tools", "x");
        let out = b.build();
        assert!(out.contains("allowed-tools: x"));
        assert!(!out.contains("allowed_tools:"));
    }

    #[test]
    fn scalar_snake_preserves_name() {
        let d = snake();
        let mut b = FrontmatterBuilder::new(&d);
        b.scalar("allowed_tools", "x");
        assert!(b.build().contains("allowed_tools: x"));
    }

    #[test]
    fn empty_scalar_is_skipped() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.scalar("name", "");
        assert_eq!(b.build(), "---\n---\n");
    }

    #[test]
    fn multiline_scalar_uses_block_scalar() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.scalar("description", "line one\nline two");
        let out = b.build();
        assert!(out.contains("description: |"));
        assert!(out.contains("  line one"));
        assert!(out.contains("  line two"));
    }

    #[test]
    fn list_empty_skipped() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.list("allowed_tools", &[]);
        assert_eq!(b.build(), "---\n---\n");
    }

    #[test]
    fn list_emits_block_sequence() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.list("allowed_tools", &["Read".to_string(), "Write".to_string()]);
        let out = b.build();
        assert!(out.contains("allowed-tools:"));
        assert!(out.contains("  - Read"));
        assert!(out.contains("  - Write"));
    }

    #[test]
    fn boolean_always_emitted() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.boolean("disable_model_invocation", true);
        assert!(b.build().contains("disable-model-invocation: true"));
    }

    #[test]
    fn omit_fields_drops_even_when_set() {
        let d = FrontmatterDialect {
            field_naming: FieldNaming::Kebab,
            omit_fields: &["argument_hint"],
            emit_user_invocable_default: false,
        };
        let mut b = FrontmatterBuilder::new(&d);
        b.scalar_quoted("argument_hint", "x");
        b.scalar("name", "y");
        let out = b.build();
        assert!(!out.contains("argument-hint"));
        assert!(out.contains("name: y"));
    }

    #[test]
    fn raw_entry_scalar_kinds() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.raw_entry("count", &json!(3));
        b.raw_entry("ratio", &json!(1.5));
        b.raw_entry("enabled", &json!(true));
        b.raw_entry("nothing", &json!(null));
        b.raw_entry("label", &json!("plain value"));
        let out = b.build();
        assert!(out.contains("count: 3"));
        assert!(out.contains("ratio: 1.5"));
        assert!(out.contains("enabled: true"));
        assert!(out.contains("nothing: null"));
        assert!(out.contains("label: plain value"));
    }

    #[test]
    fn raw_entry_quotes_ambiguous_strings() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.raw_entry("looks_bool", &json!("true"));
        b.raw_entry("looks_num", &json!("42"));
        b.raw_entry("has_colon", &json!("key: value"));
        b.raw_entry("multiline", &json!("a\nb"));
        b.raw_entry("empty", &json!(""));
        let out = b.build();
        assert!(out.contains("looks_bool: \"true\""));
        assert!(out.contains("looks_num: \"42\""));
        assert!(out.contains("has_colon: \"key: value\""));
        assert!(out.contains("multiline: \"a\\nb\""));
        assert!(out.contains("empty: \"\""));
    }

    #[test]
    fn raw_entry_name_is_verbatim_not_dialected() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.raw_entry("snake_key", &json!("v"));
        let out = b.build();
        assert!(out.contains("snake_key: v"));
        assert!(!out.contains("snake-key"));
    }

    #[test]
    fn raw_entry_nested_collections() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.raw_entry("meta", &json!({"zeta": [1, 2], "alpha": {"inner": "x"}}));
        b.raw_entry("list", &json!(["a", {"k": "v"}]));
        b.raw_entry("empty_list", &json!([]));
        b.raw_entry("empty_map", &json!({}));
        let out = b.build();
        let expected = "\
meta:
  alpha:
    inner: x
  zeta:
    - 1
    - 2
list:
  - a
  -
    k: v
empty_list: []
empty_map: {}
";
        assert_eq!(out, format!("---\n{expected}---\n"));
    }

    #[test]
    fn raw_entry_skips_names_already_emitted() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.scalar("model", "opus");
        b.raw_entry("model", &json!("haiku"));
        b.raw_entry("model", &json!("sonnet"));
        let out = b.build();
        assert_eq!(out.matches("model:").count(), 1);
        assert!(out.contains("model: opus"));
    }

    #[test]
    fn raw_entry_duplicate_guard_uses_rendered_name() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.list("allowed_tools", &["Read".into()]);
        b.raw_entry("allowed-tools", &json!("clobber"));
        let out = b.build();
        assert_eq!(out.matches("allowed-tools:").count(), 1);
        assert!(!out.contains("clobber"));
    }

    #[test]
    fn appended_override_keys_are_sorted_not_insertion_ordered() {
        // This test only discriminates with `serde_json/preserve_order` on,
        // which is what the dev-dependency in `Cargo.toml` is for: with the
        // feature off `Map` is a sorted `BTreeMap` and the assertion holds
        // whether or not `apply_overrides` sorts. With it on, iterating the
        // map raw appends in the order the author wrote the block. Nested
        // object keys are sorted; the top level matches.
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.scalar("name", "review");
        let redundant = b.apply_overrides(&map(json!({
            "zeta": "z",
            "alpha": "a",
            "mid": "m",
        })));
        let out = b.build();
        assert!(redundant.is_empty(), "{redundant:?}");
        let (z, a, m) = (
            out.find("zeta:").unwrap(),
            out.find("alpha:").unwrap(),
            out.find("mid:").unwrap(),
        );
        assert!(a < m && m < z, "appended keys are not sorted: {out}");
    }

    #[test]
    fn an_override_replaces_a_modelled_field_in_place() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.scalar("name", "review");
        b.scalar("model", "opus");
        b.scalar("description", "d");
        let redundant = b.apply_overrides(&map(json!({"model": "haiku"})));
        let out = b.build();
        assert!(redundant.is_empty(), "{redundant:?}");
        assert!(out.contains("model: haiku"), "{out}");
        assert!(!out.contains("opus"), "{out}");
        // In place: the block still reads name, model, description.
        assert!(
            out.find("model:").unwrap() < out.find("description:").unwrap(),
            "{out}"
        );
    }

    #[test]
    fn an_override_of_a_key_nothing_modelled_is_appended() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.scalar("name", "review");
        let redundant = b.apply_overrides(&map(json!({"permissionMode": "plan"})));
        assert!(redundant.is_empty());
        let out = b.build();
        assert!(out.contains("permissionMode: plan"), "{out}");
        assert!(
            out.find("name:").unwrap() < out.find("permissionMode:").unwrap(),
            "{out}"
        );
    }

    #[test]
    fn an_override_equal_to_the_rendered_field_is_reported_not_rewritten() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.list("allowed_tools", &["Read".into(), "Grep".into()]);
        let before = {
            let mut peek = FrontmatterBuilder::new(&d);
            peek.list("allowed_tools", &["Read".into(), "Grep".into()]);
            peek.build()
        };
        let redundant = b.apply_overrides(&map(json!({"allowed-tools": ["Read", "Grep"]})));
        assert_eq!(redundant, vec!["allowed-tools".to_string()]);
        // Reported, and the bytes are untouched.
        assert_eq!(b.build(), before);
    }

    #[test]
    fn an_override_outranks_omit_fields() {
        // The dialect declines `argument_hint` wholesale; the author named
        // this destination and this key, which is the more explicit answer.
        let d = FrontmatterDialect {
            field_naming: FieldNaming::Kebab,
            omit_fields: &["argument_hint"],
            emit_user_invocable_default: false,
        };
        let mut b = FrontmatterBuilder::new(&d);
        b.scalar_quoted("argument_hint", "x");
        b.apply_overrides(&map(json!({"argument-hint": "<path>"})));
        let out = b.build();
        // Quoted, because `<path>` would not re-parse as a plain scalar —
        // the same rule `raw_entry` applies to every value it writes.
        assert!(out.contains("argument-hint: \"<path>\""), "{out}");
    }

    #[test]
    fn an_override_is_not_dialect_renamed() {
        // The key is the harness's own spelling, emitted verbatim — the same
        // rule `raw_entry` follows.
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.apply_overrides(&map(json!({"permission_mode": "plan"})));
        let out = b.build();
        assert!(out.contains("permission_mode: plan"), "{out}");
        assert!(!out.contains("permission-mode"), "{out}");
    }

    #[test]
    fn insertion_order_preserved() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.scalar("name", "z");
        b.scalar("description", "d");
        b.list("allowed_tools", &["Read".into()]);
        let out = b.build();
        let name_pos = out.find("name:").unwrap();
        let desc_pos = out.find("description:").unwrap();
        let tools_pos = out.find("allowed-tools:").unwrap();
        assert!(name_pos < desc_pos);
        assert!(desc_pos < tools_pos);
    }

    /// OpenCode's `permission` block names its wildcard `*`, which a plain
    /// YAML key reads as an alias.
    #[test]
    fn a_key_that_is_not_a_plain_scalar_is_quoted() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.apply_overrides(&map(json!({
            "permission": {"bash": {"*": "ask", "git status": "allow"}},
        })));
        b.raw_entry(
            "metadata",
            &json!({"@type": "v", "a: b": {}, "on": [], "x-y": "v", "2026-10-01": "v"}),
        );
        assert_eq!(
            b.build(),
            r#"---
permission:
  bash:
    "*": ask
    git status: allow
metadata:
  "2026-10-01": v
  "@type": v
  "a: b": {}
  "on": []
  x-y: v
---
"#
        );
    }

    #[test]
    fn a_string_yaml_reads_as_another_type_is_quoted() {
        for typed in [
            "2026-10-01",
            "2026-1-2t10:00:00z",
            "2026-10-01 10:00:00 +2",
            "1_000",
            "-1_0.5",
            "0x1F",
            "0o17",
            "0b1_01",
            "0x_",
            "+0b_",
            "12:30",
            "1:02:03.5",
            "1e5",
            ".5",
            "-.inf",
            ".NaN",
            "~",
            "=",
            "<<",
            "Null",
            "y",
            "OFF",
        ] {
            assert!(reads_as_another_type(typed), "{typed}");
            assert_eq!(string_scalar(typed), format!("\"{typed}\""));
            let d = kebab();
            let mut b = FrontmatterBuilder::new(&d);
            b.text("name", typed);
            b.list("tags", &[typed.to_owned()]);
            let quoted = format!("---\nname: \"{typed}\"\ntags:\n  - \"{typed}\"\n---\n");
            assert_eq!(b.build(), quoted);
        }
        for text in [
            "2026-10",
            "2026-10-01-release",
            "2026-10-01 release",
            "20261-10-01",
            "1st",
            "0xyz",
            "infinity",
            "v1.2",
            "1.2.3",
            "a:1",
            "nothing",
            "_1",
            "3 reviewers",
        ] {
            assert!(!reads_as_another_type(text), "{text}");
        }
    }

    /// `scalar` carries typed values as text, so it alone leaves them plain.
    #[test]
    fn scalar_leaves_a_typed_value_plain() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.scalar("temperature", "0.5");
        b.scalar("enabled", "true");
        // The string is not what the plain value says, so it is not redundant.
        assert!(
            b.apply_overrides(&map(json!({"enabled": "true"})))
                .is_empty()
        );
        assert_eq!(b.build(), "---\ntemperature: 0.5\nenabled: \"true\"\n---\n");
    }

    #[test]
    fn a_block_scalar_that_starts_with_spaces_states_its_indentation() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.scalar("first", "  indented\nnot");
        b.scalar("blank", "   \nnot");
        b.scalar("later", "not\n  indented");
        b.scalar("tab", "\tx\ny");
        assert_eq!(
            b.build(),
            "---\nfirst: |2\n    indented\n  not\nblank: |2\n     \n  not\n\
             later: |\n  not\n    indented\ntab: |2\n  \tx\n  y\n---\n"
        );
    }

    #[test]
    fn a_line_break_alone_reads_back_as_nothing() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.scalar("a", "\n");
        assert!(b.apply_overrides(&map(json!({"a": "\n"}))).is_empty());
        assert_eq!(b.build(), "---\na: \"\\n\"\n---\n");
    }

    #[test]
    fn a_character_yaml_does_not_take_as_it_is_is_escaped() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.scalar("bell", "a\u{7}b");
        b.scalar("cr", "a\rb");
        b.scalar("separator", "a\u{2028}b\u{85}c\u{feff}");
        b.scalar("lines", "a\u{7f}\nb");
        b.scalar("crlf", "a\r\nb");
        b.raw_entry("raw", &json!("a\u{85}b"));
        assert_eq!(
            b.build(),
            r#"---
bell: "a\u0007b"
cr: "a\rb"
separator: "a\u2028b\u0085c\ufeff"
lines: "a\u007f\nb"
crlf: |
  a
  b
raw: "a\u0085b"
---
"#
        );
    }

    #[test]
    fn an_override_that_says_the_same_is_redundant_however_it_is_quoted() {
        let d = kebab();
        let mut b = FrontmatterBuilder::new(&d);
        b.scalar("description", "Reviews a diff, carefully.");
        b.scalar("notes", "one\ntwo\n");
        b.scalar("unterminated", "one\ntwo");
        b.scalar_quoted("argument_hint", "path");
        b.boolean("enabled", true);
        let overrides = map(json!({
            "description": "Reviews a diff, carefully.",
            "notes": "one\ntwo\n",
            "unterminated": "one\ntwo",
            "argument-hint": "path",
            "enabled": "true",
        }));
        assert_eq!(
            b.apply_overrides(&overrides),
            ["argument-hint", "description", "notes"]
        );
        // The lines already there stay. The string `true` replaces the
        // boolean, and the block's last line break is not in the override.
        assert_eq!(
            b.build(),
            "---\ndescription: Reviews a diff, carefully.\nnotes: |\n  one\n  two\n\
             unterminated: \"one\\ntwo\"\nargument-hint: \"path\"\nenabled: \"true\"\n---\n"
        );
    }
}
