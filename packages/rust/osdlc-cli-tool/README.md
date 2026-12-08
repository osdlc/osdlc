# osdlc-cli-tool

What a standalone Rust CLI needs before it does anything of its own.

The Rust twin of the TypeScript `@osdlc/cli-tool`, over `clap` 4 (derive)
instead of that library's own parser. It keeps what makes osdlc tools agree:
one output seam so tests run in process, one exit-code table, classified
failures with a shared code each, and versioned `--json` documents with an
error document. clap keeps parsing, help text, `--version` and routing.

Stream discipline: results go to stdout, diagnostics to stderr. Exit codes are
return values, never `std::process::exit` calls inside a command.

It is for authors of standalone command-line tools in Rust that people run and
that scripts and agents drive: tools that need the same exit codes, error
lines and `--json` documents as the other osdlc tools, and tests that run a
command in process.

## When not to use it

- The tool is not built on clap 4 with the derive API. The crate parses with
  clap and reads clap's command tree for `help` and `schema`.
- The output is only for people. A tool with no `--json` and no scripts that
  read its exit codes gains little over plain clap.
- The tool needs colour, terminal width, shell completion, config files or a
  progress display. The crate has none of these; pair it with a crate that
  does, or use a framework such as `ctl-core` (see below).
- Every answer must be JSON, with no text form. `agcli` is built for that.
- The program is a long-running service or a library. The crate shapes one
  command run: parse, run a handler, print, return an exit code.

## Install

The crate is published as `osdlc-cli-tool`, because the name `cli-tool` on crates.io belongs
to another project. Its library is still `cli_tool`, so code says `use cli_tool::...`.

```sh
cargo add osdlc-cli-tool
```

## Example

A small app, `examples/greeter.rs`. One handler serves text and `--json`.

```rust,no_run
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use cli_tool::{
    CommandError, Context, DynReport, Failure, GlobalArgs, HasGlobals, Outcome, Report,
};
use serde::Serialize;

#[derive(Parser)]
#[command(name = "greeter", version = "1.0.0", about = "Greets and counts.")]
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
    /// Count the words given.
    Count { words: Vec<String> },
    /// Find words; exits 1 when none match.
    Find { word: String },
}

impl HasGlobals for Cli {
    fn globals(&self) -> &GlobalArgs {
        &self.globals
    }
}

#[derive(Serialize)]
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

#[derive(Serialize)]
struct Count {
    count: usize,
}

impl Report for Count {
    fn kind(&self) -> &str {
        "count"
    }
    fn render_text(&self) -> String {
        format!("{}\n", self.count)
    }
}

#[derive(Serialize)]
struct Found {
    matches: Vec<String>,
}

impl Report for Found {
    fn kind(&self) -> &str {
        "found"
    }
    fn render_text(&self) -> String {
        format!("{} matches\n", self.matches.len())
    }
}

// Each arm returns its own report type, boxed. `report.with_exit(code)` prints
// like a success; only the exit code differs.
fn handle(cli: &Cli, ctx: &mut Context<'_>) -> Result<Outcome, CommandError> {
    let report: Box<dyn DynReport> = match &cli.command {
        Cmd::Greet { name } if name.is_empty() => {
            return Err(Failure::new("not-found", "No one to greet.")
                .with_hint("Name someone.")
                .into());
        }
        Cmd::Greet { name } => {
            let who = ctx.env("GREETER_SALUTATION").unwrap_or("Hello");
            Box::new(Greeting {
                greeting: format!("{who}, {name}!"),
            })
        }
        Cmd::Count { words } => Box::new(Count { count: words.len() }),
        Cmd::Find { .. } => return Ok(Found { matches: vec![] }.with_exit(1)),
    };
    Ok(report.into())
}

fn main() -> ExitCode {
    cli_tool::run_main(|ctx| cli_tool::run::<Cli, _, _, _>(std::env::args_os(), ctx, handle))
}
```

`greeter greet ada --json` prints, on stdout:

```json
{
  "schemaVersion": 1,
  "kind": "greeting",
  "greeting": "Hello, ada!"
}
```

`greeter find x --json` prints a `"kind": "found"` document and exits 1; a
result with an exit code is not an error document. A handler with one report
type may return it directly (`Ok(report)`). One that writes all of stdout
itself (a hook's reply, say) returns `Outcome::written(exit)`, and `run` prints
nothing more, under `--json` too.

A failure prints `greeter: No one to greet. Name someone.` on stderr and exits
23. With `--json`, the error document is also printed on stdout:

```json
{
  "schemaVersion": 1,
  "kind": "error",
  "code": "not-found",
  "message": "No one to greet.",
  "exit": 23,
  "hint": "Name someone."
}
```

A payload may not have a field named `schemaVersion` or `kind`, the envelope's
keys: most parsers would read a duplicate key as the payload's, so `--json`
fails the run (exit 1, naming the report and the field) instead.

An `io::Error` does not convert into `CommandError` with `?`, since it does not
say what failed:

- From the handler's own work, say what was being done:
  `.map_err(|e| Failure::io("cannot read settings.toml", &e))?` (kind `io`,
  exit 1, a closed pipe included).
- From a write to `ctx.io`, the tool's own output, use
  `.map_err(CommandError::Io)?`. A closed pipe there (`tool | head`) ends the
  run quietly with exit 0; any other error is a failed run. A closed stdout
  while `run` prints keeps the run's exit code.

`run_main` does not lock stdout or stderr while the handler runs. Each write
takes the stream's lock for that write, so a worker thread or a dependency's
logger can print too.

A test runs the same app in process with `cli_tool::testing::run_app` and
gets back stdout, stderr and the exit code; see [Testing](#testing).

A command line clap rejects exits 2 with clap's message on stderr. With a
`--json` token before any `--`, the error document (`"code": "usage"`) is also
printed on stdout.

## `help --json` and `schema`

clap keeps `--help`. A tool that an agent drives adds two commands of its own:
`help`, the command tree as data (`help [command...] [--depth <n|all>] [--full]`,
kind `help`), and `schema`, each command's input and output JSON Schema
(`schema [command...]`, kind `schema`). It sets `disable_help_subcommand`, so
its `help` replaces clap's, and registers what clap cannot know, the document
each command prints, in a `CommandDocs`. This is `examples/help_and_schema.rs`:

```rust,no_run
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
```

The crate uses `schemars` 1.x. A payload type derives `schemars::JsonSchema`
from the same line, so add it with `cargo add schemars@1`. A type that derives
it from schemars 0.8 does not meet the bound of `payload_schema`. The schemas are
in the draft 2020-12 dialect.

A `CommandDoc` gives a command's `kind` and `schemaVersion`, the JSON Schema of
its payload (`payload_schema::<T>()`, derived with schemars), its own exit codes
and examples (written without the tool's name), whether it changes nothing
under any flag (`read_only`), and the other documents a flag makes it print
(`alternate(kind, schema)`). `document_schema` adds the envelope's
`schemaVersion` and `kind` to the payload schema, as a `oneOf` when there are
alternates; two of a command's payloads that define one `$defs` name
differently are an error, so rename one of the types. A command's input
schema comes from its clap arguments (`input_schema`). The functions under
both, `help_entry`, `render_help` and `schema_entries`, are public for a tool
that serves the same data another way.

`help --full` lists a command's exit codes: the universal ones, then its own,
each replacing the universal row of its code. A tool that returns only some
failure-class codes (22 to 25), or none, names them with
`CommandDocs::failure_exits(&[...])` so help lists only those, plus 0, 1 and 2.

The error document is published once, not per command: `schema` ends with an
`error` entry (kind `error`, no input), which `schema error` prints alone
unless the tool has a top-level command or alias of that name. Its schema comes
from `ErrorDocument` (`error_schema()`). Each command's `output` stays its
success document's, and the help of `--json` points at `schema error`.

`help` text is wrapped to 80 columns, and `schema` prints the same JSON with or
without `--json`. `--depth` takes a number or `all`; anything else is a usage
error (exit 2).

## Testing

`testing::run_app` runs an app in process. `RunOptions` sets what the app
sees: a working directory, an environment (empty by default, so a test never
reads the developer's `HOME`), and whether stdout is a terminal. The run comes
back as an `AppRun`: the exit code, stdout and stderr, and `json()` to parse
stdout. `AppRun::new` builds one from a process the test ran itself, so the two
compare with `==`.

This is `examples/testing.rs`. A tool writes the same checks as `#[test]`
functions in its `tests/`:

```rust,no_run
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
```

## Exit codes

| Code | Name | Meaning |
|---|---|---|
| 0 | `Exit::Ok` | The command did what it was asked |
| 1 | `Exit::Error` | A well-formed command that failed against the state it found |
| 2 | `Exit::Usage` | The command cannot run as typed (clap's parse errors, `CommandError::Usage`) |
| 22 | `FailureClass::MissingTool` | A needed program is not installed or cannot be run |
| 23 | `FailureClass::Service` | A service refused the caller or answered unusably |
| 24 | `FailureClass::Repository` | No repository or remote to work on |
| 25 | `FailureClass::Unreachable` | The service could not be reached or limited the caller; try again later |
| 10-63 | | A tool's own outcomes (`is_domain_exit`); avoid 22-25 |

## What is ported

| `@osdlc/cli-tool` | Rust twin |
|---|---|
| `io.ts` `CliIo`, `captureIo` | ported: `Io`, `CapturedIo` |
| `io.ts` `CliContext`, `processContext`, `captureContext` | ported: `Context` (cwd, env lookup, every variable that is UTF-8 through `vars()`, stdout-is-terminal) |
| `exit.ts` | ported: `Exit`, `DOMAIN_EXIT_*`, `is_domain_exit` |
| `failure.ts` table, `EXIT_FAILURE`, `exitCodeFor`, `renderFailure`, `renderError` | ported: `FailureClass`, `EXIT_*`, `Failure`, `render_error` |
| `safe.ts` | ported: `safe`, `safe_line` |
| `command/error.ts` error document, versioned envelope | ported: `ErrorDocument`, `envelope_json`, `Report` |
| `run-main.ts`, broken-pipe handling | ported: `run_main`, `exit_code`, `settle`; a closed pipe on the tool's own output is quiet |
| `testing.ts` `runApp` | ported: `testing::run_app` |
| Argument parser, `--help`, subcommand routing, `--version` | clap provides |
| `--version` text | clap provides (`#[command(version)]`) |
| Did-you-mean on unknown commands | clap provides |
| `outcome(output, exit)` | ported: `Report::with_exit`, `Outcome` |
| Per-command output types | ported as `DynReport`, so subcommands return different report types; their schemas are registered in `CommandDocs` |
| `--json` error document for usage errors | ported: detected from the raw argv, since parsing failed |
| `command/help.ts` `HelpEntry`, `helpEntry`, `renderHelp`, `UNIVERSAL_EXITS` | ported: `HelpEntry`, `help_entry`, `render_help`, `UNIVERSAL_EXITS`, over clap's command tree |
| `help` command, `help --json` (`--depth`, `--full`) | ported: `HelpArgs`, `help_report`, `HelpReport`; a tool adds the variant |
| `command/schema.ts` `inputSchema`, `documentSchema`; the `schema` command | ported: `input_schema`, `document_schema`, `schema_entries`, `SchemaArgs`, `schema_report`, `SchemaReport`; output schemas from schemars, registered per command in `CommandDocs` |
| `colorEnabled`, terminal width, abort signal | left for later |
| `--version --json`, `--output jsonl`, `checkApp`, `checkGuide` | left for later |
| `config`, `trust`, `guide`, `mcp`, `http`, `devlink`, `prompt`, `where`, `wrap`, `stamp-version`, `define-cli` | left out |

## Platforms

Linux, macOS and Windows. CI tests the crate on all three, and on the
workspace's minimum Rust version (`rust-version` in `packages/rust/Cargo.toml`).
The crate has no platform-specific code.

## Stability

This is a 0.x crate. Breaking changes are possible between minor versions and
are listed in the [changelog](CHANGELOG.md).

Every public item is stable within the 0.24 line, except these, which are
experimental and may change in a patch release:

- `HelpArgs`
- `SchemaArgs`
- `ToolInfo`
- `HelpReport`
- `SchemaReport`
- `help_report`
- `schema_report`
- `help_doc`
- `schema_doc`
- `HELP_WIDTH`
- `HelpEntry`
- `HelpFlag`
- `FlagKind`
- `HelpPositional`
- `HelpExit`
- `UNIVERSAL_EXITS`
- `HelpDepth`
- `help_entry`
- `render_help`
- `CommandDoc`
- `CommandDocs`
- `payload_schema`
- `ERROR_ENTRY`
- `error_schema`
- `input_schema`
- `document_schema`
- `SchemaEntry`
- `schema_entries`
- `SCHEMA_DIALECT`

These are the `help` and `schema` commands and the functions under them.

Six types are `#[non_exhaustive]`, so they can grow in a minor release.
`CommandError` and `FailureClass` may gain variants, so a `match` on either
needs a wildcard arm. Code outside the crate can still build each
`CommandError` variant. `Failure`, `RunOptions`, `HelpDepth` and `AppRun` may
gain fields, so build them with their constructors and builders:
`Failure::new(..).with_hint(..)`,
`RunOptions::default().cwd(..).env(..).terminal(..)`,
`HelpDepth::default().depth(..).full(..)` and `AppRun::new(exit, out, err)`.

`Exit` is not. Its three codes are 0, 1 and 2 in every tool and do not grow,
so a `match` on it stays exhaustive. `ErrorDocument` and the other `--json`
documents are not either. Their shape is the versioned document format, and
it changes only with a new `SCHEMA_VERSION`.

## Existing crates considered

| Piece | Crates looked at | Why it stays hand-written |
|---|---|---|
| Output seam and in-process test run (`Io`, `Context`, `testing::run_app`) | `assert_cmd`, `trycmd`, `snapbox` | They test a built binary in a child process, and none hands a command its streams, directory and environment as values |
| Exit-code table and failure classes | `proc-exit`, `sysexits`, `exitcode` | They supply the `sysexits.h` codes 64 to 78, the range this table leaves alone, and none maps a failure kind to a code |
| `--json` envelope and error document | `miette` (its JSON handler), `axocli` | `miette` writes a different error object with no exit code and nothing for a result, and `axocli` ends the process with `std::process::exit` |
| Escape stripping (`safe`, `safe_line`) | `strip-ansi-escapes`, `anstream`, `console` | With each, a title sequence that is never closed removes every line after it, and `safe` ends the sequence at the end of its line |
| Broken pipe in `run_main` | `sigpipe` | It restores the default `SIGPIPE`, which kills the process at its first write to a closed pipe, and `run_main` ends the run quietly with the exit code it had |
| The whole groundwork, as a framework over clap | `ctl-core` | It is a framework: an `App` runs the program, results render through its `Document` model, and it adds colour, layout, shell completion and config loading. Its JSON error envelope and exit codes are its own, not the osdlc table and documents. It is MIT only, needs Rust 1.100 and was at 0.9.0-rc.6 |
| The whole groundwork, for agent-driven tools | `agcli` | It answers every command with one JSON envelope (`next_actions`, error codes with a fix) and has no text form. It parses argv with its own builder, not clap, and its handlers are futures. It is MIT only |

Checked 2026-11-16; `ctl-core` and `agcli` checked 2026-12-08.

## Design decisions

Short notes on settled design choices are in
[docs/planning/decisions](https://github.com/osdlc/osdlc/tree/main/packages/rust/osdlc-cli-tool/docs/planning/decisions).

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT License](LICENSE-MIT), at your option.
