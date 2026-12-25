//! Rust mirror of the pure, browser-safe core of `@osdlc/agent-router`
//! (`packages/ts/agent-router`), so a Rust host resolves the same references and
//! profiles as a TypeScript one.
//!
//! The TypeScript package is the reference. The conformance suite
//! (`packages/conformance/agent-router/`) holds the cases both implementations
//! run: a case is `{ name, input, expect }` and the Rust result must equal
//! `expect`.
//!
//! Not mirrored: the author rule, the `config` subpath, the models.dev mapping, the built-in
//! catalogue, the zod schemas and a few helpers; see the README.
//!
//! The tier and trait sets are the single enums [`Tier`] and [`Trait`]. Adding one
//! touches several places in step; the README's "Adding a trait or tier" lists them.

pub mod binding;
pub mod catalogue;
pub mod chains;
pub mod choose;
pub mod classify;
pub mod context;
pub mod effort;
pub mod profile;
pub mod reference;
pub mod resolve;
pub mod routing;
pub mod validity;
pub mod wildcard;

pub use catalogue::{
    Catalogue, CatalogueLayer, CatalogueProblem, CatalogueQuery, LayerOptions, MappingPolicy,
    layer_catalogue, query_catalogue,
};
pub use reference::{Ref, RefParseError, RefParseErrorKind, Tier, Trait, format_ref, parse_ref};
