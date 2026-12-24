//! YAML parsing that keeps byte spans. The splice needs them to replace one
//! value and keep every other byte.
//!
//! `serde_yaml` drops the source text once it has a value, so it cannot say
//! which bytes were the value of `status:`. Without that, the only way to
//! change one key is to reserialize the whole block, which loses comments, key
//! order and quoting style. `saphyr-parser` keeps a span per event, so the
//! splice can replace exactly the bytes of one value and leave every other
//! byte of the file untouched.
//!
//! One pass produces both:
//!
//! - a [`Value`] tree, for reads and comparisons, and
//! - [`KeySpan`]s for the top-level mapping, for the splice.
//!
//! Malformed YAML is an `Err` here.
//!
//! **Stability:** unstable. The items in this module may change in any 0.x
//! minor release.
//!
//! # Agreement with the npm `yaml` package
//!
//! The reader follows YAML 1.2.2 and its core schema, checked by the YAML
//! test suite in the `yaml-splice` conformance family
//! (`packages/conformance/yaml-splice/`, whose `SPEC.md` is the rule). It
//! agrees with the npm `yaml` package, version 2 (`yaml@2`, the common
//! JavaScript YAML library), read with `intAsBigInt` and `uniqueKeys`, about
//! what a document means. The expected values in the tests were captured from
//! `yaml@2.9.0`. These constructs need care:
//!
//! ## Aliases are resolved
//!
//! An alias is replaced by a copy of its anchored value, so `layout:\n  s: *pos`
//! reads as the value anchored at `pos`, not as null.
//!
//! Two hostile shapes are refused rather than resolved, because this value
//! model is a tree while `yaml@2`'s is a graph:
//!
//! - **Recursive aliases** (`&x [*x]`) are legal YAML and `saphyr` emits them.
//!   `yaml@2` builds a circular object, which its own `JSON.stringify` then
//!   throws on, so there is no round-trip behaviour to match. A tree cannot
//!   hold the cycle at all, so this is [`ParseError::Syntax`].
//! - **Alias bombs** (`&a [x,x]` / `&b [*a,*a]` / …) cost `yaml@2` nothing
//!   because it aliases by reference; copying makes them exponential. A total
//!   expansion budget of 10,000 nodes bounds the work, and a document over it
//!   is [`ParseError::Syntax`].
//!
//! Forward references (`*pos` before `&pos`) never reach the builder:
//! `saphyr` rejects them at the event stage, as `yaml@2` does.
//!
//! ## Explicit tags are honoured, for a documented subset
//!
//! `title: !!str 2024` reads as the string `"2024"`, as in `yaml@2`. The
//! scalar tags `!!str`, `!!int`, `!!float`, `!!bool` and `!!null` are
//! honoured, in shorthand or verbatim (`!<tag:yaml.org,2002:str>`), and any
//! other tag on a scalar (`!foo`, `!!binary`, `!!map`) reads as a string. A
//! tag on a collection is ignored, as `yaml@2` ignores it.
//!
//! ## Integers are exact
//!
//! An integer too wide for an `i64` is [`Value::BigInt`], not the nearest
//! float, in decimal and in `0x` / `0o` form alike.
//!
//! ## Keys must be unique, and must be distinct text
//!
//! YAML requires the keys of a mapping to be unique, and a mapping that
//! repeats one is [`ParseError::DuplicateKey`], as `yaml@2` throws
//! `Map keys must be unique`. Two keys are the same when they are equal
//! scalars of the same type, an alias of a key included: `a:`/`'a':` and
//! `~:`/`null:` are the same key; `1:`/`'1':` and `1:`/`1.0:` are not.
//!
//! A [`Mapping`] has string keys, so a key reads as its text
//! ([`Value::key_text`]). Two more mappings are refused, because a mapping
//! with string keys cannot hold them without losing an entry:
//!
//! - one with a sequence or mapping as a key, [`ParseError::CollectionKey`];
//! - one with two different keys that read as the same text, such as `1:`
//!   and `'1':`, [`ParseError::KeyCollision`].

use std::collections::HashMap;

use saphyr_parser::{Event, Parser, ScalarStyle};

use crate::value::{Mapping, Value, integer_from_digits};

/// How many `Value` nodes an entire document is allowed to materialise by
/// expanding aliases.
///
/// `yaml@2` aliases by reference, so `&a [x,x] / &b [*a,*a] / [*b,*b]`
/// costs it nothing. This module builds a tree and so copies each alias. The
/// same document then takes exponential memory (the billion-laughs attack).
/// Real frontmatter is far below this limit (a few hundred nodes, usually
/// with no aliases at all), so a fixed budget stops hostile input and costs
/// ordinary documents nothing.
const MAX_ALIAS_EXPANSION_NODES: usize = 10_000;

/// How many collections deep a document's value may nest, a copy an alias
/// stands for included.
///
/// Reading, comparing, rendering and dropping a [`Value`] recurse once per
/// level, so a short text such as `- - - …` could overflow the stack, which
/// aborts the process. It is the limit `saphyr-parser` has for flow
/// collections, which are the only ones it limits.
pub(crate) const MAX_NESTING: usize = 255;

pub(crate) fn nests_too_deep() -> ParseError {
    ParseError::Syntax(format!(
        "collections nest more than {MAX_NESTING} levels deep"
    ))
}

/// Whether the collections of `v` nest more than `levels` deep. It goes no
/// deeper than that to tell.
pub(crate) fn nests_deeper_than(v: &Value, levels: usize) -> bool {
    match v {
        Value::Seq(items) => levels == 0 || items.iter().any(|v| nests_deeper_than(v, levels - 1)),
        Value::Map(map) => levels == 0 || map.iter().any(|(_, v)| nests_deeper_than(v, levels - 1)),
        _ => false,
    }
}

/// Why a document could not be parsed.
///
/// New variants may be added in a minor release, so a `match` needs a
/// wildcard arm.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum ParseError {
    /// The text is not well-formed YAML, or an alias is recursive or expands
    /// past the budget.
    #[error("yaml parse error: {0}")]
    Syntax(String),
    /// [`parse_mapping`] found a root that is not a mapping: `"a scalar"` or `"a sequence"`.
    #[error("expected a yaml mapping at the top level, found {0}")]
    NotAMapping(&'static str),
    /// A key appears twice in one mapping. The message matches `yaml@2`'s
    /// own error text.
    #[error("Map keys must be unique (duplicate key {0:?})")]
    DuplicateKey(String),
    /// A key is a sequence or a mapping. Keys here are strings.
    #[error("a mapping key is a {0}; keys must be scalars")]
    CollectionKey(&'static str),
    /// Two different keys in one mapping read as the same text, such as `1`
    /// and `'1'`. A mapping with string keys cannot hold both.
    #[error("two keys of one mapping read as {0:?}")]
    KeyCollision(String),
}

/// A top-level key and the byte ranges around its value in the source.
#[derive(Debug, Clone, PartialEq)]
#[non_exhaustive]
pub struct KeySpan {
    /// The key, decoded (quotes removed, escapes resolved).
    pub key: String,
    /// Byte range of the key token itself.
    pub key_range: std::ops::Range<usize>,
    /// Byte offset just past the `:` that assigns this key.
    ///
    /// The splice replaces from here, not from `value_range.start`, because
    /// the whitespace in between is part of the layout decision: a scalar
    /// wants `key: v` and a block collection wants `key:\n  - v`, and only a
    /// range that owns the separator can change one into the other.
    pub assign_end: usize,
    /// Byte range of the value alone, with the trailing newline and any
    /// trailing comment excluded. Empty (start == end) when the key has no
    /// value (`key:`).
    pub value_range: std::ops::Range<usize>,
}

/// A parsed document: the value tree plus the top-level spans.
#[derive(Debug, Clone)]
#[non_exhaustive]
pub struct Parsed {
    /// The document's value. An empty or comments-only document is
    /// [`Value::Null`].
    pub root: Value,
    /// One entry per top-level key, in source order. Empty when the root is
    /// not a mapping.
    pub top_level: Vec<KeySpan>,
}

/// Parses a YAML document and keeps the top-level spans, which are offsets
/// into `src`. A byte-order mark at the start is skipped.
///
/// # Errors
///
/// [`ParseError::Syntax`] when the text is not well-formed YAML, and
/// [`ParseError::DuplicateKey`], [`ParseError::CollectionKey`] or
/// [`ParseError::KeyCollision`] when a mapping's keys are not unique, distinct
/// scalars (see the module docs).
pub fn parse_with_spans(src: &str) -> Result<Parsed, ParseError> {
    // The parser reads a byte-order mark into the first scalar.
    let body = src.trim_start_matches('\u{feff}');
    let bom = src.len() - body.len();
    let events = collect_events(body)?;
    let mut builder = Builder::new(&events);
    let root = builder.build_document()?;
    let mut top_level = match &root {
        Value::Map(_) => top_level_spans(&events, body),
        _ => Vec::new(),
    };
    for span in &mut top_level {
        span.key_range = span.key_range.start + bom..span.key_range.end + bom;
        span.assign_end += bom;
        span.value_range = span.value_range.start + bom..span.value_range.end + bom;
    }
    Ok(Parsed { root, top_level })
}

/// Parses a YAML document into a [`Value`], without spans.
///
/// ```
/// use yaml_splice::{Value, parse::parse};
///
/// let v = parse("title: !!str 2024\ntags: [a, b]\n")?;
/// let m = v.as_mapping().unwrap();
/// assert_eq!(m.get("title"), Some(&Value::from("2024")));
/// # Ok::<(), yaml_splice::parse::ParseError>(())
/// ```
///
/// # Errors
///
/// As [`parse_with_spans`].
pub fn parse(src: &str) -> Result<Value, ParseError> {
    Ok(parse_with_spans(src)?.root)
}

/// Parses a document whose root must be a mapping, the shape frontmatter
/// always has. An empty document is an empty mapping.
///
/// # Errors
///
/// As [`parse_with_spans`], and [`ParseError::NotAMapping`] when the root is
/// a scalar or a sequence.
pub fn parse_mapping(src: &str) -> Result<Mapping, ParseError> {
    require_mapping(parse(src)?)
}

fn require_mapping(v: Value) -> Result<Mapping, ParseError> {
    match v {
        Value::Map(m) => Ok(m),
        Value::Null => Ok(Mapping::new()),
        Value::Seq(_) => Err(ParseError::NotAMapping("a sequence")),
        _ => Err(ParseError::NotAMapping("a scalar")),
    }
}

#[derive(Debug, Clone)]
pub(crate) struct Ev {
    pub(crate) kind: EvKind,
    /// Byte offsets into the source. An anchor or a tag is not part of the
    /// node: it starts after them, and an empty one sits right after them.
    pub(crate) start: usize,
    pub(crate) end: usize,
}

#[derive(Debug, Clone)]
pub(crate) enum EvKind {
    /// Text, style, anchor id (0 = none), explicit tag.
    Scalar(String, ScalarStyle, usize, Option<TagKind>),
    /// `*anchor`, carrying the id of the anchor it refers to.
    Alias(usize),
    SeqStart(usize),
    SeqEnd,
    MapStart(usize),
    MapEnd,
    Other,
}

/// What an explicit tag means for scalar resolution.
///
/// # Which tags are honoured
///
/// The `yaml@2` column was observed on `yaml@2.9.0`, not assumed.
///
/// | tag | `yaml@2` | here |
/// |---|---|---|
/// | `!!str` | raw text as a string | [`TagKind::Str`] |
/// | `!!int` | integer, else the raw text | [`TagKind::Int`] |
/// | `!!float` | float, else the raw text | [`TagKind::Float`] |
/// | `!!bool` | boolean, else the raw text | [`TagKind::Bool`] |
/// | `!!null` | null, else the raw text | [`TagKind::Null`] |
/// | `!foo`, `!!foo`, `!!map` on a scalar | the raw text as a string (warns) | [`TagKind::Str`] |
/// | `!!binary`, `!!timestamp` | `Buffer` / `Date` | the raw text: [`TagKind::Str`] |
/// | any tag on a seq or a map | ignored | ignored |
///
/// The one deliberate gap is `!!binary` and `!!timestamp`: this value model
/// has no variant for a byte string or an instant, so they read as their text,
/// as `yaml@2` reads them with `resolveKnownTags: false`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TagKind {
    Str,
    Int,
    Float,
    Bool,
    Null,
}

impl TagKind {
    fn from_tag(tag: &saphyr_parser::Tag) -> TagKind {
        // A verbatim tag (`!<tag:yaml.org,2002:int>`) has no handle, and its
        // suffix is the whole tag.
        let core = if tag.is_yaml_core_schema() {
            Some(tag.suffix.as_str())
        } else if tag.handle.is_empty() {
            tag.suffix.strip_prefix("tag:yaml.org,2002:")
        } else {
            None
        };
        match core {
            Some("int") => TagKind::Int,
            Some("float") => TagKind::Float,
            Some("bool") => TagKind::Bool,
            Some("null") => TagKind::Null,
            // `yaml@2` cannot resolve any other tag, and its fallback is the
            // unresolved string: `!foo 42` is "42", not 42.
            _ => TagKind::Str,
        }
    }
}

pub(crate) fn collect_events(src: &str) -> Result<Vec<Ev>, ParseError> {
    // YAML allows no NUL, and the parser takes one as the end of the input.
    if let Some(at) = src.find('\0') {
        return Err(ParseError::Syntax(format!(
            "a NUL character at byte {at} is not allowed"
        )));
    }
    let mut out: Vec<Ev> = Vec::new();
    let offsets = CharOffsets::new(src);
    // Each open collection: its shape, and whether its next node is a value of
    // a mapping.
    let mut open: Vec<(Shape, bool)> = Vec::new();
    // Where the event before this one ends.
    let mut before = 0;
    for item in Parser::new_from_str(src) {
        let (event, span) = item.map_err(|e| ParseError::Syntax(e.to_string()))?;
        let mut start = offsets.byte(span.start.index());
        let mut end = offsets.byte(span.end.index());
        let parent = open.last().copied();
        let kind = match event {
            Event::Scalar(v, style, anchor, tag) => {
                let mut text = v.into_owned();
                if matches!(style, ScalarStyle::Literal | ScalarStyle::Folded) {
                    // The parser starts the span at the first content
                    // character, or at the next token when there is none.
                    let header = past_properties(src, before, usize::MAX);
                    if src[header..].starts_with(['|', '>']) {
                        fix_final_block(&mut text, src, header, start, end);
                        start = header;
                    }
                } else if style == ScalarStyle::Plain
                    && (text.is_empty() || text == "~" && src.get(start..end) != Some("~"))
                {
                    // An empty node. The parser gives one with no anchor or
                    // tag the text `~`, and any other the span of the next
                    // token.
                    text.clear();
                    let count = usize::from(anchor != 0) + usize::from(tag.is_some());
                    if count > 0 {
                        start = past_properties(src, before, count);
                    } else if let Some((_, true)) = parent
                        && let Some(key) = out.last()
                        && matches!(key.kind, EvKind::Scalar(..) | EvKind::Alias(_))
                    {
                        // The parser has it at the next token when the key has
                        // no `:`, or a `?` before it.
                        let key_end = scalar_end(src, key);
                        let next = past_trivia(src, key_end, false);
                        start = if src[next..].starts_with(':') {
                            next
                        } else {
                            key_end
                        };
                    } else if let Some((Shape::BlockSeq, _)) = parent
                        && let Some(dash) = dash_before(src, start)
                    {
                        // The parser has it at the end of the line, past a
                        // comment, and starts a sequence at its key's own
                        // column at its first item.
                        start = dash + 1;
                        if let Some(seq) = out.last_mut()
                            && matches!(seq.kind, EvKind::SeqStart(_))
                            && seq.start > start
                        {
                            (seq.start, seq.end) = (start, start);
                        }
                    }
                    end = start;
                }
                EvKind::Scalar(text, style, anchor, tag.as_deref().map(TagKind::from_tag))
            }
            Event::Alias(id) => EvKind::Alias(id),
            // A tag on a collection is dropped on purpose: `yaml@2` ignores it
            // too (`!!str [1,2]` is still the array), and `!!seq`/`!!map` are
            // already what the events say.
            Event::SequenceStart(anchor, _) => EvKind::SeqStart(anchor),
            Event::SequenceEnd => EvKind::SeqEnd,
            Event::MappingStart(anchor, _) => EvKind::MapStart(anchor),
            Event::MappingEnd => EvKind::MapEnd,
            _ => EvKind::Other,
        };
        if !matches!(kind, EvKind::SeqEnd | EvKind::MapEnd | EvKind::Other)
            && let Some((shape, is_value)) = open.last_mut()
        {
            *is_value = !*is_value && shape.is_map();
        }
        match kind {
            EvKind::SeqStart(_) | EvKind::MapStart(_) => {
                let shape = Shape::of(&kind, &src[start..end], parent.map(|(shape, _)| shape));
                if open.len() == MAX_NESTING {
                    return Err(nests_too_deep());
                }
                open.push((shape, false));
            }
            EvKind::SeqEnd | EvKind::MapEnd => match open.pop().map(|(shape, _)| shape) {
                // The parser starts the end's span at a comma before the
                // closing bracket, and runs it on over a comment after it.
                Some(Shape::FlowSeq | Shape::FlowMap) => {
                    start = past_trivia(src, start, true);
                    // It also ends a mapping that is the value of a pair in a
                    // flow sequence at its first comma, and reads the rest of
                    // it as entries of the pair.
                    if !src[start..].starts_with(['}', ']']) {
                        return Err(ParseError::Syntax(format!(
                            "a flow mapping with a comma, as the value of a pair in a flow \
                             sequence, cannot be read (at byte {start})"
                        )));
                    }
                    end = start + 1;
                }
                // It puts the end of a pair past the bracket after it.
                Some(Shape::FlowPair) => {
                    start = out.last().map_or(start, |ev| ev.end);
                    end = start;
                }
                // It runs the end of a sequence at its key's own column on
                // over a `?` after it.
                _ => end = start,
            },
            _ => {}
        }
        before = end;
        out.push(Ev { kind, start, end });
    }
    Ok(out)
}

/// How a collection is written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Shape {
    BlockSeq,
    BlockMap,
    /// `[...]`.
    FlowSeq,
    /// `{...}`.
    FlowMap,
    /// The mapping of a pair in a flow sequence, `[a: 1]` or `[? a : 1]`.
    FlowPair,
}

impl Shape {
    fn is_map(self) -> bool {
        matches!(self, Shape::BlockMap | Shape::FlowMap | Shape::FlowPair)
    }

    /// The shape of the collection that starts with an event of `kind` over
    /// `text`, its bracket if it has one, inside a collection of shape `parent`.
    fn of(kind: &EvKind, text: &str, parent: Option<Shape>) -> Shape {
        if text.starts_with('[') {
            Shape::FlowSeq
        } else if text.starts_with('{') {
            Shape::FlowMap
        } else if parent == Some(Shape::FlowSeq) {
            Shape::FlowPair
        } else if matches!(kind, EvKind::SeqStart(_)) {
            Shape::BlockSeq
        } else {
            Shape::BlockMap
        }
    }
}

/// Corrects the text of a block scalar that ends the document. `saphyr-parser`
/// reads a line break into an empty one (`a: |`), and an extra one when the
/// last line holds only spaces.
///
/// `header` is the offset of its `|` or `>`; `start` and `end` are the
/// parser's span, which starts at the header only in the first case.
fn fix_final_block(text: &mut String, src: &str, header: usize, start: usize, end: usize) {
    let keep = block_header(&src[header..]).contains('+');
    if start == header {
        // The header's own line break is not content. Spaces with no line break
        // after them count as one empty line when they are all there is.
        let blank = src[header..end].split_once('\n').map_or("", |(_, b)| b);
        let breaks = blank.matches('\n').count();
        *text = "\n".repeat(if keep {
            breaks.max(usize::from(!blank.is_empty()))
        } else {
            0
        });
    } else if !keep {
        while text.ends_with("\n\n") {
            text.pop();
        }
    } else {
        let breaks = |s: &str| s[s.trim_end().len()..].matches('\n').count();
        if breaks(text) > breaks(&src[header..end]) && text.ends_with("\n\n") {
            text.pop();
        }
    }
}

/// The offset past the properties (an anchor, a tag) of the node that follows
/// `pos`, the end of the event before it, and past the indicators (`:`, `-`,
/// `?`, `,`) between them. It stops right after property number `count`, or at
/// the node's content.
fn past_properties(src: &str, mut pos: usize, mut count: usize) -> usize {
    while count > 0 {
        pos = past_trivia(src, pos, true);
        let rest = &src[pos..];
        if rest.starts_with([':', '-', '?']) {
            pos += 1;
            continue;
        }
        if !rest.starts_with(['&', '!']) {
            break;
        }
        count -= 1;
        // A verbatim tag (`!<tag:yaml.org,2002:int>`) may hold a comma.
        pos += if rest.starts_with("!<") {
            rest.find('>').map_or(rest.len(), |i| i + 1)
        } else {
            rest.find([' ', '\t', '\r', '\n', ',', '[', ']', '{', '}'])
                .unwrap_or(rest.len())
        };
    }
    pos
}

/// The first offset at or after `pos` that is not a blank, a line break or a
/// comment, nor, with `commas`, a comma.
fn past_trivia(src: &str, pos: usize, commas: bool) -> usize {
    let mut rest = &src[pos..];
    loop {
        rest = rest.trim_start_matches(|c: char| {
            matches!(c, ' ' | '\t' | '\r' | '\n') || commas && c == ','
        });
        if !rest.starts_with('#') {
            return src.len() - rest.len();
        }
        rest = &rest[rest.find(['\r', '\n']).unwrap_or(rest.len())..];
    }
}

/// Resolve a scalar, honouring an explicit tag when there is one.
///
/// A tag beats both the spelling and the quoting: `!!int '42'` is the integer
/// 42 in `yaml@2` even though a quoted scalar is otherwise always a string, and
/// `!!str 2024` is the string `"2024"` even though the spelling says integer.
/// A tag that does not fit its value is not an error. `yaml@2` warns and yields
/// the raw text, so every typed arm falls back to [`Value::Str`].
fn resolve_scalar(text: &str, style: ScalarStyle, tag: Option<TagKind>) -> Value {
    let as_str = || Value::Str(text.to_string());
    match tag {
        Some(TagKind::Str) => return as_str(),
        Some(TagKind::Int) => return parse_int(text).unwrap_or_else(as_str),
        Some(TagKind::Float) => return parse_float(text).map_or_else(as_str, Value::Float),
        Some(TagKind::Bool) => {
            return match text {
                "true" | "True" | "TRUE" => Value::Bool(true),
                "false" | "False" | "FALSE" => Value::Bool(false),
                _ => as_str(),
            };
        }
        Some(TagKind::Null) => {
            return match text {
                "" | "~" | "null" | "Null" | "NULL" => Value::Null,
                _ => as_str(),
            };
        }
        None => {}
    }
    resolve_plain(text, style)
}

/// YAML 1.2 core-schema resolution for an untagged scalar. A quoted scalar is
/// always a string, which is why the style is part of the decision — getting
/// this backwards is how `version: "1.0"` silently becomes the float `1`.
fn resolve_plain(text: &str, style: ScalarStyle) -> Value {
    if style != ScalarStyle::Plain {
        return Value::Str(text.to_string());
    }
    match text {
        "" | "~" | "null" | "Null" | "NULL" => return Value::Null,
        "true" | "True" | "TRUE" => return Value::Bool(true),
        "false" | "False" | "FALSE" => return Value::Bool(false),
        _ => {}
    }
    if let Some(i) = parse_int(text) {
        return i;
    }
    if let Some(f) = parse_float(text) {
        return Value::Float(f);
    }
    Value::Str(text.to_string())
}

/// Whether a plain scalar spelled `text` reads back as anything but a string
/// under the core schema. [`render`](crate::render) quotes a string exactly
/// when this holds, so the emitter and this parser share one resolver.
pub(crate) fn plain_is_non_string(text: &str) -> bool {
    // A hex or octal integer is not a string, whatever its value: decide
    // that from its syntax, without converting a long one to decimal.
    for (prefix, radix) in [("0x", 16), ("0o", 8)] {
        if let Some(digits) = text.strip_prefix(prefix)
            && !digits.is_empty()
            && digits.chars().all(|c| c.is_digit(radix))
        {
            return true;
        }
    }
    !matches!(resolve_plain(text, ScalarStyle::Plain), Value::Str(_))
}

/// Does this top-level [`KeySpan`] address a string key?
///
/// Non-string keys (a plain scalar that resolves to int/float/
/// bool/null, like `123:` or `true:`) are kept untouched but cannot be
/// targeted by the edit API. The stored `KeySpan::key` is the decoded key
/// text, which does not distinguish `1:` (an integer key) from `'1':` (a
/// string key), so the source token is inspected: a quoted token is always a
/// string, and a plain token is a string only if it does not resolve to a
/// scalar of another type.
pub(crate) fn is_string_key(src: &str, span: &KeySpan) -> bool {
    range_is_string_key(src, &span.key_range)
}

/// [`is_string_key`] for a key given by its byte range.
pub(crate) fn range_is_string_key(src: &str, range: &std::ops::Range<usize>) -> bool {
    let raw = src[range.clone()].trim();
    if raw.starts_with('\'') || raw.starts_with('"') {
        return true;
    }
    matches!(resolve_plain(raw, ScalarStyle::Plain), Value::Str(_))
}

/// The integer spellings the core schema accepts: signed decimal, and unsigned
/// `0x` / `0o` (yaml@2 takes no sign on those, so `-0x1F` is a string), as
/// [`Value::Int`] or, too wide for `i64`, [`Value::BigInt`].
fn parse_int(text: &str) -> Option<Value> {
    let negative = text.starts_with('-');
    let unsigned = text.strip_prefix(['-', '+']).unwrap_or(text);
    if !unsigned.is_empty() && unsigned.bytes().all(|c| c.is_ascii_digit()) {
        return integer_from_digits(negative, unsigned, 10);
    }
    for (prefix, radix) in [("0x", 16), ("0o", 8)] {
        if let Some(digits) = text.strip_prefix(prefix) {
            return integer_from_digits(false, digits, radix);
        }
    }
    None
}

/// The float spellings the core schema accepts, `.inf` / `.nan` included.
fn parse_float(text: &str) -> Option<f64> {
    if matches!(text, ".nan" | ".NaN" | ".NAN") {
        return Some(f64::NAN);
    }
    let unsigned = text.strip_prefix(['-', '+']).unwrap_or(text);
    let negative = text.starts_with('-');
    if matches!(unsigned, ".inf" | ".Inf" | ".INF") {
        return Some(if negative {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        });
    }
    if looks_like_float(unsigned) {
        return text.parse::<f64>().ok();
    }
    None
}

fn looks_like_float(s: &str) -> bool {
    let (mant, exp) = match s.find(['e', 'E']) {
        Some(i) => (&s[..i], Some(&s[i + 1..])),
        None => (s, None),
    };
    if let Some(exp) = exp {
        let d = exp.strip_prefix(['-', '+']).unwrap_or(exp);
        if d.is_empty() || !d.bytes().all(|c| c.is_ascii_digit()) {
            return false;
        }
    }
    if mant.is_empty() {
        return false;
    }
    let dots = mant.bytes().filter(|c| *c == b'.').count();
    if dots > 1 {
        return false;
    }
    let digits = mant.bytes().filter(|c| c.is_ascii_digit()).count();
    digits > 0 && mant.bytes().all(|c| c.is_ascii_digit() || c == b'.')
}

/// Builds the [`Value`] tree, resolving aliases as it goes.
struct Builder<'a> {
    events: &'a [Ev],
    /// Completed anchored nodes, keyed by `saphyr`'s anchor id: the event each
    /// starts at, and its [`count_nodes`]. An alias builds the node again from
    /// there. Keeping a copy of every value would copy a node once for each
    /// anchored collection it is inside of.
    ///
    /// Populated when a node finishes, never before, which is what makes a
    /// recursive alias detectable: `&x [*x]` reaches its `*x` while id `x` is
    /// still absent, and `saphyr` has already rejected the only other way an
    /// id can be missing (a genuine forward reference is
    /// "found unknown anchor" at the event stage). Ids are unique per
    /// definition, so a redefined anchor gets a fresh id and the "latest
    /// definition wins" rule follows from that.
    anchors: HashMap<usize, (usize, usize)>,
    /// Remaining node budget for alias expansion; see
    /// [`MAX_ALIAS_EXPANSION_NODES`].
    budget: usize,
    /// How many collections the node being built is inside of.
    depth: usize,
    /// Whether the node being built is the copy an alias stands for, which is
    /// charged for as a whole.
    copying: bool,
}

impl<'a> Builder<'a> {
    fn new(events: &'a [Ev]) -> Self {
        Builder {
            events,
            anchors: HashMap::new(),
            copying: false,
            budget: MAX_ALIAS_EXPANSION_NODES,
            depth: 0,
        }
    }

    fn build_document(&mut self) -> Result<Value, ParseError> {
        let mut i = 0;
        // Skip stream/document preamble.
        while i < self.events.len() && matches!(self.events[i].kind, EvKind::Other) {
            i += 1;
        }
        if i >= self.events.len() {
            return Ok(Value::Null);
        }
        Ok(self.build_node(i)?.0)
    }

    fn build_node(&mut self, i: usize) -> Result<(Value, usize), ParseError> {
        match &self.events[i].kind {
            EvKind::Scalar(text, style, anchor, tag) => {
                let v = resolve_scalar(text, *style, *tag);
                self.record_anchor(*anchor, i, &v);
                Ok((v, i + 1))
            }
            EvKind::Alias(id) => Ok((self.resolve_alias(*id)?, i + 1)),
            EvKind::SeqStart(anchor) => {
                let anchor = *anchor;
                self.enter()?;
                let mut items = Vec::new();
                let mut j = i + 1;
                while j < self.events.len() && !matches!(self.events[j].kind, EvKind::SeqEnd) {
                    let (v, next) = self.build_node(j)?;
                    items.push(v);
                    j = next;
                }
                self.depth -= 1;
                let v = Value::Seq(items);
                self.record_anchor(anchor, i, &v);
                Ok((v, j + 1))
            }
            EvKind::MapStart(anchor) => {
                let anchor = *anchor;
                self.enter()?;
                let mut map = Mapping::new();
                // Resolved keys, kept typed: `1` and `'1'` are different keys
                // with the same text, which is a collision, not a duplicate.
                let mut seen: Vec<Value> = Vec::new();
                let mut j = i + 1;
                while j < self.events.len() && !matches!(self.events[j].kind, EvKind::MapEnd) {
                    let (k, after_key) = self.build_node(j)?;
                    let (v, after_val) = self.build_node(after_key)?;
                    let Some(key) = k.key_text() else {
                        let found = if matches!(k, Value::Seq(_)) {
                            "sequence"
                        } else {
                            "mapping"
                        };
                        return Err(ParseError::CollectionKey(found));
                    };
                    if seen.iter().any(|s| same_key(s, &k)) {
                        return Err(ParseError::DuplicateKey(key));
                    }
                    if map.contains_key(&key) {
                        return Err(ParseError::KeyCollision(key));
                    }
                    seen.push(k);
                    map.insert(key, v);
                    j = after_val;
                }
                self.depth -= 1;
                let v = Value::Map(map);
                self.record_anchor(anchor, i, &v);
                Ok((v, j + 1))
            }
            _ => Ok((Value::Null, i + 1)),
        }
    }

    /// Goes one collection deeper. The events are within the limit, but the
    /// copy an alias stands for can go past it.
    fn enter(&mut self) -> Result<(), ParseError> {
        if self.depth == MAX_NESTING {
            return Err(nests_too_deep());
        }
        self.depth += 1;
        Ok(())
    }

    /// Records the anchored node that starts at event `i`, once it is built.
    fn record_anchor(&mut self, anchor: usize, i: usize, value: &Value) {
        // 0 is `saphyr`'s "no anchor"; real ids start at 1.
        if anchor != 0 && !self.copying {
            let mut nodes = 0;
            count_nodes(value, &mut nodes);
            self.anchors.insert(anchor, (i, nodes));
        }
    }

    fn resolve_alias(&mut self, id: usize) -> Result<Value, ParseError> {
        let Some(&(start, cost)) = self.anchors.get(&id) else {
            return Err(ParseError::Syntax(
                "recursive yaml alias: an anchor cannot contain an alias to itself".to_string(),
            ));
        };
        // An alias inside the copy is a part of the copy's cost.
        if self.copying {
            return Ok(self.build_node(start)?.0);
        }
        // Charge the budget before copying, so a bomb is refused rather than
        // materialised and then complained about.
        let Some(remaining) = self.budget.checked_sub(cost) else {
            return Err(ParseError::Syntax(format!(
                "yaml alias expansion exceeded {MAX_ALIAS_EXPANSION_NODES} nodes"
            )));
        };
        self.budget = remaining;
        self.copying = true;
        let copy = self.build_node(start);
        self.copying = false;
        Ok(copy?.0)
    }
}

/// Whether two scalar keys are the same key: the same type and the same
/// canonical form (YAML 1.2.2, 3.2.1.3). That is `==`, except that a float
/// compares as JavaScript's `Object.is` does: `.nan` is `.nan`, and `0.0` is
/// not `-0.0`.
fn same_key(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Float(x), Value::Float(y)) => {
            x.to_bits() == y.to_bits() || (x.is_nan() && y.is_nan())
        }
        _ => a == b,
    }
}

/// Adds the number of nodes in `v` to `nodes`. It stops once they are more than
/// an alias may stand for, which is all that matters then.
fn count_nodes(v: &Value, nodes: &mut usize) {
    *nodes += 1;
    let mut count = |v: &Value| {
        if *nodes <= MAX_ALIAS_EXPANSION_NODES {
            count_nodes(v, nodes);
        }
        *nodes <= MAX_ALIAS_EXPANSION_NODES
    };
    match v {
        Value::Seq(items) => items.iter().all(&mut count),
        Value::Map(map) => map.iter().all(|(_, v)| count(v)),
        _ => true,
    };
}

/// Advance past one node without building it. The span walk needs only that.
///
/// Deliberately not [`Builder::build_node`]: the span pass discards every
/// value it produces, so running the alias resolver here would spend the
/// expansion budget on work nobody reads, and could fail a parse that the
/// value pass had already accepted.
pub(crate) fn skip_node(events: &[Ev], i: usize) -> usize {
    match events[i].kind {
        EvKind::SeqStart(_) => {
            let mut j = i + 1;
            while j < events.len() && !matches!(events[j].kind, EvKind::SeqEnd) {
                j = skip_node(events, j);
            }
            j + 1
        }
        EvKind::MapStart(_) => {
            let mut j = i + 1;
            while j < events.len() && !matches!(events[j].kind, EvKind::MapEnd) {
                let after_key = skip_node(events, j);
                if after_key >= events.len() || matches!(events[after_key].kind, EvKind::MapEnd) {
                    j = after_key;
                    break;
                }
                j = skip_node(events, after_key);
            }
            j + 1
        }
        _ => i + 1,
    }
}

/// Walk the event stream and produce a [`KeySpan`] per top-level key.
fn top_level_spans(events: &[Ev], src: &str) -> Vec<KeySpan> {
    let Some(root) = events
        .iter()
        .position(|e| matches!(e.kind, EvKind::MapStart(_)))
    else {
        return Vec::new();
    };
    map_entries(events, src, root, src.len())
        .into_iter()
        .map(|e| e.span)
        .collect()
}

/// One scalar-keyed entry of a mapping: its spans, and the index of the
/// event that starts its value.
pub(crate) struct MapEntry {
    pub(crate) span: KeySpan,
    pub(crate) value_idx: usize,
}

/// The entries of the mapping that starts at event `map_idx`, in source
/// order. `hard_stop` is the byte offset the last entry's value may not run
/// past: the start of the mapping's next sibling, or the end of the source.
/// An entry with a complex (non-scalar) key is left out.
pub(crate) fn map_entries(
    events: &[Ev],
    src: &str,
    map_idx: usize,
    hard_stop: usize,
) -> Vec<MapEntry> {
    let mut i = map_idx + 1;

    // First pass: (key text, key range, value start, the two end estimates).
    struct Raw {
        key: String,
        key_range: std::ops::Range<usize>,
        value_idx: usize,
        value_start: usize,
        /// End of the last scalar or alias in the value. Exact for scalars,
        /// and a safe floor for collections: nothing before it is a comment.
        value_scalar_end: usize,
        /// End of the furthest event in the value, which for a flow
        /// collection covers the closing bracket and for a block collection
        /// can overshoot into the next key.
        value_event_end: usize,
    }
    let mut raws: Vec<Raw> = Vec::new();

    while i < events.len() && !matches!(events[i].kind, EvKind::MapEnd) {
        let key_ev = &events[i];
        let key = match &key_ev.kind {
            EvKind::Scalar(t, ..) => t.clone(),
            _ => {
                // A complex key: skip its whole subtree. Splicing one is out
                // of scope, and trying would corrupt the file.
                let next = skip_node(events, i);
                i = skip_node(events, next);
                continue;
            }
        };
        let key_range = key_ev.start..key_ev.end;
        let value_idx = i + 1;
        if value_idx >= events.len() {
            break;
        }
        let value_start = events[value_idx].start;
        let after_value = skip_node(events, value_idx);
        let subtree = &events[value_idx..after_value];
        // An alias is a leaf with source text, exactly like a scalar, so it
        // counts towards the floor that protects real `#` content from being
        // trimmed as a comment.
        let value_scalar_end = subtree
            .iter()
            .filter(|e| matches!(e.kind, EvKind::Scalar(..) | EvKind::Alias(_)))
            .map(|e| scalar_end(src, e))
            .max()
            .unwrap_or(value_start);
        let value_event_end = subtree.iter().map(|e| e.end).max().unwrap_or(value_start);
        raws.push(Raw {
            key,
            key_range,
            value_idx,
            value_start,
            value_scalar_end,
            value_event_end,
        });
        i = after_value;
    }

    // Second pass: bound each value by where the next key begins, then trim
    // the trailing whitespace and comments that belong to the file.
    let mut out = Vec::with_capacity(raws.len());
    for (idx, raw) in raws.iter().enumerate() {
        let hard_stop = raws
            .get(idx + 1)
            .map(|n| n.key_range.start)
            .unwrap_or(hard_stop.min(src.len()));
        let end = trim_value_end(src, hard_stop, raw.value_scalar_end, raw.value_event_end);
        out.push(MapEntry {
            span: KeySpan {
                key: raw.key.clone(),
                key_range: raw.key_range.clone(),
                assign_end: assign_end(src, raw.key_range.end, raw.value_start),
                value_range: raw.value_start..end.max(raw.value_start),
            },
            value_idx: raw.value_idx,
        });
    }
    out
}

/// One item of a block sequence: where its `-` is, and its value.
pub(crate) struct ItemSpan {
    /// Offset of the `-` that starts the item.
    pub(crate) dash: usize,
    /// The event that starts the item's value.
    pub(crate) value_idx: usize,
    /// The value's bytes, without the trailing newline and comment.
    pub(crate) value_range: std::ops::Range<usize>,
}

/// The items of the block sequence that starts at event `seq_idx`, in source
/// order, bounded like [`map_entries`] by `hard_stop`. `None` for a shape whose
/// spans are not known: an item with no value (`-` alone), or one whose `-` is
/// not found.
pub(crate) fn seq_items(
    events: &[Ev],
    src: &str,
    seq_idx: usize,
    hard_stop: usize,
) -> Option<Vec<ItemSpan>> {
    struct Raw {
        dash: usize,
        value_idx: usize,
        start: usize,
        scalar_end: usize,
        event_end: usize,
    }
    let mut raws: Vec<Raw> = Vec::new();
    let mut i = seq_idx + 1;
    while i < events.len() && !matches!(events[i].kind, EvKind::SeqEnd) {
        let ev = &events[i];
        let start = ev.start;
        let empty_scalar = matches!(ev.kind, EvKind::Scalar(..)) && ev.start == ev.end;
        if empty_scalar {
            return None;
        }
        let dash = dash_before(src, start)?;
        let after = skip_node(events, i);
        let subtree = &events[i..after];
        let scalar_end = subtree
            .iter()
            .filter(|e| matches!(e.kind, EvKind::Scalar(..) | EvKind::Alias(_)))
            .map(|e| scalar_end(src, e))
            .max()
            .unwrap_or(start);
        let event_end = subtree.iter().map(|e| e.end).max().unwrap_or(start);
        raws.push(Raw {
            dash,
            value_idx: i,
            start,
            scalar_end,
            event_end,
        });
        i = after;
    }
    let stop = hard_stop.min(src.len());
    Some(
        raws.iter()
            .enumerate()
            .map(|(n, r)| {
                let limit = raws.get(n + 1).map_or(stop, |next| next.dash);
                let end = trim_value_end(src, limit, r.scalar_end, r.event_end);
                ItemSpan {
                    dash: r.dash,
                    value_idx: r.value_idx,
                    value_range: r.start..end.max(r.start),
                }
            })
            .collect(),
    )
}

/// One element of a flow collection: an item of `[a, b]`, or a `key: value`
/// pair of `{a: 1}`.
pub(crate) struct FlowElem {
    /// The key and its range, for a mapping.
    pub(crate) key: Option<(String, std::ops::Range<usize>)>,
    /// The event that starts the value.
    pub(crate) value_idx: usize,
    /// The value's bytes: the scalar, or the collection with its brackets.
    /// Empty, at the end of the key, for a key with no `:` (`{a, b: 1}`).
    pub(crate) value_range: std::ops::Range<usize>,
}

impl FlowElem {
    /// Whether this is a key with no `:` and no value.
    pub(crate) fn is_bare_key(&self) -> bool {
        self.key
            .as_ref()
            .is_some_and(|(_, key)| self.value_range == (key.end..key.end))
    }
}

/// The elements of the flow collection that starts at event `open_idx`
/// (`{` when `is_map`, `[` otherwise), in source order. `None` for a shape
/// whose spans are not known: a key that is not a scalar, a pair written
/// inside a flow sequence, or a `:` with no value after it (`{a: , b: 1}`).
pub(crate) fn flow_elems(
    events: &[Ev],
    src: &str,
    open_idx: usize,
    is_map: bool,
) -> Option<Vec<FlowElem>> {
    let end_kind = |k: &EvKind| {
        if is_map {
            matches!(k, EvKind::MapEnd)
        } else {
            matches!(k, EvKind::SeqEnd)
        }
    };
    let mut out = Vec::new();
    let mut i = open_idx + 1;
    while i < events.len() && !end_kind(&events[i].kind) {
        let key = if is_map {
            let ev = &events[i];
            let EvKind::Scalar(text, ..) = &ev.kind else {
                return None;
            };
            let start = ev.start;
            let range = start..scalar_end(src, ev);
            i += 1;
            Some((text.clone(), range))
        } else {
            None
        };
        let value_idx = i;
        let first = events.get(value_idx)?;
        let after = skip_node(events, value_idx);
        let start = first.start;
        let empty = matches!(first.kind, EvKind::Scalar(..)) && first.start == first.end;
        // A key with no `:`: its empty value sits right after it.
        if empty
            && key.as_ref().is_some_and(|(_, k)| k.end == start)
            && !src[start..].starts_with(':')
        {
            out.push(FlowElem {
                key,
                value_idx,
                value_range: start..start,
            });
            i = after;
            continue;
        }
        let nested_pair = !is_map
            && matches!(first.kind, EvKind::MapStart(_))
            && src.as_bytes().get(start) != Some(&b'{');
        if empty || nested_pair {
            return None;
        }
        let end = events[value_idx..after]
            .iter()
            .map(|e| match e.kind {
                EvKind::Scalar(..) | EvKind::Alias(_) => scalar_end(src, e),
                _ => e.end,
            })
            .max()
            .unwrap_or(start);
        out.push(FlowElem {
            key,
            value_idx,
            value_range: start..end,
        });
        i = after;
    }
    Some(out)
}

/// Whether the text between two scalars of a flow collection holds a comment:
/// a `#` after a blank, a line break or an indicator. The `:` is there because
/// the parser takes a `#` right after the one of a quoted key. Any other `#`
/// in an anchor or a tag (`&a#b`) is part of its name.
pub(crate) fn has_comment(between: &str) -> bool {
    between.match_indices('#').any(|(i, _)| {
        between[..i]
            .chars()
            .next_back()
            .is_none_or(|c| " \t\r\n,:[]{}".contains(c))
    })
}

/// Whether a comment sits inside the value of a flow element, outside its
/// scalars.
pub(crate) fn flow_value_has_comment(events: &[Ev], src: &str, elem: &FlowElem) -> bool {
    let has_hash = |r: std::ops::Range<usize>| src.get(r).is_some_and(has_comment);
    let mut pos = elem.value_range.start;
    for ev in &events[elem.value_idx..skip_node(events, elem.value_idx)] {
        if !matches!(ev.kind, EvKind::Scalar(..) | EvKind::Alias(_)) {
            continue;
        }
        if has_hash(pos..ev.start) {
            return true;
        }
        pos = pos.max(scalar_end(src, ev));
    }
    has_hash(pos..elem.value_range.end)
}

/// The byte offset where the node that starts at event `idx` begins.
pub(crate) fn node_start(events: &[Ev], idx: usize) -> usize {
    events[idx].start
}

/// The offset of the `-` that starts the sequence item whose value starts at
/// `start`. The value may be on a later line than the `-`, after comment lines,
/// and after an anchor or a tag.
fn dash_before(src: &str, start: usize) -> Option<usize> {
    let mut ls = src[..start].rfind('\n').map_or(0, |i| i + 1);
    let mut line = &src[ls..start];
    let mut earlier = false;
    while line.trim().is_empty() || earlier && line.trim_start().starts_with('#') {
        if ls == 0 {
            return None;
        }
        let end = ls - 1;
        ls = src[..end].rfind('\n').map_or(0, |i| i + 1);
        line = src[ls..end].trim_end_matches('\r');
        earlier = true;
    }
    if let Some(i) = line.find(" #").into_iter().chain(line.find("\t#")).min() {
        line = &line[..i];
    }
    let mut head = line.trim_end();
    // An anchor and a tag sit between the `-` and the value.
    while let Some((rest, token)) = head.rsplit_once([' ', '\t']) {
        if !token.starts_with(['&', '!']) {
            break;
        }
        head = rest.trim_end();
    }
    (head.ends_with('-') && head[..head.len() - 1].ends_with([' ', '\t']) || head == "-")
        .then(|| ls + head.len() - 1)
}

/// The byte offset just past a scalar or alias event's source text.
///
/// `saphyr-parser`'s span end is not always that offset, and [`trim_value_end`]
/// never trims below it, so two styles are corrected here:
///
/// - A quoted scalar's span runs on past the closing quote, over the
///   whitespace and comment that follow it on the line. Taken as is, a `Set`
///   would delete that trailing `# comment`. The end is found by scanning for
///   the closing quote instead.
/// - A block scalar's span starts at its `|` or `>` and ends after its final
///   line break, and after any trailing blank lines. Taken as is, the value
///   would own the line break before the next key: a `Set` would join the next
///   key onto the new value's line, and a `Remove` would delete the next line
///   too. The end is moved back to the end of the last line with content, or
///   to the end of the header (`|`, `>-`, `|2+`) when there is none, so a
///   comment after the header of an empty one is not part of it.
fn scalar_end(src: &str, ev: &Ev) -> usize {
    let span_end = ev.end;
    let start = ev.start;
    let quote = match ev.kind {
        EvKind::Scalar(_, ScalarStyle::SingleQuoted, ..) => b'\'',
        EvKind::Scalar(_, ScalarStyle::DoubleQuoted, ..) => b'"',
        EvKind::Scalar(ref text, ScalarStyle::Literal | ScalarStyle::Folded, ..) => {
            if ends_in_spaces(text) {
                return spaces_end(src, start, span_end);
            }
            let end = block_scalar_end(src.as_bytes(), start, span_end);
            if !src[start..end].contains('\n') {
                return start + block_header(&src[start..end]).len();
            }
            return end;
        }
        _ => return span_end,
    };
    closing_quote_end(src.as_bytes(), start, quote)
        .filter(|end| *end <= span_end)
        .unwrap_or(span_end)
}

/// The header token that starts a block scalar's source: `|` or `>` and its
/// indicators, without the comment that may follow.
pub(crate) fn block_header(scalar: &str) -> &str {
    let end = scalar
        .find(|c: char| !matches!(c, '|' | '>' | '+' | '-' | '0'..='9'))
        .unwrap_or(scalar.len());
    &scalar[..end]
}

/// Whether the last line of a block scalar's text holds spaces alone. Such a
/// line is content, though it looks blank in the source.
fn ends_in_spaces(text: &str) -> bool {
    let text = text.trim_end_matches('\n');
    let line = &text[text.rfind('\n').map_or(0, |i| i + 1)..];
    !line.is_empty() && line.trim_matches([' ', '\t']).is_empty()
}

/// The end of the last line that holds spaces of the block scalar over
/// `start..end`. `end` can be part-way into the next key's line.
fn spaces_end(src: &str, start: usize, end: usize) -> usize {
    let mut scalar = &src[start..end];
    if end < src.len() {
        scalar = &scalar[..scalar.rfind('\n').map_or(scalar.len(), |i| i + 1)];
    }
    start + scalar.trim_end_matches(['\n', '\r']).len()
}

/// Moves `end` back over trailing line breaks and blank lines, but never
/// before `start`. Spaces at the end of the last content line are content and
/// are kept.
///
/// The span can also end part-way into the next line: the parser consumes up
/// to the scalar's indent of a following, less indented line (a comment, say)
/// before it sees that the scalar is over. Spaces and tabs that run back to a
/// line break are stepped over first.
fn block_scalar_end(bytes: &[u8], start: usize, end: usize) -> usize {
    let mut end = end.min(bytes.len());
    loop {
        let mut ws = end;
        while ws > start && matches!(bytes[ws - 1], b' ' | b'\t') {
            ws -= 1;
        }
        if ws < end && ws > start && bytes[ws - 1] == b'\n' {
            end = ws;
        }
        let mut e = end;
        if e > start && bytes[e - 1] == b'\n' {
            e -= 1;
        }
        if e > start && bytes[e - 1] == b'\r' {
            e -= 1;
        }
        if e == end {
            return end;
        }
        // `e` is now the end of a line. Keep going only if that line is blank.
        let line_start = bytes[start..e]
            .iter()
            .rposition(|b| *b == b'\n')
            .map_or(start, |i| start + i + 1);
        if bytes[line_start..e]
            .iter()
            .all(|b| matches!(b, b' ' | b'\t'))
            && line_start > start
        {
            end = line_start;
        } else {
            return e;
        }
    }
}

/// The offset just past the quote that closes the quoted scalar opening at or
/// after `from`. In single quotes `''` is an escaped quote; in double quotes a
/// backslash escapes the next byte. Neither quote byte occurs inside a
/// multi-byte UTF-8 character, so scanning bytes is safe.
fn closing_quote_end(bytes: &[u8], from: usize, quote: u8) -> Option<usize> {
    let open = from + bytes.get(from..)?.iter().position(|b| *b == quote)?;
    let mut i = open + 1;
    while i < bytes.len() {
        let b = bytes[i];
        if quote == b'"' && b == b'\\' {
            i += 2;
            continue;
        }
        if b == quote {
            if quote == b'\'' && bytes.get(i + 1) == Some(&b'\'') {
                i += 2;
                continue;
            }
            return Some(i + 1);
        }
        i += 1;
    }
    None
}

/// Byte offset just past the `:` between a key and its value.
fn assign_end(src: &str, key_end: usize, value_start: usize) -> usize {
    let limit = value_start.max(key_end).min(src.len());
    match src[key_end.min(limit)..limit].find(':') {
        Some(i) => key_end + i + 1,
        // Quoted or unusual keys can push the colon past `value_start`
        // (empty values, mostly); scan the rest of the line for it.
        None => match src[key_end..].find(':') {
            Some(i) => key_end + i + 1,
            None => key_end,
        },
    }
}

/// Pull `end` back off trailing whitespace and trailing comments.
///
/// `floor` is why this is safe: it is the end of the last scalar the parser
/// reported inside the value. A `#` that is content (a literal block scalar
/// containing `# heading`) sits below the floor and is never
/// mistaken for a comment.
fn trim_value_end(src: &str, hard_stop: usize, floor: usize, event_end: usize) -> usize {
    let hard_stop = hard_stop.min(src.len());
    let floor = floor.min(hard_stop);
    let mut end = event_end.max(floor).min(hard_stop);
    let bytes = src.as_bytes();
    loop {
        while end > floor && matches!(bytes[end - 1], b' ' | b'\t' | b'\r' | b'\n') {
            end -= 1;
        }
        // A comment on the last retained line, entirely above the floor.
        let line_start = src[..end]
            .rfind('\n')
            .map(|i| i + 1)
            .unwrap_or(0)
            .max(floor);
        let Some(rel) = src[line_start..end].find('#') else {
            break;
        };
        let hash = line_start + rel;
        let preceded_by_space = hash == line_start
            || matches!(
                bytes.get(hash.wrapping_sub(1)),
                Some(b' ') | Some(b'\t') | Some(b'\n')
            );
        if hash < floor || !preceded_by_space {
            break;
        }
        end = hash;
    }
    end
}

/// The byte offset of each character of a source.
///
/// `saphyr-parser`'s `Marker::index` is a character index, though its accessor
/// is documented as "in bytes": `unicode_keys_produce_valid_byte_ranges`
/// below slices a Cyrillic key and fails if that changes. The table is built
/// once per parse, since a walk from the start for each event would make
/// reading take time quadratic in the length of the document.
struct CharOffsets {
    /// Empty for ASCII, where a character index is a byte offset.
    starts: Vec<usize>,
    len: usize,
}

impl CharOffsets {
    fn new(src: &str) -> Self {
        let starts = if src.is_ascii() {
            Vec::new()
        } else {
            src.char_indices().map(|(b, _)| b).collect()
        };
        CharOffsets {
            starts,
            len: src.len(),
        }
    }

    /// The byte offset of character `idx`, or the source's length past its end.
    fn byte(&self, idx: usize) -> usize {
        if self.starts.is_empty() {
            return idx.min(self.len);
        }
        self.starts.get(idx).copied().unwrap_or(self.len)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scalars_resolve_with_the_core_schema() {
        let v = parse("a: 1\nb: true\nc: null\nd: 1.5\ne: 'yes'\nf: \"1.0\"\ng: yes\n").unwrap();
        let m = v.as_mapping().unwrap();
        assert_eq!(m.get("a"), Some(&Value::Int(1)));
        assert_eq!(m.get("b"), Some(&Value::Bool(true)));
        assert_eq!(m.get("c"), Some(&Value::Null));
        assert_eq!(m.get("d"), Some(&Value::Float(1.5)));
        // Quoted scalars stay strings: the `version: "1.0"` case.
        assert_eq!(m.get("e"), Some(&Value::Str("yes".into())));
        assert_eq!(m.get("f"), Some(&Value::Str("1.0".into())));
        // `yes` is a string in YAML 1.2, not a boolean.
        assert_eq!(m.get("g"), Some(&Value::Str("yes".into())));
    }

    #[test]
    fn hex_and_octal_take_no_sign() {
        // yaml@2's core schema: /^0x[0-9a-fA-F]+$/ and /^0o[0-7]+$/, unsigned.
        let v = parse("a: 0x1F\nb: 0o17\nc: -0x1F\nd: +0o7\ne: 0x-1\nf: -12\n").unwrap();
        let m = v.as_mapping().unwrap();
        assert_eq!(m.get("a"), Some(&Value::Int(31)));
        assert_eq!(m.get("b"), Some(&Value::Int(15)));
        assert_eq!(m.get("c"), Some(&Value::Str("-0x1F".into())));
        assert_eq!(m.get("d"), Some(&Value::Str("+0o7".into())));
        assert_eq!(m.get("e"), Some(&Value::Str("0x-1".into())));
        assert_eq!(m.get("f"), Some(&Value::Int(-12)));
    }

    #[test]
    fn integers_too_wide_for_i64_read_exactly() {
        let v = parse(
            "a: 0xFFFFFFFFFFFFFFFF\nb: 0o7777777777777777777777777\nc: 0x1G\nd: -123456789012345678901234567890\ne: !!int 99999999999999999999\n",
        )
        .unwrap();
        let m = v.as_mapping().unwrap();
        let text = |k: &str| m.get(k).map(ToString::to_string);
        assert!(matches!(m.get("a"), Some(Value::BigInt(_))));
        assert_eq!(text("a").as_deref(), Some("18446744073709551615"));
        assert_eq!(text("b"), Some((8u128.pow(25) - 1).to_string()));
        assert_eq!(m.get("c"), Some(&Value::Str("0x1G".into())));
        assert_eq!(
            text("d").as_deref(),
            Some("-123456789012345678901234567890")
        );
        assert_eq!(text("e").as_deref(), Some("99999999999999999999"));
        let wide = format!("0x1{}", "0".repeat(40));
        let v = parse(&format!("a: {wide}\n")).unwrap();
        let Some(Value::BigInt(n)) = v.as_mapping().unwrap().get("a") else {
            panic!("a wide hex integer is a BigInt");
        };
        assert_eq!(n.to_f64(), 16f64.powi(40));
        assert!(plain_is_non_string(&wide));
        // The edge of i64 stays an Int.
        let m = parse_mapping("a: 9223372036854775807\nb: 0x7FFFFFFFFFFFFFFF\n").unwrap();
        assert_eq!(m.get("a"), Some(&Value::Int(i64::MAX)));
        assert_eq!(m.get("b"), Some(&Value::Int(i64::MAX)));
    }

    #[test]
    fn key_order_survives_parsing() {
        let v = parse("z: 1\na: 2\nm: 3\n").unwrap();
        assert_eq!(
            v.as_mapping().unwrap().keys().collect::<Vec<_>>(),
            vec!["z", "a", "m"]
        );
    }

    #[test]
    fn top_level_spans_point_at_the_value_bytes() {
        let src = "title: Hello\ncount: 3\n";
        let p = parse_with_spans(src).unwrap();
        assert_eq!(p.top_level.len(), 2);
        assert_eq!(&src[p.top_level[0].value_range.clone()], "Hello");
        assert_eq!(&src[p.top_level[1].value_range.clone()], "3");
        assert_eq!(&src[p.top_level[0].key_range.clone()], "title");
    }

    #[test]
    fn spans_survive_comments_and_blank_lines() {
        let src = "# leading\ntitle: Hello   # trailing\n\n# between\ncount: 3\n";
        let p = parse_with_spans(src).unwrap();
        assert_eq!(&src[p.top_level[0].value_range.clone()], "Hello");
        assert_eq!(&src[p.top_level[1].value_range.clone()], "3");
    }

    #[test]
    fn spans_cover_nested_collections() {
        let src = "a: 1\nlist:\n  - one\n  - two\nb: 2\n";
        let p = parse_with_spans(src).unwrap();
        let list = p.top_level.iter().find(|k| k.key == "list").unwrap();
        assert_eq!(&src[list.value_range.clone()], "- one\n  - two");
    }

    #[test]
    fn a_hash_inside_a_block_scalar_is_not_mistaken_for_a_comment() {
        let src = "desc: |\n  intro\n  # not a comment\nnext: x\n";
        let p = parse_with_spans(src).unwrap();
        let desc = p.top_level.iter().find(|k| k.key == "desc").unwrap();
        let got = &src[desc.value_range.clone()];
        assert!(
            got.contains("# not a comment"),
            "block scalar was truncated: {got:?}"
        );
    }

    #[test]
    fn unicode_keys_produce_valid_byte_ranges() {
        let src = "ключ: значение\nemoji: 🎉\n";
        let p = parse_with_spans(src).unwrap();
        assert_eq!(&src[p.top_level[0].key_range.clone()], "ключ");
        assert_eq!(&src[p.top_level[0].value_range.clone()], "значение");
        assert_eq!(&src[p.top_level[1].value_range.clone()], "🎉");
    }

    #[test]
    fn malformed_yaml_is_an_error_here() {
        assert!(parse("a: [1, 2\nb: 3\n").is_err());
    }

    // --- alias resolution -------------------------------------------------
    //
    // Every expectation below was captured from the real `yaml@2.9.0`, not
    // assumed.

    #[test]
    fn an_alias_resolves_to_the_anchored_value() {
        // `yaml@2`: layout is {s: {x: 10, y: 20}}. Read as {s: null}, the
        // splice would delete the whole `layout:` block on rewrite.
        let src = "anchors: &pos {x: 10, y: 20}\nsteps: [{id: s, title: S, type: task}]\nlayout:\n  s: *pos\n";
        let m = parse_mapping(src).unwrap();
        let layout = m.get("layout").unwrap().as_mapping().unwrap();
        let s = layout.get("s").unwrap().as_mapping().unwrap();
        assert_eq!(s.get("x"), Some(&Value::Int(10)));
        assert_eq!(s.get("y"), Some(&Value::Int(20)));
    }

    #[test]
    fn an_alias_inside_a_sequence_keeps_the_element() {
        // `yaml@2`: {"a":"hello","list":["hello","other"]}.
        let m = parse_mapping("a: &v hello\nlist:\n  - *v\n  - other\n").unwrap();
        assert_eq!(
            m.get("list").unwrap().as_seq(),
            Some(&[Value::Str("hello".into()), Value::Str("other".into())][..])
        );
    }

    #[test]
    fn an_alias_can_be_a_mapping_key() {
        let m = parse_mapping("a: &k kk\n*k : 1\n").unwrap();
        assert_eq!(m.get("kk"), Some(&Value::Int(1)));
        // A second `kk` is the same key as the alias, so it is a duplicate.
        assert!(matches!(
            parse_mapping("a: &k kk\n*k : 1\nkk: 2\n"),
            Err(ParseError::DuplicateKey(_))
        ));
    }

    #[test]
    fn a_redefined_anchor_resolves_to_its_latest_definition() {
        // `yaml@2`: {"a":1,"b":2,"c":2}.
        let m = parse_mapping("a: &v 1\nb: &v 2\nc: *v\n").unwrap();
        assert_eq!(m.get("c"), Some(&Value::Int(2)));
    }

    #[test]
    fn an_anchor_redefined_inside_its_own_node_is_the_latest_definition() {
        assert_eq!(
            parse("- &x [1, &x 2]\n- *x\n- &x 3\n- *x\n").unwrap(),
            parse("[[1, 2], 2, 3, 3]").unwrap()
        );
    }

    #[test]
    fn a_merge_key_alias_resolves_but_is_not_expanded() {
        // `yaml@2` does not apply merge-key semantics: `<<` stays a literal
        // key whose value is the aliased mapping.
        // `yaml@2`: {"base":{"x":1},"derived":{"<<":{"x":1},"y":2}}.
        let m = parse_mapping("base: &b {x: 1}\nderived:\n  <<: *b\n  y: 2\n").unwrap();
        let derived = m.get("derived").unwrap().as_mapping().unwrap();
        assert_eq!(
            derived.get("<<").unwrap().as_mapping().unwrap().get("x"),
            Some(&Value::Int(1))
        );
        assert_eq!(derived.get("y"), Some(&Value::Int(2)));
    }

    #[test]
    fn a_recursive_alias_is_rejected_rather_than_hanging() {
        // YAML permits `&x [*x]`, and `saphyr` emits it. Our `Value` is a
        // tree and cannot hold a cycle, and `yaml@2`'s own `JSON.stringify`
        // throws on the circular object it builds, so there is nothing to be
        // faithful to. Reject, deterministically, instead of recursing.
        assert!(parse("a: &x [*x]\n").is_err());
        assert!(parse("a: &x {self: *x}\n").is_err());
    }

    #[test]
    fn an_alias_bomb_is_rejected_rather_than_exhausting_memory() {
        // Each level squares the expansion. `yaml@2` survives this because it
        // aliases by reference; we copy, so an unbounded resolver is an OOM
        // on hostile input.
        let mut src = String::from("a0: &a0 [x, x, x, x, x, x, x, x, x, x]\n");
        for i in 1..12 {
            src.push_str(&format!(
                "a{i}: &a{i} [*a{}, *a{}, *a{}, *a{}, *a{}, *a{}, *a{}, *a{}, *a{}, *a{}]\n",
                i - 1,
                i - 1,
                i - 1,
                i - 1,
                i - 1,
                i - 1,
                i - 1,
                i - 1,
                i - 1,
                i - 1
            ));
        }
        assert!(parse(&src).is_err(), "alias bomb must not be expanded");
    }

    #[test]
    fn a_forward_alias_reference_is_still_an_error() {
        // `saphyr` rejects this before we ever see it, and `yaml@2` throws too.
        // Pinned so the recursion guard is never mistaken for this case.
        assert!(parse("layout:\n  s: *pos\nanchors: &pos {x: 1, y: 2}\n").is_err());
    }

    // --- explicit tags ----------------------------------------------------

    #[test]
    fn an_explicit_str_tag_forces_a_string() {
        // `yaml@2`: title is the string "2024", not Int(2024), so `as_str()`
        // returns it.
        let m = parse_mapping("title: !!str 2024\n").unwrap();
        assert_eq!(m.get("title"), Some(&Value::Str("2024".into())));
        assert_eq!(m.get("title").and_then(Value::as_str), Some("2024"));
    }

    #[test]
    fn core_schema_tags_override_the_spelling_and_the_quoting() {
        // A tag beats the quote style: `!!int '42'` is 42 in `yaml@2` even though
        // a quoted scalar is otherwise always a string.
        let m = parse_mapping(
            "a: !!int '42'\nb: !!float '1.5'\nc: !!bool 'true'\nd: !!null ''\ne: !!str true\nf: !!int '0x1f'\n",
        )
        .unwrap();
        assert_eq!(m.get("a"), Some(&Value::Int(42)));
        assert_eq!(m.get("b"), Some(&Value::Float(1.5)));
        assert_eq!(m.get("c"), Some(&Value::Bool(true)));
        assert_eq!(m.get("d"), Some(&Value::Null));
        assert_eq!(m.get("e"), Some(&Value::Str("true".into())));
        assert_eq!(m.get("f"), Some(&Value::Int(31)));
    }

    #[test]
    fn a_core_schema_tag_that_does_not_fit_falls_back_to_the_string() {
        // `yaml@2` warns and yields the raw text rather than throwing:
        // `!!int 'abc'` is "abc", `!!null 'stuff'` is "stuff".
        let m = parse_mapping("a: !!int 'abc'\nb: !!bool 'xyz'\nc: !!null 'stuff'\n").unwrap();
        assert_eq!(m.get("a"), Some(&Value::Str("abc".into())));
        assert_eq!(m.get("b"), Some(&Value::Str("xyz".into())));
        assert_eq!(m.get("c"), Some(&Value::Str("stuff".into())));
    }

    #[test]
    fn a_non_core_tag_reads_as_a_string_the_way_yaml2_reads_it() {
        // `yaml@2`: `!foo 42` is the string "42". An unresolved tag turns off
        // core-schema resolution entirely.
        let m = parse_mapping("x: !foo 42\ny: !<tag:example.com,2000:t> 42\n").unwrap();
        assert_eq!(m.get("x"), Some(&Value::Str("42".into())));
        assert_eq!(m.get("y"), Some(&Value::Str("42".into())));
    }

    #[test]
    fn a_tag_on_a_collection_is_ignored_exactly_as_yaml2_ignores_it() {
        // `yaml@2`: `!!str [1,2]` is still the array [1,2].
        let m = parse_mapping("x: !!str [1, 2]\n").unwrap();
        assert_eq!(
            m.get("x").and_then(Value::as_seq),
            Some(&[Value::Int(1), Value::Int(2)][..])
        );
    }

    // --- keys: unique, scalar, distinct text ------------------------------

    #[test]
    fn a_duplicate_key_is_refused_the_way_yaml2_refuses_it() {
        for src in [
            "title: First\ntitle: Second\n",
            "steps:\n  - id: s\n    id: t\n",
            "x: {a: 1, a: 2}\n",
            // Equal scalars of the same type are the same key, however spelled.
            "a: 1\n'a': 2\n",
            "~: 1\nnull: 2\n",
            "1: a\n0x1: b\n",
            "1.0: a\n1.00: b\n",
            ".nan: a\n.NaN: b\n",
            // An alias of a key is that key.
            "&k a: 1\n*k : 2\n",
        ] {
            let err = parse_mapping(src).expect_err(src);
            assert!(matches!(err, ParseError::DuplicateKey(_)), "{src:?}: {err}");
            // `yaml@2`'s own wording, so a caller that wraps it in its own
            // message reads the same as a JavaScript caller would.
            assert!(err.to_string().contains("Map keys must be unique"), "{err}");
        }
    }

    #[test]
    fn different_keys_with_the_same_text_are_a_collision() {
        // Different keys to YAML (an int and a string, an int and a float),
        // but one string key here, so keeping both is impossible.
        for (src, text) in [
            ("1: a\n'1': b\n", "1"),
            ("1: a\n1.0: b\n", "1"),
            ("true: 1\n'true': 2\n", "true"),
            ("~: 1\n'': 2\n", ""),
            ("0.0: a\n-0.0: b\n", "0"),
        ] {
            let err = parse_mapping(src).expect_err(src);
            assert!(
                matches!(&err, ParseError::KeyCollision(k) if k == text),
                "{src:?}: {err}"
            );
        }
    }

    #[test]
    fn a_collection_key_is_refused() {
        for (src, found) in [
            ("? [a, b]\n: 1\n", "sequence"),
            ("{ [a]: 1 }\n", "sequence"),
            ("? {a: 1}\n: 2\n", "mapping"),
            ("&s [a]: 1\nx: {*s : 2}\n", "sequence"),
        ] {
            let err = parse_mapping(src).expect_err(src);
            assert!(
                matches!(err, ParseError::CollectionKey(f) if f == found),
                "{src:?}: {err}"
            );
        }
    }

    #[test]
    fn a_scalar_key_reads_as_its_text() {
        let m = parse_mapping("~: a\ntrue: b\n1: c\n1.5: d\n.nan: e\n-.inf: f\n").unwrap();
        assert_eq!(
            m.keys().collect::<Vec<_>>(),
            ["", "true", "1", "1.5", "NaN", "-Infinity"]
        );
    }

    #[test]
    fn a_clean_document_reads() {
        parse_with_spans(
            "kind: workflow\nid: a\nsteps:\n  - id: s\n    title: S\nlayout:\n  s: {x: 1, y: 2}\n",
        )
        .unwrap();
    }

    // --- end to end: an alias is not lost on rewrite ----------------------

    #[test]
    fn a_splice_no_longer_deletes_the_block_an_alias_points_into() {
        // Read the frontmatter, hand the same value back for an unrelated
        // key, and re-emit. If `layout.s` read as null, the aliased mapping
        // would be written back as `null` and the block would be gone.
        let src = "anchors: &pos {x: 10, y: 20}\nsteps: [{id: s, title: S, type: task}]\nlayout:\n  s: *pos\n";
        let m = parse_mapping(src).unwrap();
        let layout = m.get("layout").unwrap().clone();
        let out = crate::splice::splice_key(src, "layout", layout).unwrap();

        let reread = parse_mapping(&out).unwrap();
        let s = reread
            .get("layout")
            .and_then(Value::as_mapping)
            .and_then(|l| l.get("s"))
            .and_then(Value::as_mapping)
            .expect("the aliased mapping survived the round trip");
        assert_eq!(s.get("x"), Some(&Value::Int(10)));
        assert_eq!(s.get("y"), Some(&Value::Int(20)));
        assert!(
            !out.contains("s: null"),
            "alias was flattened to null:\n{out}"
        );
    }

    #[test]
    fn an_empty_value_yields_an_empty_span() {
        let src = "a:\nb: 2\n";
        let p = parse_with_spans(src).unwrap();
        assert!(p.top_level[0].value_range.is_empty());
    }

    /// Of several problems, the first met reading the document is reported:
    /// a mapping entry is checked once its key and value are read, and the
    /// key rules apply in the order collection key, duplicate, collision.
    /// The TypeScript package's tests hold the same cases.
    #[test]
    fn of_several_problems_the_first_in_document_order_is_reported() {
        let kind = |src: &str| match parse(src) {
            Err(ParseError::CollectionKey(_)) => "collection_key",
            Err(ParseError::DuplicateKey(_)) => "duplicate_key",
            Err(ParseError::KeyCollision(_)) => "key_collision",
            Err(_) => "invalid_yaml",
            Ok(_) => "loaded",
        };
        assert_eq!(kind("{1: a, \"1\": b, [x]: c}"), "key_collision");
        assert_eq!(kind("{1: a, \"1\": b, 1: c}"), "key_collision");
        assert_eq!(kind("a: {1: x, \"1\": y}\n[b]: c\n"), "key_collision");
        assert_eq!(kind("[b]: c\na: {1: x, \"1\": y}\n"), "collection_key");
        // An alias inside the node it names, though an earlier anchor has the name.
        assert_eq!(kind("a: &x 1\nb: &x [*x]\n"), "invalid_yaml");
    }

    #[test]
    fn a_nul_is_refused_rather_than_ending_the_document() {
        for src in ["a: 1\0", "a: 1\n\0b: 2\n", "a: \"x\0y\"\n"] {
            assert!(matches!(parse(src), Err(ParseError::Syntax(_))), "{src:?}");
            assert!(parse_with_spans(src).is_err(), "{src:?}");
        }
    }

    #[test]
    fn a_bom_is_not_part_of_the_first_key() {
        let src = "\u{feff}a: 1\nb: 2\n";
        assert_eq!(parse(src).unwrap(), parse("a: 1\nb: 2\n").unwrap());
        assert_eq!(parse_mapping(src).unwrap().get("a"), Some(&Value::Int(1)));
        // The spans count it.
        let p = parse_with_spans(src).unwrap();
        assert_eq!(&src[p.top_level[0].key_range.clone()], "a");
        assert_eq!(&src[p.top_level[1].value_range.clone()], "2");
        // However many there are, they are skipped in one step.
        let marks = "\u{feff}".repeat(200_000);
        let p = parse_with_spans(&format!("{marks}a: 1\n")).unwrap();
        assert_eq!(p.top_level[0].key_range, marks.len()..marks.len() + 1);
        assert_eq!(parse(&marks).unwrap(), Value::Null);
    }

    #[test]
    fn a_verbatim_core_tag_reads_like_its_short_form() {
        for (long, short) in [
            ("!<tag:yaml.org,2002:int> '42'", "!!int '42'"),
            ("!<tag:yaml.org,2002:str> 42", "!!str 42"),
            ("!<tag:yaml.org,2002:null> x", "!!null x"),
            ("!<tag:example.org,2002:int> 42", "!other 42"),
        ] {
            assert_eq!(parse(long).unwrap(), parse(short).unwrap(), "{long}");
        }
        assert_eq!(parse("!!map 42\n").unwrap(), Value::Str("42".into()));
        assert_eq!(parse("!!map\n").unwrap(), Value::Str(String::new()));
    }

    #[test]
    fn a_block_scalar_that_ends_the_document_reads_as_yaml_says() {
        for (src, want) in [
            ("|", ""),
            ("|\n", ""),
            ("|\n\n\n", ""),
            ("|-\n\n", ""),
            ("|+\n", ""),
            ("|+\n\n\n", "\n\n"),
            ("|+\n  \n   ", "\n"),
            ("|\n  x\n  ", "x\n"),
            ("|+\n  x\n  ", "x\n"),
            ("|+\n  x\n\n  ", "x\n\n"),
            ("|+\n  x\n \n ", "x\n\n"),
            ("|\n  x\n   ", "x\n \n"),
            (">\n  x\n\n", "x\n"),
        ] {
            let map = parse_mapping(&format!("a: {src}")).unwrap();
            assert_eq!(map.get("a"), Some(&Value::from(want)), "{src:?}");
            // The same text before another key reads the same.
            if src.ends_with('\n') {
                let map = parse_mapping(&format!("a: {src}b: 1\n")).unwrap();
                assert_eq!(map.get("a"), Some(&Value::from(want)), "{src:?}, then b");
            }
        }
    }

    /// The parser reads the entries after the first comma as entries of the
    /// pair, so `b` would be lost from the mapping it is in.
    #[test]
    fn a_flow_mapping_the_parser_splits_is_refused() {
        for src in [
            "[k: {a: 1, b: 2}]",
            "[k: {a: 1, b}, x]",
            "[k: {a, b}]",
            "[k: {q: {r: 1, s: 2}}]",
        ] {
            assert!(matches!(parse(src), Err(ParseError::Syntax(_))), "{src}");
        }
        for src in [
            "[k: {a: 1}, x]",
            "[k: {a: 1, }, x]",
            "[k: [{a: 1, b: 2}]]",
            "[{k: {a: 1, b: 2}}]",
            "[? k : {a: 1, b: 2}]",
        ] {
            assert!(parse(src).is_ok(), "{src}");
        }
    }

    #[test]
    fn an_empty_node_sits_where_it_is_written() {
        let at = |src: &str| {
            collect_events(src)
                .unwrap()
                .iter()
                .filter(|e| matches!(&e.kind, EvKind::Scalar(t, ..) if t.is_empty()))
                .map(|e| {
                    assert_eq!(e.start, e.end, "{src:?}");
                    e.start
                })
                .collect::<Vec<_>>()
        };
        // On its `:`, right after its anchor or tag, or right after its `-`.
        assert_eq!(at("a: # c\nb: 1\n"), [1]);
        assert_eq!(at("a: &x # c\nb: 1\n"), [5]);
        assert_eq!(at("a: &x !!null # c\nb: 1\n"), [12]);
        assert_eq!(at("- # c\n-\n- &x\n- - # c\n"), [1, 7, 12, 16]);
        // Right after a key with no `:`.
        assert_eq!(at("? a # c\n? b\n"), [3, 11]);
        assert_eq!(at("{a , b: 1, c}"), [2, 12]);
        assert_eq!(at("[? k : , 1]"), [5]);
    }

    #[test]
    fn a_long_document_with_wide_characters_reads_fast() {
        // The parser counts characters. Finding each byte offset from the
        // start of the source took time in the square of its length.
        let src = format!("a:\n{}", "  - é\n".repeat(50_000));
        let start = std::time::Instant::now();
        let spans = parse_with_spans(&src).unwrap().top_level;
        assert_eq!(spans[0].value_range.end, src.len() - 1);
        assert!(start.elapsed().as_secs() < 30, "{:?}", start.elapsed());
    }

    #[test]
    fn a_hash_in_an_anchor_or_tag_name_is_not_a_comment() {
        for comment in ["# c", " # c", "\n# c", ", # c", "[# c", ":# c", "&a # c"] {
            assert!(has_comment(comment), "{comment:?}");
        }
        for name in ["", " &a#b ", ", !t#u ", "&a#b [", " !<tag:x#y> "] {
            assert!(!has_comment(name), "{name:?}");
        }
        // The parser takes a `#` right after the `:` of a quoted key.
        let edit = crate::FieldEdit::RemovePath {
            path: vec!["k".into(), 1.into()],
        };
        let got = crate::edit_yaml(b"k: [a, {\"x\":# c\n y}]\n", &[edit]);
        assert!(matches!(got, Err(crate::EditError::UnsupportedPath { .. })));
    }

    #[test]
    fn collections_nest_at_most_as_deep_as_the_limit() {
        let deep = |open: &str, n: usize, close: &str| {
            parse(&format!("{}x{}", open.repeat(n), close.repeat(n))).is_ok()
        };
        for (open, close, levels) in [
            ("- ", "", 1),
            ("[", "]", 1),
            ("{k: ", "}", 1),
            ("[k: ", "]", 2),
        ] {
            assert!(deep(open, MAX_NESTING / levels, close), "{open:?}");
            assert!(!deep(open, MAX_NESTING / levels + 1, close), "{open:?}");
        }
        // An alias counts as what it stands for.
        let alias = |n: usize| {
            parse(&format!(
                "- &a {}\n- {}*a\n",
                "[".repeat(100) + &"]".repeat(100),
                "- ".repeat(n)
            ))
        };
        assert!(alias(MAX_NESTING - 101).is_ok());
        assert!(matches!(
            alias(MAX_NESTING - 100),
            Err(ParseError::Syntax(_))
        ));
    }

    /// Reading a document this deep recursed once for each level.
    #[test]
    fn nesting_to_the_limit_fits_a_small_stack() {
        let too_deep = |got: Result<crate::EditOutcome, crate::EditError>| match got {
            Err(e) => e.to_string().contains("deep") || e.to_string().contains("recursion limit"),
            Ok(_) => false,
        };
        let read = move || {
            let limit = "- ".repeat(MAX_NESTING - 1) + "x\n";
            let src = format!("a:\n  {limit}b: 1\n");
            let set = |value| {
                [crate::FieldEdit::Set {
                    key: "b".into(),
                    value,
                }]
            };
            assert!(crate::edit_yaml(src.as_bytes(), &set(Value::Int(2))).is_ok());
            for open in ["- ", "[", "{a: ", "? ", "[a: ", "&a [", "[!!seq "] {
                let src = format!("a:\n  {}", open.repeat(200_000));
                let got = crate::edit_yaml(src.as_bytes(), &set(Value::Int(2)));
                assert!(too_deep(got), "{open:?}");
            }
            // A path to the last level is walked, and one past it refused.
            let path = |n: usize| -> Vec<crate::PathSegment> { vec!["k".into(); n] };
            let at = |n: usize, value| {
                [crate::FieldEdit::SetPath {
                    path: path(n),
                    value,
                }]
            };
            let full = crate::edit_yaml(b"", &at(MAX_NESTING, Value::Int(1))).unwrap();
            let again = crate::edit_yaml(&full.bytes, &at(MAX_NESTING, Value::Int(2))).unwrap();
            assert!(again.changed);
            for n in [MAX_NESTING + 1, 200_000] {
                assert!(
                    too_deep(crate::edit_yaml(b"a: 1\n", &at(n, Value::Int(1)))),
                    "{n}"
                );
            }
            // A value counts from where it is put.
            let nested = |n: usize| (0..n).fold(Value::Int(1), |v, _| Value::Seq(vec![v]));
            assert!(crate::edit_yaml(b"a: 1\n", &set(nested(MAX_NESTING - 1))).is_ok());
            assert!(too_deep(crate::edit_yaml(
                b"a: 1\n",
                &set(nested(MAX_NESTING))
            )));
        };
        std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(read)
            .unwrap()
            .join()
            .unwrap();
    }

    /// A value deep enough to overflow the stack in a copy is refused before
    /// anything copies it. It is taken apart in a loop, since dropping one
    /// recurses too.
    #[test]
    fn a_deep_value_is_refused_before_it_is_copied() {
        let mut value = Value::Int(1);
        for _ in 0..200_000 {
            value = Value::Seq(vec![value]);
        }
        let mut edits = [crate::FieldEdit::SetPath {
            path: vec!["b".into()],
            value,
        }];
        let got = crate::edit_yaml(b"a: 1\n", &edits);
        assert!(matches!(got, Err(crate::EditError::InvalidResult { .. })));
        let crate::FieldEdit::SetPath { value, .. } = &mut edits[0] else {
            unreachable!()
        };
        while let Value::Seq(items) = value {
            *value = items.pop().unwrap();
        }
    }

    #[test]
    fn an_alias_is_built_from_its_anchor() {
        // An alias of a node that holds an alias, which costs its whole copy.
        let ten = format!("- &a [{}]\n- &b [*a, *a]\n", ["x"; 10].join(", "));
        let v = parse(&format!("{ten}- *b\n- &a y\n- *a\n- *b\n")).unwrap();
        let Value::Seq(items) = v else { panic!() };
        assert_eq!(items[2], items[1]);
        assert_eq!(items[4], Value::from("y"));
        // The second `a` does not change what `b` holds.
        assert_eq!(items[5], items[1]);
        // `*b` costs 23 nodes, and `*a` twice cost 22.
        let within = (MAX_ALIAS_EXPANSION_NODES - 22) / 23;
        assert!(parse(&format!("{ten}{}", "- *b\n".repeat(within))).is_ok());
        assert!(parse(&format!("{ten}{}", "- *b\n".repeat(within + 1))).is_err());
        // An anchor on each of many levels keeps no copy of what is below it.
        let levels: String = (0..250).map(|i| format!("&a{i} [")).collect();
        let src = format!("{levels}{}1{}", "1, ".repeat(50_000), "]".repeat(250));
        assert!(parse(&src).is_ok());
    }
}
