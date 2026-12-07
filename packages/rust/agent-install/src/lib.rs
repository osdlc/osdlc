//! Install a pinned coding-agent CLI (claude, codex or cursor) on Linux or
//! macOS: plan the steps with [`plan_install`], run them with [`run_plan`],
//! or do both with [`install_agent`].
//!
//! The Rust twin of the TypeScript `@osdlc/agent-install`. Both run one
//! conformance suite, `packages/conformance/agent-install/suite.json` in the
//! repository, so a plan, a step's line and the command's output are the
//! same from either.
//!
//! ```
//! use agent_install::{InstallOptions, describe_step, plan_install};
//!
//! let options = InstallOptions::new("cursor")
//!     .home("/h")
//!     .work_dir("/w")
//!     .platform("linux")
//!     .arch("x86_64");
//! let plan = plan_install(&options).unwrap();
//! let lines: Vec<String> = plan.steps.iter().map(describe_step).collect();
//! // Paths are joined with the host's separator; installs run on Unix.
//! if cfg!(unix) {
//!     assert_eq!(lines[3], format!(
//!         "+ check sha256 of /w/cursor-agent.tar.gz is {}",
//!         "170b77786cbf4c93064d64fff12b71a178b968730561c64afc2e8e752535442e",
//!     ));
//! }
//! ```
//!
//! With the `cli` feature (on by default), the `cli` module is the `agent-install`
//! command the crate's binary runs.

#![forbid(unsafe_code)]

#[cfg(feature = "cli")]
pub mod cli;
mod error;
mod harnesses;
mod install;
mod plan;

pub use error::{Error, ErrorKind, Result};
pub use harnesses::{
    CURSOR_CHECKSUMS, CursorChecksum, HARNESSES, Harness, InstallArch, InstallPlatform,
    cursor_checksum, is_harness,
};
pub use install::{InstallResult, RunOptions, RunnerFactory, install_agent, run_plan};
pub use plan::{InstallOptions, InstallPlan, InstallStep, describe_step, plan_install};
