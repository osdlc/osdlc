//! What `agent-install` runs: the one place that touches the process. It
//! hands the arguments, streams and environment to [`agent_install::cli::run`],
//! stops the install on a signal, and turns the answer into the exit code.

use std::process::ExitCode;

use agent_install::cli::{CliOptions, run};
use command_seam::ProcessGroups;

fn main() -> ExitCode {
    // Each program runs in a process group of its own, which a signal to this process does not
    // reach. SIGINT, SIGTERM and SIGHUP stop that group, and the command exits 128 plus the
    // signal's number.
    let groups = ProcessGroups::new();
    let forwarded = groups.stop_on_signals().ok();
    cli_tool::run_main(|ctx| {
        let options = CliOptions {
            process_groups: Some(&groups),
            ..CliOptions::default()
        };
        let code = run(std::env::args_os(), ctx, options, env!("CARGO_PKG_VERSION"));
        forwarded.and_then(|f| f.exit_code()).unwrap_or(code)
    })
}
