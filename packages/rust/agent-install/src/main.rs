//! What `agent-install` runs: the one place that touches the process. It
//! hands the arguments, streams and environment to [`agent_install::cli::run`]
//! and turns its answer into the exit code.

use std::process::ExitCode;

use agent_install::cli::{CliOptions, run};

fn main() -> ExitCode {
    cli_tool::run_main(|ctx| {
        run(
            std::env::args_os(),
            ctx,
            CliOptions::default(),
            env!("CARGO_PKG_VERSION"),
        )
    })
}
