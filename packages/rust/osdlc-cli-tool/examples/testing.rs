//! A tool's tests, run in process. The app runs against captured streams, a
//! working directory and an environment of the test's choosing, and the test
//! reads back stdout, stderr and the exit code.
//!
//! Run with `cargo run -p osdlc-cli-tool --example testing`. A tool writes the
//! same checks as `#[test]` functions in its `tests/`.

use std::process::{Command, ExitCode};

use clap::{Parser, Subcommand};
use cli_tool::testing::{AppRun, RunOptions, run_app};
use cli_tool::{
    CapturedIo, CommandError, Context, DOMAIN_EXIT_MAX, DOMAIN_EXIT_MIN, EXIT_MISSING_TOOL,
    EXIT_REPOSITORY, EXIT_SERVICE, EXIT_UNREACHABLE, ErrorDocument, Exit, Failure, FailureClass,
    GlobalArgs, HasGlobals, Outcome, Report, SCHEMA_VERSION, envelope_json, exit_code,
    is_domain_exit, render_error, safe, safe_line, settle,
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

fn handle(cli: &Cli, ctx: &mut Context<'_>) -> Result<Place, CommandError> {
    match cli.command {
        Cmd::Show => Ok(Place {
            cwd: ctx.cwd.display().to_string(),
            home: ctx.env("WHERE_HOME").map(str::to_owned),
            terminal: ctx.stdout_is_terminal,
        }),
        Cmd::Fetch => Err(
            Failure::new("rate-limited", "The service limited the caller.")
                .with_hint("Try again later.")
                .into(),
        ),
    }
}

/// The app, run in process.
fn app(argv: &[&str], options: RunOptions) -> AppRun {
    run_app(argv, options, |argv, ctx| {
        cli_tool::run::<Cli, _, _, _>(argv.iter().copied(), ctx, handle)
    })
}

/// The app, run as a process: this example started again with `--as-tool`.
fn spawned(args: &[&str]) -> AppRun {
    let exe = std::env::current_exe().expect("the example's own path");
    let output = Command::new(exe)
        .arg("--as-tool")
        .args(args)
        .output()
        .expect("the example starts");
    AppRun::new(
        output.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr),
    )
}

fn main() -> ExitCode {
    let mut args = std::env::args_os();
    if std::env::args().nth(1).as_deref() == Some("--as-tool") {
        let argv = args.next().into_iter().chain(args.skip(1));
        return cli_tool::run_main(|ctx| cli_tool::run::<Cli, _, _, _>(argv, ctx, handle));
    }

    // The default options give an empty environment, so the run sees only
    // what the test sets.
    let options = RunOptions::default()
        .cwd("/work")
        .env("WHERE_HOME", "/home/ada")
        .terminal(true);
    let run = app(&["where", "show", "--json"], options);
    assert_eq!((run.exit, run.err.as_str()), (Exit::Ok.code(), ""));
    let place: Place = run.json().expect("a place document");
    assert_eq!(
        place.cwd,
        std::path::Path::new("/work").display().to_string()
    );
    assert_eq!(place.home.as_deref(), Some("/home/ada"));
    assert!(place.terminal);
    let home = app(&["where", "show", "--json"], RunOptions::default());
    assert_eq!(home.json::<Place>().expect("a place document").home, None);

    // A classified failure: one line on stderr, its class's exit code, and
    // under --json the error document on stdout.
    let run = app(&["where", "fetch", "--json"], RunOptions::default());
    assert_eq!(run.exit, FailureClass::Unreachable.exit_code());
    assert_eq!(
        run.err,
        "where: The service limited the caller. Try again later.\n"
    );
    let error: ErrorDocument = run.json().expect("an error document");
    assert_eq!(error.schema_version, SCHEMA_VERSION);
    assert_eq!((error.code.as_str(), error.exit), ("rate-limited", 25));

    // A command line clap rejects exits 2.
    assert_eq!(app(&["where", "nope"], RunOptions::default()).exit, 2);

    // The real process prints what the in-process run prints.
    assert_eq!(
        spawned(&["fetch", "--json"]),
        app(&["where", "fetch", "--json"], RunOptions::default())
    );

    // The parts `run` and `run_main` are made of, for a tool that prints by
    // itself. Text from outside goes through `safe` or `safe_line` first.
    let mut io = CapturedIo::default();
    let code = {
        let env = [("NAME", "a\u{1b}]0;x\nb")];
        let ctx = Context::new(&mut io.out, &mut io.err).with_env(env);
        let name = safe_line(ctx.env("NAME").unwrap_or_default());
        let doc = envelope_json(
            SCHEMA_VERSION,
            "hello",
            &serde_json::json!({ "name": name }),
        )
        .expect("the payload has no envelope keys");
        writeln!(ctx.io.out, "{doc}").expect("captured output takes every write");
        // A handler that writes stdout itself returns this, and `run` prints
        // nothing more.
        let written = Outcome::written(Exit::Ok.code());
        ctx.io
            .err
            .write_all(render_error("done", Some("where")).as_bytes())
            .expect("captured");
        written.exit()
    };
    assert_eq!(code, 0);
    let printed: serde_json::Value = serde_json::from_str(&io.out_text()).expect("JSON");
    assert_eq!(printed["name"], "a\\nb");
    assert_eq!(io.err_text(), "where: done\n");
    assert_eq!(safe("\u{1b}[31mred\u{1b}[0m"), "red");

    // The exit table: the failure classes sit in the band a tool's own codes use.
    for code in [
        EXIT_MISSING_TOOL,
        EXIT_SERVICE,
        EXIT_REPOSITORY,
        EXIT_UNREACHABLE,
    ] {
        assert!(is_domain_exit(code));
    }
    assert!(is_domain_exit(DOMAIN_EXIT_MIN) && is_domain_exit(DOMAIN_EXIT_MAX));
    let usage = CommandError::Usage("--all and --none together".into());
    let own = CommandError::Coded {
        code: "nothing-to-do".into(),
        message: "Nothing to do.".into(),
        exit: 10,
        hint: None,
    };
    assert!(matches!(usage, CommandError::Usage(_)));
    assert!(matches!(own, CommandError::Coded { exit: 10, .. }));
    assert!(matches!(
        CommandError::failed("no"),
        CommandError::Coded { exit: 1, .. }
    ));

    // After the real streams flush: a closed pipe keeps the code, another
    // error fails a success; a code the OS cannot report becomes 1.
    let closed = std::io::Error::from(std::io::ErrorKind::BrokenPipe);
    assert_eq!(settle(0, Err(closed)), 0);
    assert_eq!(settle(0, Err(std::io::Error::other("disk full"))), 1);
    assert_eq!(exit_code(300), ExitCode::FAILURE);

    println!("every check passed");
    ExitCode::SUCCESS
}
