//! A tool's tests, run in process. The app runs against captured streams, a
//! working directory and an environment of the test's choosing, and the test
//! reads back stdout, stderr and the exit code.
//!
//! `cargo test -p osdlc-cli-tool` runs these checks, and so does
//! `cargo run -p osdlc-cli-tool --example testing`. A tool writes the same
//! checks as `#[test]` functions in its `tests/`.

use std::io;
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use cli_tool::testing::{AppRun, RunOptions, run_app};
use cli_tool::{
    CapturedIo, CommandError, Context, DOMAIN_EXIT_MAX, DOMAIN_EXIT_MIN, EXIT_MISSING_TOOL,
    EXIT_REPOSITORY, EXIT_SERVICE, EXIT_UNREACHABLE, ErrorDocument, Exit, Failure, GlobalArgs,
    HasGlobals, Outcome, Report, SCHEMA_VERSION, envelope_json, exit_code, is_domain_exit,
    render_error, safe, safe_line, settle,
};
use serde::{Deserialize, Serialize};

#[derive(Parser)]
#[command(name = "where", version = "1.0.0")]
struct Cli {
    #[command(flatten)]
    globals: GlobalArgs,
    #[command(subcommand)]
    command: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Show where the tool runs.
    Show,
    /// Fetch from a service that limits the caller.
    Fetch,
    /// Print the text on one line, in the tool's own format.
    Echo { text: String },
    /// Clean up; there is never anything to clean.
    Clean {
        #[arg(long)]
        all: bool,
        #[arg(long)]
        none: bool,
    },
}

impl HasGlobals for Cli {
    fn globals(&self) -> &GlobalArgs {
        &self.globals
    }
}

#[derive(Serialize, Deserialize)]
struct Place {
    cwd: String,
    home: Option<String>,
    terminal: bool,
}

impl Report for Place {
    fn kind(&self) -> &str {
        "place"
    }
    fn render_text(&self) -> String {
        format!("{}\n", self.cwd)
    }
}

fn handle(cli: &Cli, ctx: &mut Context<'_>) -> Result<Outcome, CommandError> {
    match &cli.command {
        Cmd::Show => Ok(Place {
            cwd: ctx.cwd.display().to_string(),
            home: ctx.env("WHERE_HOME").map(str::to_owned),
            terminal: ctx.stdout_is_terminal,
        }
        .into()),
        Cmd::Fetch => Err(
            Failure::new("rate-limited", "The service limited the caller.")
                .with_hint("Try again later.")
                .into(),
        ),
        Cmd::Echo { text } if text.is_empty() => Err(CommandError::failed("Nothing to echo.")),
        Cmd::Echo { text } => {
            // Text from outside is made safe before it reaches a terminal.
            writeln!(ctx.io.out, "{}", safe_line(text)).map_err(CommandError::Io)?;
            Ok(Outcome::written(Exit::Ok.code()))
        }
        Cmd::Clean {
            all: true,
            none: true,
        } => Err(CommandError::Usage(
            "--all and --none do not go together".into(),
        )),
        Cmd::Clean { .. } => Err(CommandError::Coded {
            code: "nothing-to-do".into(),
            message: "Nothing to clean.".into(),
            exit: 10,
            hint: None,
        }),
    }
}

/// The app, run in process.
fn app(argv: &[&str], options: RunOptions) -> AppRun {
    run_app(argv, options, |argv, ctx| {
        cli_tool::run::<Cli, _, _, _>(argv.iter().copied(), ctx, handle)
    })
}

fn main() {
    // The default options give an empty environment, so the run sees only
    // what the test sets.
    let options = RunOptions::default()
        .cwd("/work")
        .env("WHERE_HOME", "/home/ada")
        .terminal(true);
    let run = app(&["where", "show", "--json"], options);
    assert_eq!((run.exit, run.err.as_str()), (Exit::Ok.code(), ""));
    let place: Place = run.json().expect("a place document");
    let work = std::path::Path::new("/work").display().to_string();
    assert_eq!(place.cwd, work);
    assert_eq!(place.home.as_deref(), Some("/home/ada"));
    assert!(place.terminal);

    // A whole run compares with `==`.
    let echo = app(&["where", "echo", "a\tb\u{1b}[2J"], RunOptions::default());
    assert_eq!(echo, AppRun::new(0, "a\\tb\n", ""));

    // A classified failure: one line on stderr, its class's exit code, and
    // under --json the error document on stdout.
    let run = app(&["where", "fetch", "--json"], RunOptions::default());
    assert_eq!(run.exit, EXIT_UNREACHABLE);
    assert_eq!(
        run.err,
        "where: The service limited the caller. Try again later.\n"
    );
    let error: ErrorDocument = run.json().expect("an error document");
    assert_eq!(error.schema_version, SCHEMA_VERSION);
    assert_eq!(error.code, "rate-limited");

    // Usage errors exit 2, ordinary failures 1, and a tool's own outcomes
    // use the domain band. The failure classes' codes sit inside the band,
    // so a tool's own codes stay clear of them.
    let clean = |args: &[&str]| app(args, RunOptions::default()).exit;
    assert_eq!(clean(&["where", "clean", "--all", "--none"]), 2);
    assert_eq!(clean(&["where", "nope"]), 2);
    assert_eq!(clean(&["where", "echo", ""]), 1);
    let nothing_to_do = clean(&["where", "clean"]);
    assert!(is_domain_exit(nothing_to_do));
    assert!((DOMAIN_EXIT_MIN..=DOMAIN_EXIT_MAX).contains(&nothing_to_do));
    assert!(![EXIT_MISSING_TOOL, EXIT_SERVICE, EXIT_REPOSITORY].contains(&nothing_to_do));

    // A handler called directly, with streams captured by hand.
    let mut captured = CapturedIo::default();
    let cli = Cli::parse_from(["where", "echo", "hi"]);
    handle(
        &cli,
        &mut Context::new(&mut captured.out, &mut captured.err),
    )
    .expect("echo works");
    assert_eq!(captured.out_text(), "hi\n");

    // The parts `run` and `run_main` are made of, for a tool that prints by
    // itself.
    assert_eq!(
        render_error(&safe("bad\u{1b}[2J"), Some("where")),
        "where: bad\n"
    );
    let doc = envelope_json(SCHEMA_VERSION, "echo", &serde_json::json!({ "text": "hi" }));
    assert!(
        doc.expect("no envelope keys")
            .contains("\"kind\": \"echo\"")
    );
    assert_eq!(settle(0, Err(io::Error::other("disk full"))), 1);
    assert_eq!(exit_code(300), ExitCode::FAILURE);

    println!("every check passed");
}

// Run by `cargo test`: the manifest sets `test = true` for this example.
#[test]
fn every_check_passes() {
    main();
}
