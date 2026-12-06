//! The built-in hosts and what they share.

use std::ffi::OsString;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use command_seam::{CommandResult, CommandRunner, RunOptions, SpawnRunner, ran};

pub mod cmux;
pub mod herdr;
pub mod herdr_app;
pub mod jetbrains;
pub mod orca;
pub mod otty;
pub mod registry;
pub mod session_panes;
pub mod terminal;
pub mod tmux;
pub mod vscode;
pub mod vscode_client;
pub mod wezterm;
pub mod window;

/// A command runner shared by a host and its caller.
pub type Runner = Arc<dyn CommandRunner>;

/// A probe that replaces a host's own availability check.
pub type Probe = Arc<dyn Fn() -> bool + Send + Sync>;

/// The injected runner, else a real one for `bin`.
pub(crate) fn resolve_runner(bin: &str, injected: Option<&Runner>) -> Runner {
    injected
        .cloned()
        .unwrap_or_else(|| Arc::new(SpawnRunner::new(bin)))
}

/// Run options: a working directory and a timeout.
pub(crate) fn opts(cwd: impl AsRef<Path>, timeout_ms: u64) -> RunOptions {
    RunOptions::in_dir(cwd.as_ref()).timeout(Duration::from_millis(timeout_ms))
}

/// Runs `argv` through `runner`.
pub(crate) fn run(runner: &dyn CommandRunner, argv: &[String], opts: &RunOptions) -> CommandResult {
    let args: Vec<OsString> = argv.iter().map(OsString::from).collect();
    runner.run(&args, opts)
}

/// `argv`'s stdout, or `None` when it did not exit 0: the shared body of the
/// parts that never fail, where a failed host call is an ordinary "no
/// session".
pub(crate) fn quiet_run(
    runner: &dyn CommandRunner,
    argv: &[String],
    opts: &RunOptions,
) -> Option<String> {
    let res = run(runner, argv, opts);
    ran(&res).then(|| stdout(&res))
}

/// A run's stdout as text.
pub(crate) fn stdout(res: &CommandResult) -> String {
    res.stdout_lossy().into_owned()
}

/// A run's stderr as text.
pub(crate) fn stderr(res: &CommandResult) -> String {
    res.stderr_lossy().into_owned()
}

/// Whether the run never reported an exit status.
pub(crate) fn never_exited(res: &CommandResult) -> bool {
    res.exit_code().is_none()
}

/// Strings, owned.
pub(crate) fn strs<const N: usize>(words: [&str; N]) -> Vec<String> {
    words.iter().map(|w| (*w).to_string()).collect()
}
