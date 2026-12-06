//! The redact entry: a deterministic filter that replaces secrets in text
//! and JSON before a log writer puts them on disk, and the JSONL writer with
//! that filter in front of it. The `./redact` entry of the TypeScript twin.
//!
//! The provider-key rule set is not in this crate yet: see
//! [`SecretRules`] and the crate README.

mod pattern;
mod redactor;
mod writer;

pub use pattern::{CATASTROPHIC_PROBLEM, redact_pattern_problem};
pub use redactor::{
    ExtraPattern, Redacted, RedactedJson, RedactedText, RedactionRange, Redactions, Redactor,
    RedactorError, RedactorOptions, SecretRules, SecretRulesError, create_redactor,
    merge_redactions,
};
pub use writer::append_redacted_jsonl;
