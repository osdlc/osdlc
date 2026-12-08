//! A tool that an agent drives: `help` prints the command tree as data, and
//! `schema` prints each command's input and output JSON Schema.
//!
//! Run with `cargo run -p osdlc-cli-tool --example help_and_schema -- help --json --full`
//! or `... -- schema greet`.

use std::process::ExitCode;

use clap::{CommandFactory, Parser, Subcommand};
use cli_tool::{
    CommandDoc, CommandDocs, CommandError, Context, DynReport, GlobalArgs, HasGlobals, HelpArgs,
    Outcome, Report, SchemaArgs, help_doc, help_report, payload_schema, schema_doc, schema_report,
};
use serde::Serialize;

#[derive(Parser)]
#[command(
    name = "greeter",
    version = "1.0.0",
    about = "Greets, and describes itself to an agent.",
    disable_help_subcommand = true
)]
struct Cli {
    #[command(flatten)]
    globals: GlobalArgs,
    #[command(subcommand)]
    command: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Greet someone.
    Greet { name: String },
    /// Show help for a command, as text or JSON.
    Help(HelpArgs),
    /// Print each command's input and output JSON Schema.
    Schema(SchemaArgs),
}

impl HasGlobals for Cli {
    fn globals(&self) -> &GlobalArgs {
        &self.globals
    }
}

#[derive(Serialize, schemars::JsonSchema)]
struct Greeting {
    greeting: String,
}

impl Report for Greeting {
    fn kind(&self) -> &str {
        "greeting"
    }
    fn render_text(&self) -> String {
        format!("{}\n", self.greeting)
    }
}

fn docs() -> CommandDocs {
    CommandDocs::default()
        .with(help_doc())
        .with(schema_doc())
        .with(
            CommandDoc::new(&["greet"], "greeting", 1, payload_schema::<Greeting>())
                .read_only()
                .exit(1, "no one to greet")
                .example("greet ada"),
        )
}

fn handle(cli: &Cli, _: &mut Context<'_>) -> Result<Outcome, CommandError> {
    let version = env!("CARGO_PKG_VERSION");
    let report: Box<dyn DynReport> = match &cli.command {
        Cmd::Greet { name } => Box::new(Greeting {
            greeting: format!("Hello, {name}!"),
        }),
        Cmd::Help(args) => Box::new(help_report(&Cli::command(), version, args, &docs())?),
        Cmd::Schema(args) => Box::new(schema_report(&Cli::command(), version, args, &docs())?),
    };
    Ok(report.into())
}

fn main() -> ExitCode {
    cli_tool::run_main(|ctx| cli_tool::run::<Cli, _, _, _>(std::env::args_os(), ctx, handle))
}
