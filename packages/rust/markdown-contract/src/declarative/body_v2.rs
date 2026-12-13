//! The `mcVersion: 2` body compiler: section grammar and content leaves, mirroring the
//! TS `compileBodyV2`.
//!
//! Occurrence is `minContains` / `maxContains` (both absent means exactly once; once
//! either appears, the other takes JSON Schema's default). An `anyOrder` node holds a
//! list of `section` nodes, each at most once: a member's `minContains: 0` makes it
//! optional, and its `maxContains` may only be 1. Nesting sits on the section
//! node: `sections`, with `order` / `additionalSections`. The list leaf's per-item check
//! is `items` (checkbox or a schema). The list and table leaves take `orNone` (`true` or
//! a list of words). The table, list and code leaves take `label` (a non-empty string). A
//! YAML `maxWords` is a bare number, so it cannot take `label`, though
//! `LeafSpec::max_words(n).labelled(..)` in code can. `description` is accepted on levels,
//! nodes and leaves, and stored for `Finding.hint`.
//!
//! Every node is closed: a v1 key gets a pointer to its v2 spelling, anything else is an
//! unknown key. Table `cells` and list `items` compile through [`super::schema_v2`];
//! `requires:` / `forbids:` through [`super::text`].

use serde_yaml::Value;

use super::errors::DeclarativeError;
use super::schema_v2::compile_schema_v2;
use super::text::{compile_section_text_rules, has_text_keys};
use super::yaml::{self, boolean, num, scalar_string, string, strings};
use crate::camel::to_camel_key;
use crate::contract::{
    AnyOrderMember, AnyOrderSpec, CodeConfig, EveryItem, ExtraBlocks, ExtraColumns, GapSpec,
    LeafSpec, LevelOpts, ListConfig, OneOfSpec, Order, SectionContent, SectionOpts, SectionSeq,
    SectionSpec, Spec, TableConfig,
};
use crate::slots::slots_of;

const LEAF_KEYS: &[&str] = &["table", "list", "code", "maxWords"];

/// The keys admitted on the body root level.
const ROOT_LEVEL_KEYS: &[&str] = &[
    "order",
    "additionalSections",
    "sections",
    "description",
    "requires",
    "forbids",
];

/// The keys admitted on a `section:` node (nesting hoisted onto the node).
const SECTION_KEYS: &[&str] = &[
    "section",
    "aliases",
    "anchor",
    "content",
    "extraBlocks",
    "requires",
    "forbids",
    "description",
    "minContains",
    "maxContains",
    "sections",
    "order",
    "additionalSections",
];

/// The keys admitted on a `oneOf:` node.
const ONE_OF_KEYS: &[&str] = &[
    "oneOf",
    "anchor",
    "content",
    "extraBlocks",
    "requires",
    "forbids",
    "description",
    "minContains",
    "maxContains",
    "sections",
    "order",
    "additionalSections",
];

/// The keys admitted on a `gap:` node.
const GAP_KEYS: &[&str] = &["gap"];

/// The keys admitted on an `anyOrder:` node. Its members are section nodes.
const ANY_ORDER_KEYS: &[&str] = &["anyOrder", "description"];

/// The node kinds of a body list, each named by its selector key.
const NODE_SELECTORS: &[&str] = &["section", "oneOf", "anyOrder", "gap"];

/// The v1 body spellings and their v2 counterparts, for the error message.
const V1_SPELLINGS: &[(&str, &str)] = &[
    ("optional", "'minContains: 0'"),
    ("repeatable", "'minContains' / 'maxContains'"),
    ("min", "'minContains'"),
    ("max", "'maxContains'"),
    ("children", "a hoisted 'sections' list on the node"),
    ("allowUnknown", "'additionalSections'"),
    ("everyItem", "'items'"),
];

fn err(msg: String) -> DeclarativeError {
    DeclarativeError::InvalidBody(msg)
}

fn check_keys(
    map: &serde_yaml::Mapping,
    allowed: &[&str],
    path: &str,
) -> Result<(), DeclarativeError> {
    yaml::check_keys(map, allowed, path, V1_SPELLINGS, &[], err)
}

fn description_of(
    map: &serde_yaml::Mapping,
    path: &str,
) -> Result<Option<String>, DeclarativeError> {
    yaml::description_of(map, path, err)
}

/// Compile a v2 `body:` mapping into a body grammar. The root's `requires:` /
/// `forbids:` are the loader's to attach (they compile to a doc-scoped rule).
pub(super) fn compile_body_v2(node: &Value, path: &str) -> Result<SectionSeq, DeclarativeError> {
    let Value::Mapping(map) = node else {
        return Err(err(format!(
            "{path}: must be a mapping with a 'sections' list"
        )));
    };
    check_keys(map, ROOT_LEVEL_KEYS, path)?;
    let opts = level_opts(map, path)?;
    let specs = compile_sections(map, path)?;
    Ok(SectionSeq {
        opts,
        specs,
        description: description_of(map, path)?,
    })
}

/// Parse a level's `order` / `additionalSections`.
fn level_opts(map: &serde_yaml::Mapping, path: &str) -> Result<LevelOpts, DeclarativeError> {
    let mut opts = LevelOpts::default();
    if let Some(order) = map.get("order") {
        opts.order = match order.as_str() {
            Some("none") => Order::None,
            Some("recognized-relative") => Order::RecognizedRelative,
            Some("strict") => Order::Strict,
            _ => {
                return Err(err(format!(
                    "{path}.order must be none | recognized-relative | strict (got {})",
                    yaml::render(Some(order))
                )));
            }
        };
    }
    if let Some(v) = boolean(map, "additionalSections", path, err)? {
        opts.allow_unknown = v;
    }
    Ok(opts)
}

/// The build-time key-collision guard the TS `sections()` runs: two declared slots at one
/// level whose first spellings have one camelCase key are rejected. The spellings of one
/// slot are one key, so only the first is keyed.
fn assert_no_key_collision(specs: &[Spec], path: &str) -> Result<(), DeclarativeError> {
    let mut key_to_name: Vec<(String, String)> = Vec::new();
    let primaries = slots_of(specs)
        .into_iter()
        .filter_map(|slot| slot.names.first());
    for primary in primaries {
        let key = to_camel_key(primary);
        if key.is_empty() {
            continue;
        }
        if let Some((_, prior)) = key_to_name.iter().find(|(k, _)| *k == key) {
            if prior != primary {
                return Err(err(format!(
                    "{path}: contract/key-collision — section names \u{2018}{prior}\u{2019} and \u{2018}{primary}\u{2019} both generate the camelCase key \u{2018}{key}\u{2019}; generated OOM keys must be unique"
                )));
            }
        } else {
            key_to_name.push((key, primary.clone()));
        }
    }
    Ok(())
}

/// Compile a `sections:` list (required) into specs, running the key-collision guard.
fn compile_sections(map: &serde_yaml::Mapping, path: &str) -> Result<Vec<Spec>, DeclarativeError> {
    let Some(Value::Sequence(nodes)) = map.get("sections") else {
        return Err(err(format!("{path}.sections must be a list of nodes")));
    };
    let specs: Vec<Spec> = nodes
        .iter()
        .enumerate()
        .map(|(i, n)| compile_node(n, &format!("{path}.sections[{i}]")))
        .collect::<Result<_, _>>()?;
    assert_no_key_collision(&specs, path)?;
    Ok(specs)
}

fn compile_node(node: &Value, path: &str) -> Result<Spec, DeclarativeError> {
    let kinds = NODE_SELECTORS.join(" / ");
    let Value::Mapping(map) = node else {
        return Err(err(format!(
            "{path}: a body node must be a mapping ({kinds})"
        )));
    };
    let selectors: Vec<&str> = NODE_SELECTORS
        .iter()
        .copied()
        .filter(|k| map.get(k).is_some())
        .collect();
    match selectors.as_slice() {
        ["gap"] => {
            check_keys(map, GAP_KEYS, path)?;
            compile_gap(map, path)
        }
        ["oneOf"] => {
            check_keys(map, ONE_OF_KEYS, path)?;
            compile_one_of(map, path)
        }
        ["anyOrder"] => {
            check_keys(map, ANY_ORDER_KEYS, path)?;
            compile_any_order(map, path)
        }
        ["section"] => {
            check_keys(map, SECTION_KEYS, path)?;
            compile_section_node(map, path)
        }
        [] => Err(err(format!(
            "{path}: a body node needs exactly one of {kinds}"
        ))),
        many => Err(err(format!(
            "{path}: a body node needs exactly one of {kinds} (got {})",
            many.join(" + ")
        ))),
    }
}

/// Compile a `gap: { min?, max? }` node. A gap admits no `description`, as in TS.
/// The bounds count sections, so a fractional or negative bound is rejected (TS
/// accepts any number there).
fn compile_gap(map: &serde_yaml::Mapping, path: &str) -> Result<Spec, DeclarativeError> {
    let g = match map.get("gap") {
        None | Some(Value::Null) => return Ok(Spec::Gap(GapSpec::default())),
        Some(Value::Mapping(g)) => g,
        Some(_) => {
            return Err(err(format!(
                "{path}.gap must be a mapping ({{ min?, max? }}) or empty"
            )));
        }
    };
    let gap_path = format!("{path}.gap");
    for key in g.keys() {
        if !matches!(key.as_str(), Some("min" | "max")) {
            return Err(err(format!(
                "{gap_path}: unknown key '{}'",
                yaml::scalar_string(key)
            )));
        }
    }
    let bound = |key: &str| -> Result<Option<usize>, DeclarativeError> {
        let Some(n) = num(g, key, &gap_path, err)? else {
            return Ok(None);
        };
        if n.fract() != 0.0 || n < 0.0 {
            return Err(err(format!(
                "{gap_path}.{key} must be a non-negative integer (got {})",
                crate::js::num(n)
            )));
        }
        Ok(Some(n as usize))
    };
    Ok(Spec::Gap(GapSpec {
        min: bound("min")?,
        max: bound("max")?,
    }))
}

/// Compile a `oneOf: [...]` node.
fn compile_one_of(map: &serde_yaml::Mapping, path: &str) -> Result<Spec, DeclarativeError> {
    let names = match strings(map, "oneOf") {
        Some(n) if !n.is_empty() => n,
        _ => {
            return Err(err(format!(
                "{path}.oneOf must be a non-empty list of section names"
            )));
        }
    };
    let opts = section_opts(map, path, &names[0])?;
    finish_slot(
        map,
        path,
        |opts| Spec::OneOf(OneOfSpec { names, opts }),
        opts,
    )
}

/// Compile an `anyOrder: [...]` node: a non-empty list of section nodes, each at most
/// once.
fn compile_any_order(map: &serde_yaml::Mapping, path: &str) -> Result<Spec, DeclarativeError> {
    let members = match map.get("anyOrder") {
        Some(Value::Sequence(list)) if !list.is_empty() => list
            .iter()
            .enumerate()
            .map(|(i, m)| compile_any_order_member(m, &format!("{path}.anyOrder[{i}]")))
            .collect::<Result<Vec<_>, _>>()?,
        _ => {
            return Err(err(format!(
                "{path}.anyOrder must be a non-empty list of section nodes"
            )));
        }
    };
    Ok(Spec::AnyOrder(AnyOrderSpec {
        members,
        description: description_of(map, path)?,
    }))
}

/// Compile one member of an `anyOrder` list: a section node with `minContains` 0 or 1
/// and `maxContains` 1.
fn compile_any_order_member(node: &Value, path: &str) -> Result<AnyOrderMember, DeclarativeError> {
    let Value::Mapping(map) = node else {
        return Err(err(format!(
            "{path}: an anyOrder member must be a section node (a mapping)"
        )));
    };
    let other: Vec<&str> = NODE_SELECTORS
        .iter()
        .copied()
        .filter(|k| *k != "section" && map.get(k).is_some())
        .collect();
    if !other.is_empty() || map.get("section").is_none() {
        let got = if other.is_empty() {
            String::new()
        } else {
            format!(" (got {})", other.join(" + "))
        };
        return Err(err(format!(
            "{path}: an anyOrder member must be a section node{got}"
        )));
    }
    check_keys(map, SECTION_KEYS, path)?;
    // A member's maxContains defaults to 1, where a slot's is unbounded.
    let (lo, hi) = match occurrence(map, path)? {
        Some((lo, hi)) => (lo, hi.unwrap_or(1)),
        None => (1, 1),
    };
    if lo > 1 || hi != 1 {
        return Err(err(format!(
            "{path}: an anyOrder member occurs at most once (minContains 0 or 1, maxContains 1)"
        )));
    }
    Ok(AnyOrderMember {
        section: section_spec(map, path)?,
        optional: lo == 0,
    })
}

/// Compile a `section: <name>` node (with optional `aliases`).
fn compile_section_node(map: &serde_yaml::Mapping, path: &str) -> Result<Spec, DeclarativeError> {
    let SectionSpec { names, opts } = section_spec(map, path)?;
    finish_slot(
        map,
        path,
        |opts| Spec::Section(SectionSpec { names, opts }),
        opts,
    )
}

/// A section node's `section`, `aliases` and options, with no occurrence applied.
fn section_spec(map: &serde_yaml::Mapping, path: &str) -> Result<SectionSpec, DeclarativeError> {
    let Some(name) = map.get("section").and_then(Value::as_str) else {
        return Err(err(format!(
            "{path}.section must be a heading name (string)"
        )));
    };
    let mut names = vec![name.to_string()];
    if map.get("aliases").is_some() {
        match strings(map, "aliases") {
            Some(mut l) => names.append(&mut l),
            None => {
                return Err(err(format!(
                    "{path}.aliases must be a list of alias spellings"
                )));
            }
        }
    }
    let opts = section_opts(map, path, name)?;
    Ok(SectionSpec { names, opts })
}

/// Apply the occurrence recipe to a section/oneOf slot and build the final spec,
/// wrapping it `optional` when the window admits zero.
fn finish_slot(
    map: &serde_yaml::Mapping,
    path: &str,
    build: impl FnOnce(Option<SectionOpts>) -> Spec,
    mut opts: Option<SectionOpts>,
) -> Result<Spec, DeclarativeError> {
    let mut optional = false;
    if let Some((lo, hi)) = occurrence(map, path)? {
        optional = lo == 0;
        // 0..1 and 1..1 stay scalar slots; everything else is a counted (repeatable)
        // slot with min only meaningful from 2 up (1 is the presence gate's job).
        let plain = matches!((lo, hi), (0, Some(1)) | (1, Some(1)));
        if !plain {
            let o = opts.get_or_insert_with(SectionOpts::default);
            o.repeatable = true;
            if lo >= 2 {
                o.min = Some(lo);
            }
            o.max = hi;
        }
    }
    let spec = build(opts);
    Ok(if optional {
        Spec::Optional(Box::new(spec))
    } else {
        spec
    })
}

/// The v2 occurrence window: both keywords absent → `None` (the exactly-once
/// invariant). Either present → JSON Schema's own defaults for the missing bound
/// (`minContains` 1, `maxContains` unbounded), validated as non-negative integers with
/// `maxContains ≥ 1` and `maxContains ≥ minContains`.
fn occurrence(
    map: &serde_yaml::Mapping,
    path: &str,
) -> Result<Option<(usize, Option<usize>)>, DeclarativeError> {
    let min_v = map.get("minContains");
    let max_v = map.get("maxContains");
    if min_v.is_none() && max_v.is_none() {
        return Ok(None);
    }
    let lo = match min_v {
        Some(v) => occurrence_bound(v, "minContains", path)?,
        None => 1,
    };
    let hi = match max_v {
        Some(v) => Some(occurrence_bound(v, "maxContains", path)?),
        None => None,
    };
    if let Some(hi) = hi {
        if hi < 1 {
            return Err(err(format!(
                "{path}: contract/repeat-bounds — maxContains must be at least 1"
            )));
        }
        if hi < lo {
            return Err(err(format!(
                "{path}: contract/repeat-bounds — minContains {lo} is greater than maxContains {hi}"
            )));
        }
    }
    Ok(Some((lo, hi)))
}

/// An occurrence bound: a non-negative integer.
fn occurrence_bound(v: &Value, key: &str, path: &str) -> Result<usize, DeclarativeError> {
    let n = v
        .as_f64()
        .ok_or_else(|| err(format!("{path}.{key} must be a number")))?;
    if n.fract() != 0.0 || n < 0.0 {
        return Err(err(format!(
            "{path}: contract/repeat-bounds — {key} must be a non-negative integer (got {n})"
        )));
    }
    Ok(n as usize)
}

/// A slot's options: anchor, content, `extraBlocks`, text rules, description, and the nested level
/// (`sections` with `order` / `additionalSections` on the node). `label` names the slot
/// in text-rule messages: the section name, or a oneOf's first name.
fn section_opts(
    map: &serde_yaml::Mapping,
    path: &str,
    label: &str,
) -> Result<Option<SectionOpts>, DeclarativeError> {
    let mut opts = SectionOpts::default();
    let mut any = false;
    if let Some(anchor) = map.get("anchor") {
        opts.anchor = Some(scalar_string(anchor));
        any = true;
    }
    if let Some(content) = map.get("content") {
        opts.content = Some(compile_content(content, &format!("{path}.content"))?);
        any = true;
    }
    if let Some(v) = map.get("extraBlocks") {
        opts.extra_blocks = match v.as_str() {
            Some("ignore") => ExtraBlocks::Ignore,
            Some("error") => ExtraBlocks::Error,
            _ => {
                return Err(err(format!(
                    "{path}.extraBlocks must be \"ignore\" or \"error\""
                )));
            }
        };
        any = true;
    }
    if map.get("sections").is_some() {
        opts.children = Some(nested_level(map, path)?);
        any = true;
    } else if let Some(key) = ["order", "additionalSections"]
        .into_iter()
        .find(|k| map.get(k).is_some())
    {
        return Err(err(format!(
            "{path}: '{key}' requires a nested 'sections' list on the node"
        )));
    }
    if let Some(description) = description_of(map, path)? {
        opts.description = Some(description);
        any = true;
    }
    // `requires:` / `forbids:` on a node: rules over that section's subtree.
    if has_text_keys(map) {
        let rules = compile_section_text_rules(map, path, label)?;
        if !rules.is_empty() {
            opts.rules = rules;
            any = true;
        }
    }
    Ok(any.then_some(opts))
}

/// The nested level: `sections` / `order` / `additionalSections` read off the section
/// node. The node's own `description` covers the level, so none is stored here.
fn nested_level(map: &serde_yaml::Mapping, path: &str) -> Result<SectionSeq, DeclarativeError> {
    Ok(SectionSeq {
        opts: level_opts(map, path)?,
        specs: compile_sections(map, path)?,
        description: None,
    })
}

// ── Content leaves ────────────────────────────────────────────────────────────────────

/// A single-key mapping whose key is a leaf keyword — a leaf, not a named-leaf record.
fn is_leaf_map(map: &serde_yaml::Mapping) -> bool {
    map.len() == 1
        && map
            .keys()
            .next()
            .and_then(Value::as_str)
            .is_some_and(|k| LEAF_KEYS.contains(&k))
}

fn compile_content(content: &Value, path: &str) -> Result<SectionContent, DeclarativeError> {
    let Value::Mapping(map) = content else {
        return Err(err(format!(
            "{path}: must be a leaf (table/list/code/maxWords) or a named-leaf map"
        )));
    };
    if is_leaf_map(map) {
        return Ok(SectionContent::Single(compile_leaf(map, path)?));
    }
    // A record of `^anchor`-named leaves.
    let mut entries = Vec::with_capacity(map.len());
    for (name, leaf) in map {
        let Some(name) = name.as_str() else {
            return Err(err(format!("{path}: named-leaf keys must be strings")));
        };
        let Value::Mapping(leaf_map) = leaf else {
            return Err(err(format!(
                "{path}.{name}: a leaf must be a single-key mapping (table | list | code | maxWords)"
            )));
        };
        entries.push((
            name.to_string(),
            compile_leaf(leaf_map, &format!("{path}.{name}"))?,
        ));
    }
    Ok(SectionContent::Anchored(entries))
}

fn compile_leaf(map: &serde_yaml::Mapping, path: &str) -> Result<LeafSpec, DeclarativeError> {
    if map.len() != 1 {
        return Err(err(format!(
            "{path}: a leaf must be a single-key mapping (table | list | code | maxWords)"
        )));
    }
    let (key, cfg) = map.iter().next().expect("len == 1");
    match key.as_str() {
        Some("maxWords") => {
            let n = num(map, "maxWords", path, err)?.expect("the leaf's only key");
            Ok(LeafSpec::max_words(n))
        }
        Some("code") => code_leaf(cfg, path),
        Some("table") => table_leaf(cfg, path),
        Some("list") => list_leaf(cfg, path),
        other => Err(err(format!(
            "{path}: unknown leaf '{}'",
            other.unwrap_or("?")
        ))),
    }
}

fn code_leaf(cfg: &Value, path: &str) -> Result<LeafSpec, DeclarativeError> {
    let map = match cfg {
        Value::Null => return Ok(LeafSpec::code_with(CodeConfig::default())),
        Value::Mapping(map) => map,
        _ => return Err(err(format!("{path}.code must be a mapping"))),
    };
    let code_path = format!("{path}.code");
    check_keys(map, &["lang", "label", "description"], &code_path)?;
    let leaf = LeafSpec::code_with(CodeConfig {
        lang: string(map, "lang", &code_path, err)?.map(str::to_string),
    });
    leaf_options(leaf, map, &code_path)
}

fn table_leaf(cfg: &Value, path: &str) -> Result<LeafSpec, DeclarativeError> {
    let Value::Mapping(map) = cfg else {
        return Err(err(format!("{path}.table must be a mapping")));
    };
    check_keys(
        map,
        &[
            "columns",
            "anchor",
            "minRows",
            "extraColumns",
            "orNone",
            "label",
            "cells",
            "description",
        ],
        &format!("{path}.table"),
    )?;
    let Some(columns) = strings(map, "columns") else {
        return Err(err(format!(
            "{path}.table.columns must be a list of column names"
        )));
    };
    let mut out = TableConfig {
        columns,
        ..Default::default()
    };
    if let Some(anchor) = map.get("anchor") {
        out.anchor = Some(scalar_string(anchor));
    }
    let table_path = format!("{path}.table");
    out.min_rows = num(map, "minRows", &table_path, err)?;
    out.extra_columns = match map.get("extraColumns").map(Value::as_str) {
        None | Some(Some("ignore")) => ExtraColumns::Ignore,
        Some(Some("error")) => ExtraColumns::Error,
        Some(_) => {
            return Err(err(format!(
                "{table_path}.extraColumns must be \"ignore\" or \"error\""
            )));
        }
    };
    if let Some(cells) = map.get("cells") {
        let Value::Mapping(cells) = cells else {
            return Err(err(format!(
                "{path}.table.cells must be a mapping of column → schema"
            )));
        };
        for (col, schema) in cells {
            let Some(col) = col.as_str() else {
                return Err(err(format!("{path}.table.cells keys must be column names")));
            };
            out.cells.push((
                col.to_string(),
                compile_schema_v2(schema, &format!("{path}.table.cells.{col}"))?,
            ));
        }
    }
    leaf_options(LeafSpec::table_with(out), map, &table_path)
}

/// The list leaf: `items` (checkbox or a schema), `minItems`, `ordered`, `orNone` and
/// `label`.
fn list_leaf(cfg: &Value, path: &str) -> Result<LeafSpec, DeclarativeError> {
    let Value::Mapping(map) = cfg else {
        return Err(err(format!("{path}.list must be a mapping")));
    };
    check_keys(
        map,
        &[
            "items",
            "minItems",
            "ordered",
            "orNone",
            "label",
            "description",
        ],
        &format!("{path}.list"),
    )?;
    let list_path = format!("{path}.list");
    let mut out = ListConfig {
        ordered: boolean(map, "ordered", &list_path, err)?,
        min_items: num(map, "minItems", &list_path, err)?,
        every_item: None,
    };
    if let Some(items) = map.get("items") {
        out.every_item = Some(if items.as_str() == Some("checkbox") {
            EveryItem::Checkbox
        } else {
            EveryItem::Schema(compile_schema_v2(items, &format!("{path}.list.items"))?)
        });
    }
    leaf_options(LeafSpec::list_with(out), map, &list_path)
}

/// The options every table, list and code leaf reads the same way: `label`, `orNone` and
/// `description`. The leaf's closed keys decide which it may hold: `orNone` only on list
/// and table.
fn leaf_options(
    mut leaf: LeafSpec,
    map: &serde_yaml::Mapping,
    path: &str,
) -> Result<LeafSpec, DeclarativeError> {
    leaf.label = label(map, path)?;
    leaf.or_none = or_none(map, path)?;
    leaf.description = description_of(map, path)?;
    Ok(leaf)
}

/// A leaf's `label`: a string that is not empty once read as a label (see
/// [`crate::slots::select_key`]).
fn label(map: &serde_yaml::Mapping, path: &str) -> Result<Option<String>, DeclarativeError> {
    match map.get("label") {
        None => Ok(None),
        Some(Value::String(s)) if !crate::slots::select_key(s, ':').is_empty() => {
            Ok(Some(s.clone()))
        }
        Some(_) => Err(err(format!(
            "{path}.label must be a non-empty string, not only spaces and a ':'"
        ))),
    }
}

/// A leaf's `orNone`: `true` (the word `None`) or a non-empty list of words, none empty
/// once read as an `orNone` word (see [`crate::slots::select_key`]).
fn or_none(map: &serde_yaml::Mapping, path: &str) -> Result<Option<Vec<String>>, DeclarativeError> {
    let Some(v) = map.get("orNone") else {
        return Ok(None);
    };
    if v.as_bool() == Some(true) {
        return Ok(Some(vec!["None".to_string()]));
    }
    match strings(map, "orNone") {
        Some(words)
            if words
                .iter()
                .any(|w| crate::slots::select_key(w, '.').is_empty()) =>
        {
            Err(err(format!(
                "{path}.orNone words must not be empty, nor only spaces and a '.'"
            )))
        }
        Some(words) if !words.is_empty() => Ok(Some(words)),
        _ => Err(err(format!(
            "{path}.orNone must be true or a non-empty list of words"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(yaml: &str) -> Result<SectionSeq, DeclarativeError> {
        let v: Value = serde_yaml::from_str(yaml).unwrap();
        compile_body_v2(&v, "body")
    }

    fn msg(r: Result<SectionSeq, DeclarativeError>) -> String {
        match r {
            Err(e) => e.to_string(),
            Ok(_) => panic!("expected a DeclarativeError"),
        }
    }

    /// The slot shape the occurrence recipe compiled to:
    /// `(optional-wrapped, repeatable, min, max)`.
    fn slot_shape(spec: &Spec) -> (bool, bool, Option<usize>, Option<usize>) {
        let (inner, optional) = match spec {
            Spec::Optional(inner) => (&**inner, true),
            other => (other, false),
        };
        let opts = match inner {
            Spec::Section(s) => s.opts.as_ref(),
            Spec::OneOf(o) => o.opts.as_ref(),
            _ => panic!("expected a section/oneOf slot"),
        };
        (
            optional,
            opts.is_some_and(|o| o.repeatable),
            opts.and_then(|o| o.min),
            opts.and_then(|o| o.max),
        )
    }

    // The canonical body compiles to the shapes the builders produce.
    #[test]
    fn sections_one_of_gap_and_additional_sections_compile() {
        let seq = body(
            "order: strict\nadditionalSections: false\nsections:\n  - section: Title\n  - oneOf: [Goal, 'Goal / Problem statement']\n  - gap:\n      min: 1\n      max: 2\n  - section: Appendix\n    minContains: 0\n    maxContains: 1\n",
        )
        .unwrap();
        assert_eq!(seq.opts.order, Order::Strict);
        assert!(!seq.opts.allow_unknown);
        assert_eq!(seq.specs.len(), 4);
        assert!(matches!(&seq.specs[0], Spec::Section(s) if s.names == ["Title"]));
        assert!(matches!(&seq.specs[1], Spec::OneOf(o) if o.names.len() == 2));
        assert!(matches!(&seq.specs[2], Spec::Gap(g) if g.min == Some(1) && g.max == Some(2)));
        assert!(matches!(&seq.specs[3], Spec::Optional(_)));
    }

    // The occurrence recipe: each minContains / maxContains pair and its slot shape.
    #[test]
    fn occurrence_recipe_compiles_each_window() {
        let compiled = |occ: &str| {
            let seq = body(&format!("sections:\n  - section: Entry\n{occ}")).unwrap();
            slot_shape(&seq.specs[0])
        };
        // both absent → plain slot (exactly-once)
        assert_eq!(compiled(""), (false, false, None, None));
        // 0..1 → optional scalar
        assert_eq!(
            compiled("    minContains: 0\n    maxContains: 1\n"),
            (true, false, None, None)
        );
        // 1..1 → plain
        assert_eq!(
            compiled("    minContains: 1\n    maxContains: 1\n"),
            (false, false, None, None)
        );
        // 0..∞ → optional + repeatable
        assert_eq!(compiled("    minContains: 0\n"), (true, true, None, None));
        // 0..n (n>1) → optional + repeatable + max n
        assert_eq!(
            compiled("    minContains: 0\n    maxContains: 3\n"),
            (true, true, None, Some(3))
        );
        // 1..∞ → repeatable
        assert_eq!(compiled("    minContains: 1\n"), (false, true, None, None));
        // maxContains alone → lo defaults to 1 → repeatable + max
        assert_eq!(
            compiled("    maxContains: 5\n"),
            (false, true, None, Some(5))
        );
        // lo ≥ 2 → repeatable + min (+ max when bounded)
        assert_eq!(
            compiled("    minContains: 2\n"),
            (false, true, Some(2), None)
        );
        assert_eq!(
            compiled("    minContains: 2\n    maxContains: 4\n"),
            (false, true, Some(2), Some(4))
        );
    }

    #[test]
    fn occurrence_bounds_are_validated() {
        assert!(
            msg(body("sections:\n  - section: E\n    minContains: -1\n"))
                .contains("non-negative integer")
        );
        assert!(
            msg(body("sections:\n  - section: E\n    minContains: 1.5\n"))
                .contains("non-negative integer")
        );
        assert!(
            msg(body("sections:\n  - section: E\n    maxContains: 0\n"))
                .contains("maxContains must be at least 1")
        );
        assert!(
            msg(body(
                "sections:\n  - section: E\n    minContains: 3\n    maxContains: 1\n"
            ))
            .contains("minContains 3 is greater than maxContains 1")
        );
    }

    // Hoisted nesting: `sections` (+ order / additionalSections) directly on the node.
    #[test]
    fn hoisted_sections_compile_to_children() {
        let seq = body(
            "sections:\n  - section: Decision\n    order: strict\n    additionalSections: false\n    sections:\n      - section: Components\n      - section: Resolution\n",
        )
        .unwrap();
        let Spec::Section(s) = &seq.specs[0] else {
            panic!()
        };
        let children = s.opts.as_ref().unwrap().children.as_ref().unwrap();
        assert_eq!(children.opts.order, Order::Strict);
        assert!(!children.opts.allow_unknown);
        assert_eq!(children.specs.len(), 2);
    }

    #[test]
    fn content_leaves_compile_with_v2_cells_and_items() {
        let seq = body(
            "sections:\n  - section: Files\n    anchor: files\n    content:\n      table:\n        columns: [Location, Kind]\n        minRows: 1\n        extraColumns: error\n        cells:\n          Kind:\n            enum: [add, modify]\n  - section: Criteria\n    content:\n      list:\n        items: checkbox\n        minItems: 2\n  - section: Steps\n    content:\n      list:\n        items:\n          type: string\n          minLength: 5\n",
        )
        .unwrap();
        let Spec::Section(s) = &seq.specs[0] else {
            panic!()
        };
        let opts = s.opts.as_ref().unwrap();
        assert_eq!(opts.anchor.as_deref(), Some("files"));
        let Some(SectionContent::Single(leaf)) = &opts.content else {
            panic!()
        };
        let Some(crate::contract::LeafConfig::Table(t)) = &leaf.config else {
            panic!()
        };
        assert_eq!(t.columns, ["Location", "Kind"]);
        assert_eq!(t.min_rows, Some(1.0));
        assert_eq!(t.extra_columns, ExtraColumns::Error);
        assert_eq!(t.cells.len(), 1);

        let Spec::Section(s) = &seq.specs[1] else {
            panic!()
        };
        let Some(SectionContent::Single(leaf)) = &s.opts.as_ref().unwrap().content else {
            panic!()
        };
        let Some(crate::contract::LeafConfig::List(l)) = &leaf.config else {
            panic!()
        };
        assert!(matches!(l.every_item, Some(EveryItem::Checkbox)));
        assert_eq!(l.min_items, Some(2.0));

        let Spec::Section(s) = &seq.specs[2] else {
            panic!()
        };
        let Some(SectionContent::Single(leaf)) = &s.opts.as_ref().unwrap().content else {
            panic!()
        };
        let Some(crate::contract::LeafConfig::List(l)) = &leaf.config else {
            panic!()
        };
        assert!(matches!(l.every_item, Some(EveryItem::Schema(_))));
    }

    #[test]
    fn descriptions_are_stored_on_levels_nodes_and_leaves() {
        let seq = body(
            "description: the body\nsections:\n  - section: Summary\n    description: one paragraph\n    content:\n      list:\n        minItems: 1\n        description: the checklist\n  - gap: {}\n",
        )
        .unwrap();
        assert_eq!(seq.description.as_deref(), Some("the body"));
        let Spec::Section(s) = &seq.specs[0] else {
            panic!()
        };
        let opts = s.opts.as_ref().unwrap();
        assert_eq!(opts.description.as_deref(), Some("one paragraph"));
        let Some(SectionContent::Single(leaf)) = &opts.content else {
            panic!()
        };
        assert_eq!(leaf.description.as_deref(), Some("the checklist"));
        assert!(matches!(seq.specs[1], Spec::Gap(_)));
    }

    #[test]
    fn gap_rejects_description_like_the_ts_compiler() {
        let err = msg(body("sections:\n  - gap: {}\n    description: extras\n"));
        assert!(err.contains("description"), "got: {err}");
    }

    #[test]
    fn section_text_keys_become_node_rules() {
        let seq =
            body("sections:\n  - section: Summary\n    requires:\n      - pattern: outcome\n")
                .unwrap();
        let Spec::Section(s) = &seq.specs[0] else {
            panic!()
        };
        assert_eq!(s.opts.as_ref().unwrap().rules.len(), 1);
    }

    // v1 keys are migration-hint errors; v2 is closed at the node level.
    #[test]
    fn v1_keys_get_migration_hints() {
        assert_eq!(
            msg(body("sections:\n  - section: A\n    optional: true\n")),
            "body.sections[0]: 'optional' is the v1 spelling — v2 uses 'minContains: 0' (markdown-contract migrate rewrites v1 files)"
        );
        assert_eq!(
            msg(body("sections:\n  - section: A\n    repeatable: true\n")),
            "body.sections[0]: 'repeatable' is the v1 spelling — v2 uses 'minContains' / 'maxContains' (markdown-contract migrate rewrites v1 files)"
        );
        assert_eq!(
            msg(body(
                "sections:\n  - section: A\n    repeatable: true\n    min: 1\n"
            ))
            .split(" — ")
            .count(),
            2
        );
        assert_eq!(
            msg(body(
                "sections:\n  - section: A\n    children:\n      sections: []\n"
            )),
            "body.sections[0]: 'children' is the v1 spelling — v2 uses a hoisted 'sections' list on the node (markdown-contract migrate rewrites v1 files)"
        );
        assert_eq!(
            msg(body("allowUnknown: true\nsections: []\n")),
            "body: 'allowUnknown' is the v1 spelling — v2 uses 'additionalSections' (markdown-contract migrate rewrites v1 files)"
        );
        assert_eq!(
            msg(body(
                "sections:\n  - section: A\n    content:\n      list:\n        everyItem: checkbox\n"
            )),
            "body.sections[0].content.list: 'everyItem' is the v1 spelling — v2 uses 'items' (markdown-contract migrate rewrites v1 files)"
        );
    }

    #[test]
    fn unknown_keys_and_grammar_guards_reject() {
        assert_eq!(
            msg(body("sections:\n  - section: A\n    wibble: 1\n")),
            "body.sections[0]: unknown key 'wibble'"
        );
        assert_eq!(
            msg(body("sections:\n  - section: A\n    order: strict\n")),
            "body.sections[0]: 'order' requires a nested 'sections' list on the node"
        );
        // key collision among declared names
        assert!(
            body("sections:\n  - section: Files to touch\n  - section: Files To Touch\n").is_err()
        );
        // bad order keyword; missing sections list; unknown node
        assert!(body("order: alphabetical\nsections: []\n").is_err());
        assert!(body("order: none\n").is_err());
        assert!(body("sections:\n  - wibble: 1\n").is_err());
        assert_eq!(
            msg(body("sections:\n  - section: A\n    gap: {}\n")),
            "body.sections[0]: a body node needs exactly one of section / oneOf / anyOrder / gap (got section + gap)"
        );
    }

    // Each known key must have the type TS requires.
    #[test]
    fn leaf_and_gap_values_are_type_checked() {
        let leaf = |content: &str| {
            msg(body(&format!(
                "sections:\n  - section: A\n    content:\n      {content}\n"
            )))
        };
        assert_eq!(
            leaf("table: {columns: [A], minRows: two}"),
            "body.sections[0].content.table.minRows must be a number"
        );
        assert_eq!(
            leaf("table: {columns: [A], extraColumns: warn}"),
            "body.sections[0].content.table.extraColumns must be \"ignore\" or \"error\""
        );
        assert_eq!(
            leaf("list: {ordered: yes}"),
            "body.sections[0].content.list.ordered must be a boolean"
        );
        assert_eq!(
            leaf("list: {minItems: '3'}"),
            "body.sections[0].content.list.minItems must be a number"
        );
        assert_eq!(
            leaf("code: x"),
            "body.sections[0].content.code must be a mapping"
        );
        assert_eq!(
            leaf("code: {lang: 3}"),
            "body.sections[0].content.code.lang must be a string"
        );
        assert!(body("sections:\n  - section: A\n    content:\n      code:\n").is_ok());
        let gap = |g: &str| msg(body(&format!("sections:\n  - gap: {g}\n")));
        assert_eq!(gap("{min: x}"), "body.sections[0].gap.min must be a number");
        assert_eq!(
            gap("{least: 1}"),
            "body.sections[0].gap: unknown key 'least'"
        );
        assert_eq!(
            gap("3"),
            "body.sections[0].gap must be a mapping ({ min?, max? }) or empty"
        );
        assert_eq!(
            gap("{max: 1.5}"),
            "body.sections[0].gap.max must be a non-negative integer (got 1.5)"
        );
    }

    // A oneOf's text rules name the slot by its first name, as in TS.
    #[test]
    fn one_of_text_rules_are_labelled_by_the_first_name() {
        let r = body(
            "sections:\n  - oneOf: [Plan, Approach]\n    requires:\n      - pattern: x\n    forbids:\n      - pattern: x\n",
        );
        assert!(msg(r).contains("contradiction in Plan"));
    }

    fn group(members: &str) -> Result<SectionSeq, DeclarativeError> {
        body(&format!(
            "order: strict\nsections:\n  - section: A\n  - anyOrder:\n{members}  - section: Z\n"
        ))
    }

    #[test]
    fn any_order_compiles_its_members_and_description() {
        let seq = body(
            "sections:\n  - anyOrder:\n      - section: W1\n        aliases: [Wone]\n      - section: W2\n        minContains: 0\n        maxContains: 1\n    description: either order\n",
        )
        .unwrap();
        let Spec::AnyOrder(g) = &seq.specs[0] else {
            panic!("expected anyOrder")
        };
        let members: Vec<(&[String], bool)> = g
            .members
            .iter()
            .map(|m| (m.section.names.as_slice(), m.optional))
            .collect();
        assert_eq!(
            members,
            vec![
                (&["W1".to_string(), "Wone".to_string()][..], false),
                (&["W2".to_string()][..], true),
            ]
        );
        assert_eq!(g.description.as_deref(), Some("either order"));
    }

    #[test]
    fn any_order_members_are_section_nodes_that_occur_at_most_once() {
        assert_eq!(
            msg(body("sections:\n  - anyOrder: []\n")),
            "body.sections[0].anyOrder must be a non-empty list of section nodes"
        );
        assert_eq!(
            msg(group("      - oneOf: [W1]\n")),
            "body.sections[1].anyOrder[0]: an anyOrder member must be a section node (got oneOf)"
        );
        assert!(msg(group("      - gap: {}\n")).ends_with("(got gap)"));
        assert!(msg(group("      - anyOrder: [{section: W1}]\n")).ends_with("(got anyOrder)"));
        assert!(msg(group("      - W1\n")).contains("an anyOrder member must be a section node"));
        assert_eq!(
            msg(group("      - section: W1\n        maxContains: 2\n")),
            "body.sections[1].anyOrder[0]: an anyOrder member occurs at most once (minContains 0 or 1, maxContains 1)"
        );
        assert!(
            msg(group("      - section: W1\n        minContains: 2\n")).contains("at most once")
        );
        assert_eq!(
            msg(group("      - section: W1\n        wat: 1\n")),
            "body.sections[1].anyOrder[0]: unknown key 'wat'"
        );
        assert_eq!(
            msg(body(
                "sections:\n  - anyOrder: [{section: W1}]\n    order: strict\n"
            )),
            "body.sections[0]: unknown key 'order'"
        );
        // Each member is keyed at the level.
        assert!(
            body("sections:\n  - section: Risk list\n  - anyOrder: [{section: Risk List}]\n")
                .is_err()
        );
    }

    // `extraBlocks` on a section and a oneOf node; any value but ignore / error is refused.
    #[test]
    fn extra_blocks_compiles_on_section_and_one_of_nodes() {
        let extra = |yaml: &str| {
            let seq = body(yaml).unwrap();
            match &seq.specs[0] {
                Spec::Section(s) => s.opts.as_ref().unwrap().extra_blocks,
                Spec::OneOf(o) => o.opts.as_ref().unwrap().extra_blocks,
                _ => panic!("expected a section/oneOf slot"),
            }
        };
        assert_eq!(
            extra("sections:\n  - section: W\n    extraBlocks: error\n"),
            ExtraBlocks::Error
        );
        assert_eq!(
            extra("sections:\n  - oneOf: [W, V]\n    extraBlocks: ignore\n"),
            ExtraBlocks::Ignore
        );
        assert_eq!(
            msg(body("sections:\n  - section: W\n    extraBlocks: true\n")),
            "body.sections[0].extraBlocks must be \"ignore\" or \"error\""
        );
    }

    // `orNone` on list and table leaves: `true` is the word None; anything but true or a
    // non-empty list of words is refused.
    #[test]
    fn or_none_compiles_on_list_and_table_leaves() {
        let words = |leaf: &str| {
            let seq = body(&format!("sections:\n  - section: W\n    content:\n{leaf}")).unwrap();
            let Spec::Section(s) = &seq.specs[0] else {
                panic!("expected a section")
            };
            match &s.opts.as_ref().unwrap().content {
                Some(SectionContent::Single(leaf)) => leaf.or_none.clone(),
                _ => panic!("expected a single leaf"),
            }
        };
        assert_eq!(
            words("      list:\n        orNone: true\n"),
            Some(vec!["None".to_string()])
        );
        assert_eq!(
            words("      list:\n        orNone: [None, N/A]\n"),
            Some(vec!["None".to_string(), "N/A".to_string()])
        );
        assert_eq!(
            words("      table:\n        columns: [A]\n        orNone: true\n"),
            Some(vec!["None".to_string()])
        );
        assert_eq!(words("      list:\n        minItems: 1\n"), None);
        for bad in ["false", "None", "[]", "[1]"] {
            assert_eq!(
                msg(body(&format!(
                    "sections:\n  - section: W\n    content:\n      list:\n        orNone: {bad}\n"
                ))),
                "body.sections[0].content.list.orNone must be true or a non-empty list of words",
                "{bad}"
            );
        }
        for bad in ["['']", "[' . ']", "[None, '.']"] {
            assert_eq!(
                msg(body(&format!(
                    "sections:\n  - section: W\n    content:\n      list:\n        orNone: {bad}\n"
                ))),
                "body.sections[0].content.list.orNone words must not be empty, nor only spaces and a '.'",
                "{bad}"
            );
        }
    }

    // `label` on table, list and code leaves; anything but a non-empty string is refused,
    // and `maxWords` takes none.
    #[test]
    fn label_compiles_on_table_list_and_code_leaves() {
        let label_of = |leaf: &str| {
            let seq = body(&format!("sections:\n  - section: W\n    content:\n{leaf}")).unwrap();
            let Spec::Section(s) = &seq.specs[0] else {
                panic!("expected a section")
            };
            match &s.opts.as_ref().unwrap().content {
                Some(SectionContent::Single(leaf)) => leaf.label.clone(),
                Some(SectionContent::Anchored(entries)) => entries[0].1.label.clone(),
                None => panic!("expected content"),
            }
        };
        assert_eq!(
            label_of("      list:\n        label: Sources read\n"),
            Some("Sources read".to_string())
        );
        assert_eq!(
            label_of("      table:\n        columns: [A]\n        label: 'Options:'\n"),
            Some("Options:".to_string())
        );
        assert_eq!(
            label_of("      run:\n        code:\n          lang: sh\n          label: Run\n"),
            Some("Run".to_string())
        );
        assert_eq!(label_of("      list: {}\n"), None);
        for (leaf, bad) in [
            ("list", "''"),
            ("list", "3"),
            ("code", "' '"),
            ("code", "':'"),
            ("list", "' : '"),
        ] {
            assert_eq!(
                msg(body(&format!(
                    "sections:\n  - section: W\n    content:\n      {leaf}:\n        label: {bad}\n"
                ))),
                format!(
                    "body.sections[0].content.{leaf}.label must be a non-empty string, not only spaces and a ':'"
                ),
                "{bad}"
            );
        }
    }
}
