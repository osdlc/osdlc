//! The current terminal: run the command right here, with inherited stdio,
//! and wait for it.
//!
//! An interactive process is the one thing that must not be captured: it
//! owns the TTY until the person leaves it. So this runs through the command
//! seam's streaming door ([`StreamRunner`]). The argv names a different
//! binary on every call, so the injected dependency is a runner factory, from
//! the binary to its runner.

use std::ffi::OsString;
use std::sync::Arc;

use command_seam::{RunOptions, SpawnStreamRunner, StreamRunner};

use crate::codex::SessionIdWait;
use crate::contract::*;
use crate::harness::{with_env, wrapper_session};
use crate::util::on_path;

/// Builds the stream runner for one binary.
pub type StreamRunnerFactory = Arc<dyn Fn(&str) -> Box<dyn StreamRunner> + Send + Sync>;

/// What [`make_terminal_host`] takes.
#[derive(Clone, Default)]
pub struct TerminalOptions {
    /// Replaces [`SpawnStreamRunner`] as the runner factory.
    pub stream_runner: Option<StreamRunnerFactory>,
}

/// The current-terminal host; see the module doc.
pub struct TerminalHost {
    opts: TerminalOptions,
}

/// The current-terminal host: runs the command here and waits for it. Needs
/// no binary or app, runs on every platform, and is always available.
pub fn make_terminal_host(opts: TerminalOptions) -> TerminalHost {
    TerminalHost { opts }
}

/// The production terminal host, with [`SpawnStreamRunner`].
pub fn terminal_host() -> TerminalHost {
    make_terminal_host(TerminalOptions::default())
}

impl Host for TerminalHost {
    fn name(&self) -> HostName {
        HostName::Terminal
    }
    fn platforms(&self) -> Platforms {
        Platforms::All
    }
    fn available(&self) -> bool {
        true
    }
    fn session_part(&self) -> Option<&dyn SessionPart> {
        Some(self)
    }
    fn terminal_part(&self) -> Option<&dyn TerminalPart> {
        Some(self)
    }
}

impl TerminalPart for TerminalHost {
    fn terminal(&self, req: &CommandRequest) -> Result<i32, HostError> {
        // The session id goes in the child's environment, not an `env`
        // prefix, so without `req.env` the PATH check names the command.
        // `req.env` stays in the argv and wins over it.
        let empty = || HostError::new(HostErrorKind::EmptyArgv, "empty argv");
        // Before `env` is put in front, which prints the environment when it
        // is given no command.
        if req.argv.is_empty() {
            return Err(empty());
        }
        let argv = with_env(&req.argv, req.env.as_ref(), &Platform::current())?;
        let (bin, rest) = argv.split_first().ok_or_else(empty)?;
        if !on_path(bin) {
            return Err(HostError::new(
                HostErrorKind::NotInstalled,
                format!("'{bin}' is not on PATH"),
            ));
        }
        let mut opts = RunOptions::in_dir(&req.cwd);
        if let Some(id) = &req.session_id {
            opts = opts.env(SESSION_ID_ENV, id);
        }
        let runner: Box<dyn StreamRunner> = match &self.opts.stream_runner {
            Some(make) => make(bin),
            None => Box::new(SpawnStreamRunner::new(bin)),
        };
        let args: Vec<OsString> = rest.iter().map(OsString::from).collect();
        Ok(runner.run(&args, &opts).exit_code().unwrap_or(1))
    }
}

impl SessionPart for TerminalHost {
    fn session(&self, req: &SessionRequest) -> Result<SessionLaunch, HostError> {
        // `terminal` returns once the agent exited, so the id lookup looks once.
        wrapper_session(
            &mut |r| self.terminal(r),
            req,
            &SessionIdWait::default(),
            true,
        )
    }
}
