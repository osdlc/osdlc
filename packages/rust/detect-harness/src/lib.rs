//! Find the coding-agent harnesses on a machine and in a project, and read
//! what each has configured: plugins, skills, commands, agents, hooks, MCP
//! servers with their secrets redacted, permissions, instruction files and
//! offline sign-in evidence.
//!
//! The Rust twin of the TypeScript package `@osdlc/detect-harness`: the same
//! location table, the same readers and the same report, which serializes to
//! the same JSON. A shared conformance suite (`packages/conformance/detect-harness`)
//! holds both to it.
//!
//! ```no_run
//! use detect_harness::{DetectOptions, detect};
//!
//! let catalog = detect(&DetectOptions::default());
//! for report in &catalog.reports {
//!     println!("{}: {:?}", report.harness, report.status);
//! }
//! ```
//!
//! The crate only reads. It never writes a harness's files, and it runs a
//! program only with [`DetectOptions::allow_exec`].
//!
//! Module map:
//!   - [`detect`], [`select_providers`], [`parse_version`]: the entry point;
//!   - [`report`]: the catalog's types;
//!   - [`contract`]: the provider contract and [`ProviderContext`];
//!   - [`mod@locations`]: where each harness keeps its files, as data;
//!   - [`mod@current`]: which harness this process runs inside;
//!   - [`which`]: `PATH` lookup with the environment passed in;
//!   - [`harness_of_command`], [`process_record_path`]: which harness a running
//!     process is, and the file a harness keeps about one (experimental);
//!   - [`read`]: the readers the providers share, redaction included;
//!   - [`frontmatter`]: the lenient front matter reader;
//!   - [`model`]: read one plugin folder into a typed model (experimental).

#![forbid(unsafe_code)]

mod collate;
pub mod contract;
pub mod current;
mod detect;
pub mod frontmatter;
mod harnesses;
mod json;
pub mod locations;
pub mod model;
mod path;
mod platform;
mod process;
mod providers;
pub mod read;
pub mod report;
mod which;

pub use contract::{
    DetectOptions, DirEntry, HarnessProvider, JsonRead, ProviderContext, ProviderError,
    ProviderKind, ProviderResult, RunnerFactory, TextRead, WhichFn,
};
pub use current::{CurrentHarness, current, process_env};
pub use detect::{detect, parse_version, select_providers};
pub use harnesses::{
    BUILTIN_HARNESSES, BuiltinHarness, HARNESS_ALIASES, UnknownHarness, harness_id,
};
pub use json::Json;
pub use locations::*;
pub use platform::Platform;
pub use process::{harness_of_command, process_record_path};
pub use providers::{builtin_provider, builtin_providers};
pub use read::hooks::{codex_hook_hash, snake_event};
pub use read::redact::REDACTED;
pub use report::*;
pub use which::which;
