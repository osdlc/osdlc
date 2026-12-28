//! The redact entry: a deterministic filter that replaces secrets in text
//! and JSON before a log writer puts them on disk, and the JSONL writer with
//! that filter in front of it. The `./redact` entry of the TypeScript twin.
//!
//! It finds provider keys with betterleaks' rules, which the crate ships as
//! data; the crate README says how to give others.

mod pattern;
mod redactor;
mod secret_rules;
mod writer;

pub use pattern::{CATASTROPHIC_PROBLEM, redact_pattern_problem};
pub use redactor::{
    ExtraPattern, Redacted, RedactedJson, RedactedText, RedactionRange, Redactions, Redactor,
    RedactorError, RedactorOptions, SecretRules, SecretRulesError, create_redactor,
    merge_redactions,
};
pub use writer::append_redacted_jsonl;
