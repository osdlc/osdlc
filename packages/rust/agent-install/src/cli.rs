//! The `agent-install` command: `agent-install <harness>[@<version>]`.
//!
//! It follows the osdlc CLI interface standard for a single command: `--help`,
//! `--version`, `--json` with a `schemaVersion` and `kind`, an error document
//! under `--json`, exit 0 for done, 1 for a failed install and 2 for a command
//! that cannot run as typed. Data goes to stdout; progress goes to stderr.
//!
//! clap parses the command line and [`cli_tool::Context`] carries the
//! streams and the environment, so a test runs the command in process. The
//! help text, the messages and the JSON documents are the TypeScript
//! command's, byte for byte, apart from the wording of errors clap itself
//! reports (see the crate README).

use std::ffi::OsString;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};

use clap::Parser;
use clap::error::{ContextKind, ContextValue, ErrorKind as ClapErrorKind};
use cli_tool::{Context, ErrorDocument, Exit, SCHEMA_VERSION};
use command_seam::ProcessGroups;
use serde::Serialize;

use crate::error::{Error, ErrorKind};
use crate::harnesses::HARNESSES;
use crate::install::{InstallResult, RunOptions, RunnerFactory, run_plan};
use crate::plan::{InstallOptions, InstallPlan, describe_step, plan_with};

/// What the command takes besides its arguments and streams, so a test can
/// run it in process.
#[derive(Default)]
pub struct CliOptions<'a> {
    /// The home folder to install under. Default: the user's.
    pub home: Option<PathBuf>,
    /// The runner factory, as in [`RunOptions::runner`].
    pub runner: Option<&'a RunnerFactory>,
    /// The handle that stops the install, as in
    /// [`RunOptions::process_groups`]. The binary stops it on a signal.
    pub process_groups: Option<&'a ProcessGroups>,
}

#[derive(Parser)]
#[command(
    name = "agent-install",
    disable_help_flag = true,
    disable_version_flag = true
)]
struct Args {
    #[arg(long, overrides_with = "sha256")]
    sha256: Option<String>,
    #[arg(long = "dry-run", overrides_with = "dry_run")]
    dry_run: bool,
    #[arg(long, overrides_with = "json")]
    json: bool,
    #[arg(long, overrides_with = "version")]
    version: bool,
    #[arg(short = 'h', long, overrides_with = "help")]
    help: bool,
    positionals: Vec<String>,
}

/// The help `--help` prints.
pub fn help_text() -> String {
    let names: Vec<&str> = HARNESSES.iter().map(|h| h.as_str()).collect();
    let defaults: Vec<String> = HARNESSES
        .iter()
        .map(|h| format!("{h} {}", h.default_version()))
        .collect();
    format!(
        "agent-install: install a pinned coding-agent CLI

Usage: agent-install <harness>[@<version>] [--sha256 <hex>] [--dry-run] [--json]

  <harness>       {}
  @<version>      the version to install. Defaults: {}
  --sha256 <hex>  SHA-256 of the cursor tarball, for a build with no built-in checksum
  --dry-run       print the steps and run nothing
  --json          print one JSON document on stdout
  --version       print agent-install's version
  -h, --help      print this help

Prints the installed CLI's path. On a GitHub Actions runner it also adds the
CLI's folder to GITHUB_PATH, and writes cli-path and version to GITHUB_OUTPUT.

Exit codes: 0 installed, 1 the install failed, 2 the command cannot run as typed,
128 plus the signal's number when a signal stopped the install.
",
        names.join(", "),
        defaults.join(", ")
    )
}

const HINT: &str = "See \"agent-install --help\".";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Document<'a, T: Serialize> {
    schema_version: u32,
    kind: &'a str,
    #[serde(flatten)]
    payload: T,
}

#[derive(Serialize)]
struct VersionPayload<'a> {
    name: &'a str,
    version: &'a str,
}

/// Run the command.
///
/// `argv` starts with the program name, as `std::env::args_os()` does.
/// `ctx` carries the streams and the environment: `GITHUB_PATH`,
/// `GITHUB_OUTPUT` and `RUNNER_TEMP` are read from it, never from the
/// process. `version` is agent-install's own version, for `--version`.
/// Returns the exit code.
pub fn run<I, T>(argv: I, ctx: &mut Context<'_>, options: CliOptions<'_>, version: &str) -> i32
where
    I: IntoIterator<Item = T>,
    T: Into<OsString>,
{
    let argv: Vec<OsString> = argv.into_iter().map(Into::into).collect();
    let json = argv.iter().skip(1).any(|a| a == "--json");

    let args = match Args::try_parse_from(&argv) {
        Ok(args) => args,
        Err(error) => return fail(ctx, json, "usage", &parse_message(&error), 2),
    };
    if args.help {
        put(ctx.io.out, &help_text());
        return Exit::Ok.code();
    }
    if args.version {
        let text = if json {
            document(
                "version",
                VersionPayload {
                    name: "agent-install",
                    version,
                },
            )
        } else {
            format!("agent-install {version}\n")
        };
        put(ctx.io.out, &text);
        return Exit::Ok.code();
    }
    let [spec] = args.positionals.as_slice() else {
        return fail(
            ctx,
            json,
            "usage",
            "name one harness, as in \"agent-install claude\" or \"agent-install codex@0.162.0\"",
            2,
        );
    };
    let (harness, wanted) = match spec.split_once('@') {
        None => (spec.as_str(), None),
        Some((_, "")) => {
            return fail(
                ctx,
                json,
                "usage",
                &format!("no version after '@' in '{spec}'"),
                2,
            );
        }
        Some((harness, wanted)) => (harness, Some(wanted.to_owned())),
    };

    let install = InstallOptions {
        harness: harness.to_owned(),
        version: wanted,
        sha256: args.sha256,
        home: options.home,
        work_dir: None,
        platform: None,
        arch: None,
    };
    match install_and_report(
        ctx,
        json,
        &install,
        args.dry_run,
        options.runner,
        options.process_groups,
    ) {
        Ok(()) => Exit::Ok.code(),
        Err(error) => {
            let exit = if error.kind() == ErrorKind::Usage {
                2
            } else {
                1
            };
            fail(ctx, json, error.kind().as_str(), error.message(), exit)
        }
    }
}

fn install_and_report(
    ctx: &mut Context<'_>,
    json: bool,
    options: &InstallOptions,
    dry_run: bool,
    runner: Option<&RunnerFactory>,
    process_groups: Option<&ProcessGroups>,
) -> Result<(), Error> {
    let plan = plan_with(options, ctx.env("RUNNER_TEMP"))?;
    if dry_run {
        let text = if json {
            document::<&InstallPlan>("agent-install-plan", &plan)
        } else {
            plan.steps
                .iter()
                .map(|step| format!("{}\n", describe_step(step)))
                .collect()
        };
        put(ctx.io.out, &text);
        return Ok(());
    }

    let result = {
        let err = &mut *ctx.io.err;
        let mut log = |line: &str| put(err, &format!("{line}\n"));
        run_plan(
            &plan,
            RunOptions {
                runner,
                log: Some(&mut log),
                timeout: None,
                process_groups,
            },
        )?
    };
    if let Some(path) = ctx.env("GITHUB_PATH").filter(|p| !p.is_empty()) {
        append(path, &format!("{}\n", result.bin_dir.display()))?;
    }
    if let Some(path) = ctx.env("GITHUB_OUTPUT").filter(|p| !p.is_empty()) {
        append(
            path,
            &format!(
                "cli-path={}\nversion={}\n",
                result.cli_path.display(),
                result.version
            ),
        )?;
    }
    let text = if json {
        document::<&InstallResult>("agent-install", &result)
    } else {
        format!("{}\n", result.cli_path.display())
    };
    put(ctx.io.out, &text);
    Ok(())
}

/// Print a failure: under `--json` the error document on stdout, otherwise
/// the message on stderr, with the pointer to `--help` for a usage error.
/// Returns `exit`.
fn fail(ctx: &mut Context<'_>, json: bool, code: &str, message: &str, exit: i32) -> i32 {
    if json {
        // Built field by field: `ErrorDocument::new` strips terminal controls, and the
        // TypeScript command prints the message as it is, JSON-escaped.
        let doc = ErrorDocument {
            schema_version: SCHEMA_VERSION,
            kind: "error".to_owned(),
            code: code.to_owned(),
            message: message.to_owned(),
            exit,
            hint: (exit == 2).then(|| HINT.to_owned()),
        };
        put(ctx.io.out, &format!("{}\n", compact(&doc)));
    } else {
        put(ctx.io.err, &format!("agent-install: {message}\n"));
        if exit == 2 {
            put(ctx.io.err, &format!("{HINT}\n"));
        }
    }
    exit
}

/// A one-line JSON document: `schemaVersion`, `kind`, then the payload's
/// fields, and a newline.
fn document<T: Serialize>(kind: &str, payload: T) -> String {
    let doc = Document {
        schema_version: SCHEMA_VERSION,
        kind,
        payload,
    };
    format!("{}\n", compact(&doc))
}

fn compact<T: Serialize>(value: &T) -> String {
    // Every document here is structs of strings, numbers and UTF-8 paths, which serialize.
    serde_json::to_string(value).unwrap_or_default()
}

/// The message for a command line clap refuses, worded as Node's `parseArgs`
/// words the common ones.
fn parse_message(error: &clap::Error) -> String {
    let arg = match error.get(ContextKind::InvalidArg) {
        // An unknown option comes as typed, a known one with its value's name, as in
        // `--sha256 <SHA256>`.
        Some(ContextValue::String(arg)) => {
            let end: &[char] = match error.kind() {
                ClapErrorKind::UnknownArgument => &['='],
                _ => &['=', ' '],
            };
            arg.split(end).next().unwrap_or(arg).to_owned()
        }
        _ => String::new(),
    };
    match error.kind() {
        ClapErrorKind::UnknownArgument => format!(
            "Unknown option '{arg}'. To specify a positional argument starting with a '-', place it at the end of the command after '--', as in '-- \"{arg}\""
        ),
        ClapErrorKind::InvalidValue | ClapErrorKind::NoEquals if !arg.is_empty() => {
            format!("Option '{arg} <value>' argument missing")
        }
        ClapErrorKind::TooManyValues if !arg.is_empty() => {
            format!("Option '{arg}' does not take an argument")
        }
        _ => {
            let text = error.render().to_string();
            let first = text.lines().next().unwrap_or_default();
            first.trim_start_matches("error: ").trim().to_owned()
        }
    }
}

fn append(path: &str, text: &str) -> Result<(), Error> {
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(Path::new(path))
        .and_then(|mut file| file.write_all(text.as_bytes()))
        .map_err(|e| Error::io(format!("cannot append to {path}"), e))
}

/// Write `text`. A stream that cannot be written to has no reader left to tell.
fn put(stream: &mut dyn Write, text: &str) {
    let _ = stream.write_all(text.as_bytes());
}
