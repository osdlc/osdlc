//! The `agent-call` binary: `agent-call run <spec> [--agent <id>] ...`.
//! See [`osdlc_agent_call::cli`].

use std::io::Write as _;
use std::process::ExitCode;
use std::thread;
use std::time::Duration;

use command_seam::ProcessGroups;
use osdlc_agent_call::CancelToken;
use osdlc_agent_call::cli::{CliIo, EXIT_AGENT_ERROR, EXIT_INTERRUPTED, main as cli_main};

fn main() -> ExitCode {
    let cancel = CancelToken::new();
    // SIGINT, SIGTERM and SIGHUP cancel the run: the agent's group is stopped,
    // the result is still printed, and the exit code is 130. The signals stop
    // a handle of their own, which a watcher turns into the cancel.
    let watched = ProcessGroups::new();
    if watched.stop_on_signals().is_ok() {
        let (cancel, watched) = (cancel.clone(), watched.clone());
        thread::spawn(move || {
            while !watched.is_stopped() {
                thread::sleep(Duration::from_millis(50));
            }
            cancel.cancel();
        });
    }

    let args: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let (mut stdout, mut stderr) = (std::io::stdout(), std::io::stderr());
    let mut io = CliIo {
        stdout: &mut stdout,
        stderr: &mut stderr,
        cwd: std::env::current_dir().unwrap_or_else(|_| ".".into()),
        cancel,
    };
    let code = cli_main(&args, &mut io).unwrap_or_else(|err| {
        // Not `eprintln!`, which panics when stderr is the stream that is gone.
        let _ = writeln!(std::io::stderr(), "agent-call: {err}");
        // A write fails when the terminal or the pipe's reader is gone. A signal
        // often comes with that, and then the exit code stays the signal's.
        if watched.is_stopped() {
            EXIT_INTERRUPTED
        } else {
            EXIT_AGENT_ERROR
        }
    });
    ExitCode::from(u8::try_from(code).unwrap_or(1))
}
