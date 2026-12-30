//! The Rust engine for markdown-contract, the twin of the TypeScript package
//! `@osdlc/markdown-contract`. The conformance suite
//! `packages/conformance/markdown-contract/suite.json` pins the two to the same findings
//! for every YAML-expressible fixture: the same count, and the same ids, levels, lines,
//! sections and hints in order (`tests/conformance.rs`).
//!
//! [`validate()`] runs every check in one pass: the projection, the structure plane, the
//! content plane (frontmatter schema; table, list, code and `maxWords` leaves), the
//! text constraints and the document rules. Contracts come from the builders
//! ([`Contract`], [`section`], [`rule`] and the rest) or the YAML loader
//! ([`load_contract`]); [`run_corpus`] routes documents to contracts by glob.
//!
//! ```
//! use markdown_contract::{load_contract, validate};
//!
//! let contract = load_contract("\
//! mcVersion: 2
//! kind: contract
//! body:
//!   sections:
//!     - section: Context
//! ")?;
//! let findings = validate("## Notes\n", &contract, "note.md");
//! assert_eq!(findings[0].id, "structure/section-missing");
//! # Ok::<(), markdown_contract::DeclarativeError>(())
//! ```
//!
//! [`scaffold`] goes the other way: from a contract to a document to start from.
//!
//! The core takes strings and does no I/O, so it builds for `wasm32-unknown-unknown`.
//! Reading files lives behind the `native` feature (on by default; build with
//! `default-features = false` for wasm32).
//!
//! A text rule's `regex` and a frontmatter string's `pattern` use the `regex` crate's
//! dialect, not JavaScript's: no lookaround or backreferences, and `\w`, `\d` and `\b`
//! are Unicode-aware. The loader rejects a source the crate cannot compile. The README
//! lists the other differences from the TS package.
//!
//! [`select`] picks part of a note the way an Obsidian link fragment does
//! (`#Heading`, `#Parent#Child`, `#^block-id`), as a byte range or as text;
//! [`DocTree`] has the same as methods, and every [`SectionNode`] and
//! [`BlockNode`] carries its byte range in [`DocTree::body`].
//!
//! The tree has the TypeScript package's read helpers, as methods:
//! [`SectionNode::find_section`], [`SectionNode::sections_at`],
//! [`SectionNode::section_for_line`], [`SectionNode::section_spans`],
//! [`SectionNode::blocks_of_kind`], [`SectionNode::table_row_lines`],
//! [`DocTree::code_block_lines`], [`BlockNode::raw_table_row`] and
//! [`BlockNode::raw_table_rows`]. Findings have [`Finding::location`],
//! [`Finding::format`], [`filter_findings`], [`has_errors`], [`count_by_level`] and
//! [`ContractError`]; contracts have the presets [`LENIENT`], [`STRICT`],
//! [`lenient_body`], [`strict_body`], [`optional_section`] and
//! [`optional_section_with`].
//!
//! This file is a barrel only: it re-exports, it holds no logic.

mod camel;
mod content;
mod contract;
mod declarative;
mod dialect;
mod finding;
mod finding_view;
mod frontmatter;
mod js;
mod navigate;
mod parse;
mod presets;
mod registry;
mod runner;
mod scaffold;
mod schema;
mod slots;
mod structure;
mod table_source;
mod text_constraints;
mod text_match;
mod tree;
mod validate;

pub use contract::{
    AnyOrderMember, AnyOrderOpts, AnyOrderSpec, CodeConfig, Contract, DocRule, EveryItem,
    ExtraBlocks, ExtraColumns, FrontmatterSpec, GapSpec, LeafConfig, LeafSpec, LevelOpts,
    ListConfig, OneOfSpec, Order, Rule, SectionContent, SectionOpts, SectionSeq, SectionSpec, Spec,
    TableConfig, any_order, any_order_with, doc_rule, gap, gap_bounds, one_of, one_of_with,
    optional, rule, section, section_with, sections,
};
pub use declarative::{
    ContractResolver, DeclarativeError, compile_contract_object, load_config, load_contract,
};
#[cfg(feature = "native")]
pub use declarative::{load_config_file, load_contract_file};
pub use dialect::{VaultRef, VaultRefKind, extract_vault_refs};
pub use finding::{EditRange, Finding, FindingLevel, Fix, SourcePos, TextEdit};
pub use finding_view::{
    ContractError, FindingFilter, FindingStyle, LevelCounts, LocationOpts, count_by_level,
    filter_findings, has_errors,
};
/// Selecting part of a note the way an Obsidian link fragment does:
/// `#Heading`, `#Parent#Child` and `#^block-id`. This is
/// [`markdown_link::select`], re-exported.
///
/// It reads the body as lines, not through the [`DocTree`], which makes the
/// first H1 the document title. The same rules back
/// [`DocTree::section_by_heading_path`], [`DocTree::section_by_selector`] and
/// [`DocTree::block_range_by_id`].
///
/// ```
/// use markdown_contract::{parse_document, select};
///
/// let note = "---\ntitle: x\n---\n# Guide\n\n## Setup\n\nInstall it. ^install\n\n## Use\n";
/// let tree = parse_document(note);
///
/// let range = tree.section_by_heading_path(&["Guide", "Setup"]).unwrap();
/// assert_eq!(&tree.body[range], "## Setup\n\nInstall it. ^install");
/// assert_eq!(select::block(&tree.body, "install").as_deref(), Some("Install it."));
/// assert_eq!(
///     tree.block_by_id("install").unwrap().range(),
///     tree.root.sections[0].blocks[0].range()
/// );
/// ```
pub use markdown_link::select;
pub use navigate::{FindSectionOpts, SectionSpan};
pub use parse::{FrontmatterSplit, parse_document, split_frontmatter};
pub use presets::{
    LENIENT, STRICT, lenient_body, optional_section, optional_section_with, strict_body,
};
pub use registry::{Ctx, FindingSpec, Registry};
pub use runner::{
    CorpusConfig, CorpusRule, GlobError, RunOptions, RunOutcome, RunStats, run_corpus,
};
#[cfg(feature = "native")]
pub use runner::{NativeRunError, run_corpus_dir, walk_dir};
pub use scaffold::scaffold;
pub use schema::{ConstValue, Schema, StringFormat};
pub use table_source::{RawTableRows, TablePad};
pub use text_constraints::{TextRuleSpec, forbids, requires, text_rule};
pub use text_match::TextMatchSpec;
pub use tree::{BlockKind, BlockNode, DocTree, Frontmatter, ListItem, ListMarker, SectionNode};
pub use validate::{validate, validate_tree};
