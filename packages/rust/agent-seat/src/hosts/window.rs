//! A new GUI terminal window: open one running the command and return at
//! once, leaving the person in a window of their own. The window is opened
//! by a [`WindowOpener`]: the built-in one drives Terminal.app through
//! `osascript`; a caller supplies another for iTerm, Ghostty and the like.
//!
//! The host keeps no state and cannot find, focus, send to or close the
//! window afterwards. Asked to wait ([`CommandRequest::wait`]), it holds until
//! the command in the window ends ([`crate::hosts::window_wait`]).

use std::path::Path;
use std::sync::Arc;

use command_seam::{failure_text, ran, shell_join};

use crate::codex::{Clock, Sleep};
use crate::contract::*;
use crate::harness::{command_line, session_via_terminal};
use crate::hosts::window_wait::{WaitClock, WaitDir, wait_for_window, window_wait_command};
use crate::hosts::{Runner, opts, resolve_runner, run};
use crate::util::{resolve_lexical, tmpdir};

/// Where Terminal.app lives.
pub const TERMINAL_APP_PATH: &str = "/System/Applications/Utilities/Terminal.app";

/// How a window is opened: whether it can be here, and the argv that opens one.
pub trait WindowOpener: Send + Sync {
    /// Whether the app this opener drives is on this machine.
    fn available(&self) -> bool;
    /// The argv that opens a new window running `shell_command`
    /// ([`window_shell_command`] of the request, inside a line that reports
    /// its end when the request waits), run through the host's runner. It
    /// returns once the window is open. The request is given for its title and focus.
    fn argv(&self, shell_command: &str, req: &CommandRequest) -> Vec<String>;
}

/// `text` as an AppleScript string literal.
fn apple_script_string(text: &str) -> String {
    let body = text
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "\\r");
    format!("\"{body}\"")
}

/// The shell command a window runs: `cd` to the request's cwd (made
/// absolute), then its [`command_line`] in the POSIX form on every platform,
/// since the shell is a POSIX one.
///
/// # Errors
/// The errors of [`command_line`].
pub fn window_shell_command(req: &CommandRequest) -> Result<String, HostError> {
    let cd = shell_join(&["cd".to_string(), resolve_lexical(&req.cwd)]);
    Ok(format!("{cd} && {}", command_line(req, &Platform::Linux)?))
}

/// Argv for `osascript` that opens a new Terminal.app window running
/// `shell_command`. `focus: Some(false)` leaves out `activate`.
pub fn terminal_app_argv(shell_command: &str, focus: Option<bool>) -> Vec<String> {
    let mut lines = vec!["tell application \"Terminal\"".to_string()];
    if focus != Some(false) {
        lines.push("activate".into());
    }
    lines.push(format!("do script {}", apple_script_string(shell_command)));
    lines.push("end tell".into());
    let mut argv = vec!["osascript".to_string()];
    for l in lines {
        argv.extend(["-e".to_string(), l]);
    }
    argv
}

/// A path-existence check.
pub type Exists = Arc<dyn Fn(&Path) -> bool + Send + Sync>;

/// The built-in opener: Terminal.app through `osascript` (macOS).
pub struct TerminalAppOpener {
    exists: Option<Exists>,
}

impl WindowOpener for TerminalAppOpener {
    fn available(&self) -> bool {
        let path = Path::new(TERMINAL_APP_PATH);
        self.exists
            .as_ref()
            .map_or_else(|| path.exists(), |f| f(path))
    }
    fn argv(&self, shell_command: &str, req: &CommandRequest) -> Vec<String> {
        terminal_app_argv(shell_command, req.focus)
    }
}

/// The built-in opener; `exists` replaces the check for Terminal.app.
pub fn make_terminal_app_opener(exists: Option<Exists>) -> TerminalAppOpener {
    TerminalAppOpener { exists }
}

/// What [`make_window_host`] takes.
#[derive(Clone, Default)]
pub struct WindowOptions {
    /// Runs the opener's argv.
    pub runner: Option<Runner>,
    /// The opener; default Terminal.app.
    pub opener: Option<Arc<dyn WindowOpener>>,
    /// The platforms; default macOS for the built-in opener, all for one supplied.
    pub platforms: Option<Platforms>,
    /// The wait poll's pause.
    pub sleep: Option<Sleep>,
    /// The wait poll's clock, ms.
    pub now: Option<Clock>,
}

/// The window host; see the module doc.
pub struct WindowHost {
    runner: Option<Runner>,
    opener: Arc<dyn WindowOpener>,
    platforms: Platforms,
    clock: WaitClock,
}

/// Builds the window host.
pub fn make_window_host(opts: WindowOptions) -> WindowHost {
    let platforms = opts.platforms.unwrap_or_else(|| {
        if opts.opener.is_none() {
            Platforms::Only(vec![Platform::Darwin])
        } else {
            Platforms::All
        }
    });
    WindowHost {
        runner: opts.runner,
        opener: opts
            .opener
            .unwrap_or_else(|| Arc::new(make_terminal_app_opener(None))),
        platforms,
        clock: WaitClock {
            sleep: opts.sleep,
            now: opts.now,
            ..Default::default()
        },
    }
}

/// The production window host: Terminal.app.
pub fn window_host() -> WindowHost {
    make_window_host(WindowOptions::default())
}

impl Host for WindowHost {
    fn name(&self) -> HostName {
        HostName::Window
    }
    fn platforms(&self) -> Platforms {
        self.platforms.clone()
    }
    fn available(&self) -> bool {
        self.platforms.contains(&Platform::current()) && self.opener.available()
    }
    fn session_part(&self) -> Option<&dyn SessionPart> {
        Some(self)
    }
    fn terminal_part(&self) -> Option<&dyn TerminalPart> {
        Some(self)
    }
}

impl WindowHost {
    /// Opens a window running `shell_command` for `req`.
    fn open(&self, shell_command: &str, req: &CommandRequest) -> Result<(), HostError> {
        let argv = self.opener.argv(shell_command, req);
        let Some((bin, rest)) = argv.split_first() else {
            return Err(HostError::new(
                HostErrorKind::EmptyArgv,
                "window opener returned an empty argv",
            ));
        };
        let runner = resolve_runner(bin, self.runner.as_ref());
        // Not `req.cwd`: the window does its own `cd`, so a missing directory
        // shows in the window.
        let res = run(&*runner, rest, &opts(tmpdir(), 120_000));
        if !ran(&res) {
            return Err(HostError::launch(format!(
                "opening a window failed: {}",
                failure_text(&res)
            )));
        }
        Ok(())
    }
}

impl TerminalPart for WindowHost {
    fn terminal(&self, req: &CommandRequest) -> Result<i32, HostError> {
        let command = window_shell_command(req)?;
        let Some(wait) = &req.wait else {
            self.open(&command, req)?;
            return Ok(0);
        };
        let dir = WaitDir::make()
            .map_err(|e| HostError::launch(format!("no folder for the wait: {e}")))?;
        self.open(&window_wait_command(&command, dir.path()), req)?;
        wait_for_window(&dir, wait, &self.clock)
    }
}

impl SessionPart for WindowHost {
    fn session(&self, req: &SessionRequest) -> Result<SessionLaunch, HostError> {
        session_via_terminal(self, HostName::Window, req)
    }
}
