//! Put an interactive coding-agent session in front of a person, in the
//! terminal app, multiplexer or editor they already use. The Rust twin of
//! `@osdlc/agent-seat`.
//!
//! A [`Host`] is one place a session can open: a terminal tab, a tmux
//! session, a WezTerm pane, a VS Code terminal. A host fulfils the contract
//! in parts (open a session, run a command, send text, find, list, focus,
//! capture, close, interrupt, change the title, show progress, open a
//! workspace); a caller asks for the part it needs with [`require_part`] and gets a [`HostPartMissing`] when the
//! host lacks it, never a silent fallback to another host.
//!
//! A [`Harness`] is the agent CLI the session runs (claude, codex, ...).
//! Every host runs any harness through [`harness_argv`], so where a session
//! opens and which agent runs in it are independent choices.
//!
//! [`host_registry`] builds every built-in host. Hosts that remember panes
//! or read an IDE companion's registry keep their files under the caller's
//! runtime directory.
//!
//! - [`contract`]: the host contract, its parts and the request types.
//! - [`harness`]: harness argv, environment prefixes, the wrapper session.
//! - [`codex`]: codex's own session id, read from its rollout files.
//! - [`hosts`]: the built-in hosts, one module each, and their pure argv
//!   builders and parsers.
//! - [`open_workspace`]: the policy for opening an IDE workspace first.
//! - [`list_harness_processes`]: every harness process on the machine,
//!   whatever started it, and the pane each one runs in (experimental).
//!
//! # Example
//!
//! ```
//! use agent_seat::{CommandRequest, FindQuery, HostName, HostRegistryOptions, host_registry, part, require_part};
//!
//! let registry = host_registry(HostRegistryOptions::new(std::env::temp_dir()));
//! let tmux = registry.get(HostName::Tmux);
//! // tmux can capture a pane; the plain terminal cannot.
//! assert!(require_part::<part::Capture>(tmux).is_ok());
//! let err = require_part::<part::Capture>(registry.get(HostName::Terminal)).err().unwrap();
//! assert_eq!(err.to_string(), "host 'terminal' cannot read the recent screen text of a session");
//! # let _ = (CommandRequest::default(), FindQuery::at("."));
//! ```
#![forbid(unsafe_code)]

pub mod codex;
pub mod contract;
pub mod harness;
pub mod hosts;
pub mod open_workspace;
mod processes;
mod util;

use std::path::PathBuf;

pub use codex::{
    SessionIdWait, codex_sessions_dir, find_codex_session_id, parse_rollout_meta,
    walk_rollout_files,
};
pub use contract::*;
pub use harness::{
    CLAUDE_HOOK_EVENTS, ClaudeHookSpec, ClaudeSessionFlags, InvalidHarness, claude_hook_settings,
    claude_resume_argv, claude_session_argv, command_argv, command_line, env_prefix_line,
    harness_argv, harness_available, harness_native_send, harness_or_null, has_interactive_argv,
    validate_harness, with_env, wrapper_session,
};
pub use hosts::jetbrains::{JETBRAINS_PROTOCOL, JetbrainsSettings};
pub use hosts::registry::{HostStateOptions, host_registry_dir};
pub use open_workspace::ensure_workspace;
pub use osdlc_agent_call::{ClaudeLaunchFlags, ModelChoice};
pub use processes::{
    HarnessProcessListing, ListHarnessProcessesOptions, ReadPath, list_harness_processes,
};
pub use util::{on_path, pid_alive, session_id_slug};

use hosts::cmux::{CmuxOptions, make_cmux_host};
use hosts::herdr::{HerdrOptions, make_herdr_host};
use hosts::herdr_app::{HerdrAppOptions, make_herdr_app_host};
use hosts::jetbrains::{JetbrainsOptions, make_jetbrains_host};
use hosts::orca::{OrcaOptions, make_orca_host};
use hosts::otty::{OttyOptions, make_otty_host};
use hosts::terminal::terminal_host;
use hosts::tmux::{TmuxOptions, make_tmux_host};
use hosts::vscode::{VscodeOptions, make_vscode_host};
use hosts::wezterm::{WeztermOptions, make_wezterm_host};
use hosts::window::window_host;

/// What [`host_registry`] needs.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HostRegistryOptions {
    /// The caller's runtime directory. Hosts that keep state use
    /// `<runtime_dir>/hosts/<name>`; the VS Code and JetBrains companions
    /// register there too, so they must be given the same directory.
    pub runtime_dir: PathBuf,
    /// Lets Orca register this repository when it does not know the worktree.
    pub repo_root: Option<String>,
    /// Which JetBrains IDEs may host a session; none means any.
    pub jetbrains: JetbrainsSettings,
}

impl HostRegistryOptions {
    /// Options with `runtime_dir` and nothing else.
    pub fn new(runtime_dir: impl Into<PathBuf>) -> Self {
        Self {
            runtime_dir: runtime_dir.into(),
            ..Self::default()
        }
    }
}

/// Every host, by name, in [`HOST_NAMES`] order.
pub struct HostRegistry {
    hosts: Vec<Box<dyn Host>>,
}

impl HostRegistry {
    /// A registry of the hosts `make` builds, one per name. A consumer that
    /// wants a fake builds its own this way.
    pub fn new(mut make: impl FnMut(HostName) -> Box<dyn Host>) -> Self {
        Self {
            hosts: HOST_NAMES.into_iter().map(&mut make).collect(),
        }
    }

    /// The host named `name`.
    pub fn get(&self, name: HostName) -> &dyn Host {
        let at = HOST_NAMES
            .iter()
            .position(|n| *n == name)
            .unwrap_or_default();
        &*self.hosts[at]
    }

    /// Every host with its name, in [`HOST_NAMES`] order.
    pub fn iter(&self) -> impl Iterator<Item = (HostName, &dyn Host)> {
        HOST_NAMES
            .into_iter()
            .zip(self.hosts.iter().map(|h| &**h as &dyn Host))
    }
}

/// Every built-in host, by name. Each one is a wrapper: it opens a terminal
/// or workspace and runs whichever harness the request names, so none
/// hardcodes an agent CLI.
pub fn host_registry(opts: HostRegistryOptions) -> HostRegistry {
    let state = HostStateOptions::runtime(&opts.runtime_dir);
    HostRegistry::new(|name| -> Box<dyn Host> {
        match name {
            HostName::Terminal => Box::new(terminal_host()),
            HostName::Orca => Box::new(make_orca_host(OrcaOptions {
                repo_root: opts.repo_root.clone(),
                state: state.clone(),
                ..OrcaOptions::default()
            })),
            HostName::Cmux => Box::new(make_cmux_host(CmuxOptions::default())),
            HostName::Tmux => Box::new(make_tmux_host(TmuxOptions::default())),
            HostName::Herdr => Box::new(make_herdr_host(HerdrOptions {
                state: state.clone(),
                ..HerdrOptions::default()
            })),
            HostName::HerdrApp => Box::new(make_herdr_app_host(HerdrAppOptions::default())),
            HostName::Otty => Box::new(make_otty_host(OttyOptions::default())),
            HostName::Wezterm => Box::new(make_wezterm_host(WeztermOptions {
                state: state.clone(),
                ..WeztermOptions::default()
            })),
            HostName::Vscode => Box::new(make_vscode_host(VscodeOptions {
                state: state.clone(),
                ..VscodeOptions::default()
            })),
            HostName::Jetbrains => Box::new(make_jetbrains_host(JetbrainsOptions {
                state: state.clone(),
                settings: opts.jetbrains.clone(),
                ..JetbrainsOptions::default()
            })),
            HostName::Window => Box::new(window_host()),
        }
    })
}
