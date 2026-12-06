//! The readers the providers share, public so a custom provider can read a
//! harness the way the built-ins do.
//!
//! **Experimental**: these are the TypeScript package's internal modules made
//! public; their shapes follow the built-in providers' needs.

pub mod artifacts;
pub mod auth;
pub mod hooks;
pub mod manifest;
pub mod mcp;
pub mod redact;
pub mod sources;
