//! Compiled facts about coding-agent harnesses, with a lookup.
//!
//! The Rust twin of [`@osdlc/harness-knowledge`](https://www.npmjs.com/package/@osdlc/harness-knowledge).
//! The crate ships the same compiled values as a JSON file: the binary a
//! harness runs as, the flags for its permission modes, the environment
//! variables that mark a process as inside it, where its config and skills
//! live, which instruction files it reads. Every value carries a `basis`, a
//! permalink to the statement that sets it.
//!
//! ```
//! use harness_knowledge::{LookupQuery, Strength, fact, load_knowledge, lookup};
//!
//! let query = LookupQuery::default().with_version("0.50.0");
//! let found = lookup(load_knowledge(), "codex", "skills/user-dirs", &query)
//!     .unwrap()
//!     .expect("the file states it");
//! assert_ne!(found.strength, Strength::Weak);
//! assert!(found.basis.starts_with("https://github.com/"));
//!
//! // The object value when it is at least moderate and not disputed.
//! let dirs = fact("codex", "skills/user-dirs", &LookupQuery::default()).unwrap();
//! assert!(dirs.unwrap()["dirs"].to_string().contains("~/.agents/skills"));
//! ```
//!
//! Both implementations run one conformance suite,
//! `packages/conformance/harness-knowledge/suite.json` in the repository.

#![forbid(unsafe_code)]
#![warn(missing_docs, clippy::missing_errors_doc, clippy::missing_panics_doc)]

mod harnesses;
mod knowledge;
mod lookup;
mod query;
pub mod versions;

pub use harnesses::{HARNESS_SLUGS, HarnessId, config_dir_env, credential_env, id_for, slug_for};
pub use knowledge::{
    Corpus, HarnessInfo, HarnessKind, KNOWLEDGE_JSON, Knowledge, KnowledgeValue, SCHEMA_JSON,
    Scope, Strength, SubjectInfo, load_knowledge,
};
pub use lookup::{Accept, AmbiguousValue, Found, LookupError, LookupQuery, lookup};
pub use query::fact;
pub use versions::Versioning;
