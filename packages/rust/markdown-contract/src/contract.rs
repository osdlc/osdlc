//! The contract model + builder API — programmatic construction of the
//! body grammar the structure plane matches, mirroring the TS `section()` / `optional()`
//! / `oneOf()` / `gap()` / `sections()` combinators.
//!
//! This is also the **programmatic rule seam**: the [`Rule`] (node-scoped) and
//! [`DocRule`] (doc-scoped) traits mirror the TS `rule` / `docRule` escapes and are
//! invoked during validation — node rules per declared, present section, doc rules over
//! the whole projected tree.
//!
//! Content-plane data rides here too: [`Contract::frontmatter`] carries the compiled
//! [`Schema`] the frontmatter plane runs, and [`LeafSpec::config`] carries the typed
//! [`LeafConfig`] (columns / minRows / cells / everyItem / lang / maxWords) the content
//! plane interprets. The structure plane still reads only `LeafSpec::kind` (the
//! kind-gate); the data checks live in [`crate::content`].

use crate::finding::Finding;
use crate::registry::Ctx;
use crate::schema::Schema;
use crate::tree::{BlockKind, DocTree, SectionNode};

// ── Rules: the programmatic escape (mirrors TS `rule` / `docRule`) ──────────────────

/// A node-scoped named rule, run against each declared, present section that carries it.
pub trait Rule {
    /// The rule's id, used in the findings it makes.
    fn id(&self) -> &str;
    /// Check one section and return its findings.
    fn run(&self, node: &SectionNode, ctx: &Ctx) -> Vec<Finding>;
}

/// A doc-scoped named rule, run once over the whole projected tree.
pub trait DocRule {
    /// The rule's id, used in the findings it makes.
    fn id(&self) -> &str;
    /// Check the whole document and return its findings.
    fn run(&self, tree: &DocTree, ctx: &Ctx) -> Vec<Finding>;
}

struct FnRule<F> {
    id: String,
    f: F,
}

impl<F> Rule for FnRule<F>
where
    F: Fn(&SectionNode, &Ctx) -> Vec<Finding>,
{
    fn id(&self) -> &str {
        &self.id
    }
    fn run(&self, node: &SectionNode, ctx: &Ctx) -> Vec<Finding> {
        (self.f)(node, ctx)
    }
}

struct FnDocRule<F> {
    id: String,
    f: F,
}

impl<F> DocRule for FnDocRule<F>
where
    F: Fn(&DocTree, &Ctx) -> Vec<Finding>,
{
    fn id(&self) -> &str {
        &self.id
    }
    fn run(&self, tree: &DocTree, ctx: &Ctx) -> Vec<Finding> {
        (self.f)(tree, ctx)
    }
}

/// A per-node named rule from a closure — the TS `rule(id, fn)`.
pub fn rule<F>(id: impl Into<String>, f: F) -> Box<dyn Rule>
where
    F: Fn(&SectionNode, &Ctx) -> Vec<Finding> + 'static,
{
    Box::new(FnRule { id: id.into(), f })
}

/// A doc-scoped named rule from a closure — the TS `docRule(id, fn)`.
pub fn doc_rule<F>(id: impl Into<String>, f: F) -> Box<dyn DocRule>
where
    F: Fn(&DocTree, &Ctx) -> Vec<Finding> + 'static,
{
    Box::new(FnDocRule { id: id.into(), f })
}

// ── Leaves & section options ─────────────────────────────────────────────────────────

/// Whether undeclared table columns are tolerated or reported (`content/table/column-extra`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ExtraColumns {
    /// Extra columns are allowed.
    #[default]
    Ignore,
    /// Extra columns give a finding.
    Error,
}

/// Whether blocks of a section that no content leaf reads are allowed or reported
/// (`structure/extra-block`), the TS `extraBlocks`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ExtraBlocks {
    /// Extra blocks are allowed.
    #[default]
    Ignore,
    /// Each extra block gives a finding.
    Error,
}

/// A `table(...)` leaf's content config — the TS `TableConfig`.
#[derive(Debug, Clone, Default)]
pub struct TableConfig {
    /// the column headings the table must have (their order is not checked)
    pub columns: Vec<String>,
    /// parsed for parity with TS and unused; a table is bound to an anchor by its
    /// [`SectionContent::Anchored`] key, or to a label by [`LeafSpec::label`]
    pub anchor: Option<String>,
    /// the fewest body rows allowed
    pub min_rows: Option<f64>,
    /// per-column typed cells, in declaration order
    pub cells: Vec<(String, Schema)>,
    /// what to do with columns the contract does not name
    pub extra_columns: ExtraColumns,
}

/// A list leaf's per-item check — the checkbox gate, or a schema over each item's text.
#[derive(Debug, Clone)]
pub enum EveryItem {
    /// every item must be a task-list checkbox
    Checkbox,
    /// every item's text must satisfy the schema
    Schema(Schema),
}

/// A `list(...)` leaf's content config, the TS `ListConfig`.
#[derive(Debug, Clone, Default)]
pub struct ListConfig {
    /// parsed for parity with TS and unused: neither engine checks it
    pub ordered: Option<bool>,
    /// the check applied to each item
    pub every_item: Option<EveryItem>,
    /// the fewest items allowed
    pub min_items: Option<f64>,
}

/// A `code(...)` leaf's content config — the TS `CodeConfig`.
#[derive(Debug, Clone, Default)]
pub struct CodeConfig {
    /// the required code-fence language
    pub lang: Option<String>,
}

/// The content checks a leaf carries: what the TS builders put on `LeafSpec.config`,
/// with cell and item schemas compiled.
#[derive(Debug, Clone)]
#[allow(missing_docs)]
pub enum LeafConfig {
    Table(TableConfig),
    List(ListConfig),
    Code(CodeConfig),
    /// The most words a paragraph in the section may have, the TS `maxWords(n)`.
    MaxWords(f64),
}

/// A content leaf: the structural kind-gate (checked by the structure plane) plus the
/// typed `config` the content plane interprets.
#[derive(Debug, Clone)]
pub struct LeafSpec {
    /// the block kind that fills the leaf
    pub kind: BlockKind,
    /// the leaf's content config; `None` = kind-gate only (no data checks)
    pub config: Option<LeafConfig>,
    /// the leaf's `description:`, carried for `Finding.hint`
    pub description: Option<String>,
    /// the TS `label` option (YAML `label:`). Without a label the leaf reads the block with
    /// its record key's `^anchor`, or, as a single leaf, the section's first block of a leaf
    /// kind. With one it reads the first block of a leaf kind after the section's first
    /// paragraph that starts with this text, such as `Sources read` for a paragraph
    /// `Sources read:`; the label paragraph of another leaf in the same record ends that
    /// search. Text and label are compared trimmed, without one trailing `:`, trimmed again,
    /// ignoring case. When the paragraph goes on after the label's `:` (`Searches: None.`),
    /// the leaf reads the rest (`None.`) as a paragraph at the label paragraph's line only
    /// when it accepts a paragraph there: a paragraph leaf always does, and a list or table
    /// leaf when its [`LeafSpec::or_none`] accepts the rest. Otherwise the leaf reads the next
    /// block as above.
    pub label: Option<String>,
    /// words a paragraph may say in place of a list or table, the TS `orNone` (YAML
    /// `orNone: true` is `["None"]`, and YAML takes it on list and table leaves only). When
    /// the block the leaf reads is a paragraph whose text, trimmed, without one trailing `.`,
    /// trimmed again, equals one of the words read the same way, ignoring case, the leaf is
    /// satisfied with no `structure/block-kind` and no data checks. [`LeafSpec::or_none`]
    /// and the YAML loader refuse an empty list and a word that is empty once read so.
    pub or_none: Option<Vec<String>>,
}

impl LeafSpec {
    /// A leaf of the given kind with no content checks.
    pub fn new(kind: BlockKind) -> Self {
        Self {
            kind,
            config: None,
            description: None,
            label: None,
            or_none: None,
        }
    }

    /// A leaf of the given kind with content checks.
    fn with_config(kind: BlockKind, config: LeafConfig) -> Self {
        Self {
            config: Some(config),
            ..Self::new(kind)
        }
    }

    /// This leaf, reading the block after the paragraph that starts with `label` (see
    /// [`LeafSpec::label`]).
    ///
    /// # Panics
    ///
    /// When `label` is empty once trimmed and its trailing `:` removed, so it matches no
    /// paragraph (`contract/leaf-label`), as the TS builders throw `ContractBuildError`.
    pub fn labelled(mut self, label: impl Into<String>) -> Self {
        let label = label.into();
        assert!(
            !crate::slots::select_key(&label, ':').is_empty(),
            "contract/leaf-label: leaf label \u{2018}{label}\u{2019} is empty once trimmed and its trailing \u{2018}:\u{2019} removed, so it matches no paragraph"
        );
        self.label = Some(label);
        self
    }

    /// This leaf, accepting a paragraph that says one of `words` in place of its list or
    /// table (see [`LeafSpec::or_none`]).
    ///
    /// # Panics
    ///
    /// When `words` is empty, or a word is empty once trimmed and its trailing `.` removed,
    /// so it matches an empty paragraph (`contract/leaf-or-none`), as the TS builders throw
    /// `ContractBuildError`.
    pub fn or_none<I, S>(mut self, words: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        let words: Vec<String> = words.into_iter().map(Into::into).collect();
        assert!(
            !words.is_empty(),
            "contract/leaf-or-none: orNone needs at least one word"
        );
        if let Some(blank) = words
            .iter()
            .find(|w| crate::slots::select_key(w, '.').is_empty())
        {
            panic!(
                "contract/leaf-or-none: orNone word \u{2018}{blank}\u{2019} is empty once trimmed and its trailing \u{2018}.\u{2019} removed, so it matches an empty paragraph"
            );
        }
        self.or_none = Some(words);
        self
    }

    /// A table leaf with no data checks (kind-gate only).
    pub fn table() -> Self {
        Self::new(BlockKind::Table)
    }

    /// A table leaf with content checks — the TS `table({...})`.
    pub fn table_with(config: TableConfig) -> Self {
        Self::with_config(BlockKind::Table, LeafConfig::Table(config))
    }

    /// A list leaf with no data checks (kind-gate only).
    pub fn list() -> Self {
        Self::new(BlockKind::List)
    }

    /// A list leaf with content checks — the TS `list({...})`.
    pub fn list_with(config: ListConfig) -> Self {
        Self::with_config(BlockKind::List, LeafConfig::List(config))
    }

    /// A code leaf with no data checks (kind-gate only).
    pub fn code() -> Self {
        Self::new(BlockKind::Code)
    }

    /// A code leaf pinned to a language — the TS `code({ lang })`.
    pub fn code_with(config: CodeConfig) -> Self {
        Self::with_config(BlockKind::Code, LeafConfig::Code(config))
    }

    /// A paragraph leaf (kind-gate only).
    pub fn paragraph() -> Self {
        Self::new(BlockKind::Paragraph)
    }

    /// A paragraph leaf bounding word count — the TS `maxWords(n)`.
    pub fn max_words(n: f64) -> Self {
        Self::with_config(BlockKind::Paragraph, LeafConfig::MaxWords(n))
    }
}

/// A section's content declaration: a single leaf, or named leaves, each bound to the block
/// with its name's `^anchor`, or, for a leaf with a [`LeafSpec::label`], to the block after
/// its label.
pub enum SectionContent {
    /// one leaf for the section
    Single(LeafSpec),
    /// `(name, leaf)` pairs, in declaration order; the name is the anchor of a leaf with no
    /// label
    Anchored(Vec<(String, LeafSpec)>),
}

/// Per-section options — the TS `SectionOpts`.
#[derive(Default)]
pub struct SectionOpts {
    /// whether the section may be absent
    pub optional: bool,
    /// what the section's blocks must be
    pub content: Option<SectionContent>,
    /// whether a block no content leaf reads gives `structure/extra-block`. A leaf's label
    /// paragraph counts as read. HTML, thematic breaks and footnote definitions never count.
    /// With no content, every other block is extra.
    pub extra_blocks: ExtraBlocks,
    /// nested subsequence (recursion)
    pub children: Option<SectionSeq>,
    /// node-local named rules
    pub rules: Vec<Box<dyn Rule>>,
    /// require a `^block-id`, e.g. `"summary"`
    pub anchor: Option<String>,
    /// repeatable slot: the declared heading may recur as peers at one level
    pub repeatable: bool,
    /// minimum occurrence count for a repeatable slot (below → `structure/repeat-count`)
    pub min: Option<usize>,
    /// maximum occurrence count for a repeatable slot (above → `structure/repeat-count`)
    pub max: Option<usize>,
    /// the node's `description:`, carried for `Finding.hint`
    pub description: Option<String>,
}

// ── The level grammar ─────────────────────────────────────────────────────────────────

/// `order` and `allow_unknown` are independent knobs over a level's content model.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Order {
    /// headings may come in any order
    None,
    /// declared headings that are present keep their declared order
    RecognizedRelative,
    /// declared headings come in exactly the declared order
    Strict,
}

/// A level's options; defaults mirror the TS engine (`order: "none"`, `allowUnknown: true`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LevelOpts {
    /// how declared sections are ordered
    pub order: Order,
    /// whether sections the contract does not declare are allowed
    pub allow_unknown: bool,
}

impl Default for LevelOpts {
    fn default() -> Self {
        Self {
            order: Order::None,
            allow_unknown: true,
        }
    }
}

/// A declared section slot: the heading and its aliases, plus options.
pub struct SectionSpec {
    /// the heading first, then its aliases; a document may use exactly one of them
    pub names: Vec<String>,
    #[allow(missing_docs)]
    pub opts: Option<SectionOpts>,
}

/// A `oneOf` slot: exactly one of several headings must appear.
pub struct OneOfSpec {
    /// the headings, one of which must appear
    pub names: Vec<String>,
    #[allow(missing_docs)]
    pub opts: Option<SectionOpts>,
}

/// A member of an [`AnyOrderSpec`]: a section that appears at most once.
pub struct AnyOrderMember {
    /// the member's heading, aliases and options; never repeatable
    pub section: SectionSpec,
    /// whether the member may be absent
    pub optional: bool,
}

/// An `anyOrder` group: sections that fill one position of the level in any order
/// relative to each other, each at most once.
pub struct AnyOrderSpec {
    /// the members, in declared order
    pub members: Vec<AnyOrderMember>,
    /// the group's `description:`, the hint for a finding about a member that has none
    pub description: Option<String>,
}

/// Options for [`any_order_with`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AnyOrderOpts {
    /// the hint for a finding about a member that has no `description` of its own
    pub description: Option<String>,
}

/// A `gap()` window admitting unknown sections, optionally bounded.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GapSpec {
    /// the fewest unknown sections admitted
    pub min: Option<usize>,
    /// the most unknown sections admitted
    pub max: Option<usize>,
}

/// One element of a level's ordered content model — the output of the builder functions.
pub enum Spec {
    /// a declared section
    Section(SectionSpec),
    /// a slot that may be absent
    Optional(Box<Spec>),
    /// one slot with several accepted spellings
    OneOf(OneOfSpec),
    /// sections that fill one position in any order, each at most once
    AnyOrder(AnyOrderSpec),
    /// a window for unknown sections
    Gap(GapSpec),
}

impl Spec {
    /// The spec inside any `optional(...)` wrappers, and whether there was one.
    pub(crate) fn unwrap_optional(&self) -> (&Spec, bool) {
        match self {
            Spec::Optional(inner) => (inner.unwrap_optional().0, true),
            other => (other, false),
        }
    }
}

/// The body grammar of one level — the output of [`sections`].
#[derive(Default)]
pub struct SectionSeq {
    /// the level's order and unknown-section options
    pub opts: LevelOpts,
    /// the level's slots, in declaration order
    pub specs: Vec<Spec>,
    /// the level's `description:`; only the body root has one, since a nested level's
    /// description is its section node's
    pub description: Option<String>,
}

// ── Builders (mirror the TS combinators) ─────────────────────────────────────────────

/// A required section with a single exact heading — `section("Overview")`.
pub fn section(name: impl Into<String>) -> Spec {
    Spec::Section(SectionSpec {
        names: vec![name.into()],
        opts: None,
    })
}

/// A section with options — `section("Summary", { anchor: "summary", … })`.
pub fn section_with(name: impl Into<String>, opts: SectionOpts) -> Spec {
    Spec::Section(SectionSpec {
        names: vec![name.into()],
        opts: Some(opts),
    })
}

/// One required slot with several interchangeable spellings — `oneOf([...])`.
pub fn one_of<I, S>(names: I) -> Spec
where
    I: IntoIterator<Item = S>,
    S: Into<String>,
{
    Spec::OneOf(OneOfSpec {
        names: names.into_iter().map(Into::into).collect(),
        opts: None,
    })
}

/// A `oneOf` slot with options.
pub fn one_of_with<I, S>(names: I, opts: SectionOpts) -> Spec
where
    I: IntoIterator<Item = S>,
    S: Into<String>,
{
    Spec::OneOf(OneOfSpec {
        names: names.into_iter().map(Into::into).collect(),
        opts: Some(opts),
    })
}

/// Sections that fill one position of the level in any order relative to each other, each
/// at most once — `anyOrder([...])`. A member is `section(..)` / `section_with(..)`
/// (required) or `optional(section(..))` (may be absent). Under `Order::Strict` and
/// `Order::RecognizedRelative` the group as a whole keeps its declared place. A member
/// that appears twice is `structure/duplicate-section`. `optional(any_order(..))` makes
/// every member optional.
///
/// # Panics
///
/// When there is no member, when a member is not a section or an optional section, or
/// when a member is repeatable (`contract/any-order-member`), as the TS `anyOrder()`
/// throws `ContractBuildError`.
pub fn any_order(members: Vec<Spec>) -> Spec {
    any_order_with(members, AnyOrderOpts::default())
}

/// An [`any_order`] group with options.
///
/// # Panics
///
/// As [`any_order`].
pub fn any_order_with(members: Vec<Spec>, opts: AnyOrderOpts) -> Spec {
    assert!(
        !members.is_empty(),
        "contract/any-order-member: anyOrder() needs at least one member"
    );
    let members = members.into_iter().map(any_order_member).collect();
    Spec::AnyOrder(AnyOrderSpec {
        members,
        description: opts.description,
    })
}

/// One `any_order` member from its spec; panics as [`any_order`] says.
fn any_order_member(spec: Spec) -> AnyOrderMember {
    let (mut spec, mut optional) = (spec, false);
    while let Spec::Optional(inner) = spec {
        spec = *inner;
        optional = true;
    }
    let section = match spec {
        Spec::Section(s) => s,
        Spec::Optional(_) => unreachable!("the loop above unwraps every optional"),
        Spec::OneOf(_) => panic!("{}", member_kind_message("oneOf")),
        Spec::AnyOrder(_) => panic!("{}", member_kind_message("anyOrder")),
        Spec::Gap(_) => panic!("{}", member_kind_message("gap")),
    };
    if section.opts.as_ref().is_some_and(|o| o.repeatable) {
        panic!(
            "contract/any-order-member: anyOrder() member \u{2018}{}\u{2019} is repeatable; each member of an anyOrder group appears at most once",
            section.names.first().map_or("", String::as_str)
        );
    }
    AnyOrderMember { section, optional }
}

fn member_kind_message(kind: &str) -> String {
    format!(
        "contract/any-order-member: anyOrder() takes section(..) and optional(section(..)) as members; got {kind}"
    )
}

/// Mark a spec optional — `optional(section("Appendix"))`.
pub fn optional(spec: Spec) -> Spec {
    Spec::Optional(Box::new(spec))
}

/// An unbounded gap window admitting unknown sections.
pub fn gap() -> Spec {
    Spec::Gap(GapSpec::default())
}

/// A bounded gap window — `gap({ min, max })`.
pub fn gap_bounds(min: Option<usize>, max: Option<usize>) -> Spec {
    Spec::Gap(GapSpec { min, max })
}

/// A level's ordered content model — `sections(opts, [ … ])`.
pub fn sections(opts: LevelOpts, specs: Vec<Spec>) -> SectionSeq {
    SectionSeq {
        opts,
        specs,
        description: None,
    }
}

// ── The contract ──────────────────────────────────────────────────────────────────────

/// The frontmatter plane's compiled schema — an object [`Schema`] the plane runs over
/// the parsed frontmatter data (the TS contract's `frontmatter` Zod object).
#[derive(Debug, Clone)]
pub struct FrontmatterSpec {
    /// the object schema
    pub schema: Schema,
}

/// A compiled contract for one markdown class: frontmatter schema, body grammar, and
/// doc-scoped rules.
#[derive(Default)]
pub struct Contract {
    /// validated by the frontmatter plane (`frontmatter/*` findings)
    pub frontmatter: Option<FrontmatterSpec>,
    /// the heading grammar of the document body
    pub body: Option<SectionSeq>,
    /// cross-plane rules over the whole projected tree
    pub rules: Vec<Box<dyn DocRule>>,
    /// the contract root's `description:`, the `Finding.hint` of a finding with no
    /// nearer description in scope
    pub description: Option<String>,
}

impl Contract {
    /// An empty contract: no frontmatter schema, no body grammar and no rules.
    pub fn new() -> Self {
        Self::default()
    }

    /// Set the body grammar.
    pub fn body(mut self, body: SectionSeq) -> Self {
        self.body = Some(body);
        self
    }

    /// Attach a doc-scoped rule.
    pub fn doc_rule(mut self, rule: Box<dyn DocRule>) -> Self {
        self.rules.push(rule);
        self
    }

    /// Set the frontmatter schema.
    pub fn frontmatter(mut self, spec: FrontmatterSpec) -> Self {
        self.frontmatter = Some(spec);
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::finding::SourcePos;
    use crate::registry::{FindingSpec, Registry};

    // Contract first: the builder assembles the same shapes the TS combinators produce.
    #[test]
    fn builders_assemble_the_grammar() {
        let seq = sections(
            LevelOpts {
                order: Order::Strict,
                allow_unknown: false,
            },
            vec![
                section("Title"),
                one_of(["Goal", "Goal / Problem statement"]),
                gap_bounds(Some(1), Some(2)),
                optional(section("Appendix")),
            ],
        );
        assert_eq!(seq.specs.len(), 4);
        let Spec::Section(s) = &seq.specs[0] else {
            panic!("expected a section")
        };
        assert_eq!(s.names, vec!["Title"]);
        let Spec::OneOf(o) = &seq.specs[1] else {
            panic!("expected a oneOf")
        };
        assert_eq!(o.names.len(), 2);
        let Spec::Gap(g) = &seq.specs[2] else {
            panic!("expected a gap")
        };
        assert_eq!((g.min, g.max), (Some(1), Some(2)));
        let Spec::Optional(inner) = &seq.specs[3] else {
            panic!("expected optional")
        };
        assert!(matches!(**inner, Spec::Section(_)));
    }

    #[test]
    fn max_words_is_a_paragraph_kind_leaf() {
        // `maxWords(n)` gates on a paragraph; the bound itself is content-plane config.
        assert_eq!(LeafSpec::max_words(120.0).kind, BlockKind::Paragraph);
        assert_eq!(LeafSpec::table().kind, BlockKind::Table);
    }

    #[test]
    fn a_closure_rule_runs_against_a_node_and_mints_via_ctx() {
        let r = rule("summary/mentions-outcome", |node, ctx| {
            vec![
                ctx.finding(
                    FindingSpec::new(
                        "summary/mentions-outcome",
                        "Summary must mention the outcome",
                    )
                    .pos(node.pos),
                ),
            ]
        });
        let registry = Registry::default();
        let ctx = Ctx::new("doc.md", &registry);
        let node = SectionNode::new("Summary", 2, SourcePos::at(1, 1));
        let out = r.run(&node, &ctx);
        assert_eq!(r.id(), "summary/mentions-outcome");
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].path, "doc.md");
        assert_eq!(out[0].pos, Some(SourcePos::at(1, 1)));
    }

    #[test]
    fn default_level_opts_match_the_ts_defaults() {
        let opts = LevelOpts::default();
        assert_eq!(opts.order, Order::None);
        assert!(opts.allow_unknown);
    }

    #[test]
    fn any_order_holds_its_members_as_sections() {
        let Spec::AnyOrder(g) = any_order_with(
            vec![section("Risks"), optional(section("Costs"))],
            AnyOrderOpts {
                description: Some("either order".into()),
            },
        ) else {
            panic!("expected anyOrder")
        };
        let members: Vec<(&str, bool)> = g
            .members
            .iter()
            .map(|m| (m.section.names[0].as_str(), m.optional))
            .collect();
        assert_eq!(members, vec![("Risks", false), ("Costs", true)]);
        assert_eq!(g.description.as_deref(), Some("either order"));
    }

    #[test]
    #[should_panic(expected = "contract/any-order-member")]
    fn any_order_rejects_a_one_of_member() {
        any_order(vec![one_of(["A", "B"])]);
    }

    #[test]
    #[should_panic(expected = "contract/any-order-member")]
    fn any_order_rejects_a_nested_group() {
        any_order(vec![optional(any_order(vec![section("A")]))]);
    }

    #[test]
    #[should_panic(expected = "contract/any-order-member")]
    fn any_order_rejects_a_gap_member() {
        any_order(vec![gap()]);
    }

    #[test]
    #[should_panic(expected = "contract/any-order-member")]
    fn any_order_rejects_a_repeatable_member() {
        any_order(vec![section_with(
            "A",
            SectionOpts {
                repeatable: true,
                ..Default::default()
            },
        )]);
    }

    #[test]
    fn or_none_and_label_sit_on_the_leaf() {
        let leaf = LeafSpec::list()
            .labelled("Sources read")
            .or_none(["None", "N/A"]);
        assert_eq!(leaf.label.as_deref(), Some("Sources read"));
        assert_eq!(
            leaf.or_none,
            Some(vec!["None".to_string(), "N/A".to_string()])
        );
    }

    #[test]
    #[should_panic(expected = "contract/leaf-or-none")]
    fn or_none_rejects_an_empty_list() {
        let _ = LeafSpec::list().or_none(Vec::<String>::new());
    }

    #[test]
    #[should_panic(expected = "contract/leaf-or-none")]
    fn or_none_rejects_an_empty_word() {
        let _ = LeafSpec::list().or_none([""]);
    }

    #[test]
    #[should_panic(expected = "contract/leaf-or-none")]
    fn or_none_rejects_a_word_that_is_only_a_dot() {
        let _ = LeafSpec::table().or_none(["None", " . "]);
    }

    #[test]
    #[should_panic(expected = "contract/leaf-label")]
    fn labelled_rejects_a_label_that_is_only_a_colon() {
        let _ = LeafSpec::code().labelled(" : ");
    }

    #[test]
    #[should_panic(expected = "contract/leaf-label")]
    fn labelled_rejects_an_empty_label() {
        let _ = LeafSpec::max_words(5.0).labelled("");
    }

    #[test]
    #[should_panic(expected = "contract/any-order-member")]
    fn any_order_rejects_an_empty_group() {
        any_order(Vec::new());
    }
}
