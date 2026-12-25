//! The `agent-call run` command line: read a spec file, plan the call for
//! one built-in agent, and run it, printing the normalized result as JSON.
//!
//! The binary is a thin wrapper over [`main`], which takes its output streams,
//! working directory and cancel token as arguments, so it runs in process in
//! tests.

use std::io::Write;
use std::path::{Path, PathBuf};

use clap::Parser;
use serde_json::Value;

use crate::env::env_policy_lines;
use crate::js;
use crate::paths::resolve;
use crate::plan::{CapabilityNote, PlannedCall, Support, plan_call};
use crate::registry::{BUILTIN_AGENTS, adapter_for};
use crate::run::{CallOptions, call_agent};
use crate::spawn::CancelToken;
use crate::spec::AgentName;

mod contain;
mod inputs;
mod spec_file;

pub use contain::contained_path;
pub use inputs::{InputValue, Inputs, parse_inputs};
pub use spec_file::{
    ContextPart, PromptPart, ResolvedCall, RunFile, Unsupported, load_spec_file, parse_spec_text,
    resolve_call, substitute,
};

/// The run succeeded.
pub const EXIT_OK: i32 = 0;
/// The agent run failed.
pub const EXIT_AGENT_ERROR: i32 = 1;
/// A usage or spec error.
pub const EXIT_USAGE: i32 = 2;
/// Strict mode refused the call (approximated or dropped fields).
pub const EXIT_STRICT: i32 = 3;
/// SIGINT, SIGTERM or SIGHUP stopped the run; 128 + SIGINT whichever it was.
pub const EXIT_INTERRUPTED: i32 = 130;

/// The usage text, printed for `--help` and after a usage error.
pub const USAGE: &str = "usage: agent-call run <spec.yml|spec.json> [--agent <id>] [--root <dir>]
                     [--input name=value | name=@file]... [--explain] [--dry-run]

exit codes: 0 success, 1 the agent run failed, 2 usage or spec error,
            3 strict mode refused the call (approximated or dropped fields),
            130 interrupted by SIGINT, SIGTERM or SIGHUP
";

/// A problem with the command line, the spec file or its inputs. Exit code 2.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct UsageError {
    /// What is wrong.
    pub message: String,
}

impl UsageError {
    /// An error with this message.
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

/// Where [`main`] writes and what it runs against.
pub struct CliIo<'a> {
    /// The JSON result, and the usage text for `--help`.
    pub stdout: &'a mut dyn Write,
    /// Diagnostics: `--explain`, strict refusals, usage errors.
    pub stderr: &'a mut dyn Write,
    /// The directory relative paths are read from.
    pub cwd: PathBuf,
    /// Cancelled on SIGINT, SIGTERM or SIGHUP, so the agent's process group is
    /// stopped and the exit code is 130.
    pub cancel: CancelToken,
}

impl std::fmt::Debug for CliIo<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CliIo")
            .field("cwd", &self.cwd)
            .field("cancel", &self.cancel)
            .finish_non_exhaustive()
    }
}

/// Notes that make a call differ from what the spec asked for.
pub fn strict_violations(notes: &[CapabilityNote]) -> Vec<CapabilityNote> {
    notes
        .iter()
        .filter(|n| matches!(n.support, Support::Approximated | Support::Dropped))
        .cloned()
        .collect()
}

fn note_lines(notes: &[CapabilityNote], extra: &[Unsupported]) -> Vec<String> {
    notes
        .iter()
        .map(|n| format!("{} {}: {}", n.support.as_str(), n.field, n.detail))
        .chain(
            extra
                .iter()
                .map(|n| format!("dropped {}: {}", n.field, n.detail)),
        )
        .collect()
}

/// The plan as text for `--explain` and `--dry-run`: agent, argv, env var
/// names, notes. Never env values.
pub fn explain_text(planned: &PlannedCall, extra: &[Unsupported]) -> String {
    let mut lines = vec![
        format!("agent: {}", planned.agent),
        format!("argv: {}", js::stringify_ser(&planned.argv)),
    ];
    let mut names: Vec<&String> = planned.env.keys().collect();
    names.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    let names = names
        .iter()
        .map(|s| s.as_str())
        .collect::<Vec<_>>()
        .join(", ");
    lines.push(format!(
        "env: {}",
        if names.is_empty() { "(none)" } else { &names }
    ));
    lines.extend(env_policy_lines(&planned.spec));
    lines.push(format!(
        "prompt: {}",
        if planned.stdin.is_some() {
            "stdin"
        } else {
            "argv"
        }
    ));
    let notes = note_lines(&planned.notes, extra);
    lines.push(
        if notes.is_empty() {
            "notes: (none)"
        } else {
            "notes:"
        }
        .to_string(),
    );
    lines.extend(notes.iter().map(|n| format!("  {n}")));
    lines.join("\n") + "\n"
}

#[derive(Debug, Parser)]
#[command(
    name = "agent-call",
    disable_help_flag = true,
    disable_version_flag = true,
    no_binary_name = true,
    // An option given twice takes the last value, as in the TypeScript twin.
    args_override_self = true
)]
struct Args {
    #[arg(long)]
    agent: Option<String>,
    #[arg(long)]
    root: Option<String>,
    #[arg(long, action = clap::ArgAction::Append)]
    input: Vec<String>,
    #[arg(long)]
    explain: bool,
    #[arg(long = "dry-run")]
    dry_run: bool,
    #[arg(short = 'h', long)]
    help: bool,
    positionals: Vec<String>,
}

/// Runs `agent-call` with `args` (without the program name) and returns the
/// exit code: 0 success, 1 the agent run failed, 2 usage or spec error, 3
/// strict mode refused the call, 130 interrupted.
///
/// # Errors
/// An I/O error writing to `io.stdout` or `io.stderr`, or creating the call's
/// temp directory.
pub fn main(args: &[String], io: &mut CliIo<'_>) -> std::io::Result<i32> {
    match run(args, io) {
        Ok(code) => Ok(code),
        Err(Failure::Usage(err)) => {
            writeln!(io.stderr, "agent-call: {}", err.message)?;
            Ok(EXIT_USAGE)
        }
        Err(Failure::Io(err)) => Err(err),
    }
}

enum Failure {
    Usage(UsageError),
    Io(std::io::Error),
}

impl From<UsageError> for Failure {
    fn from(err: UsageError) -> Self {
        Self::Usage(err)
    }
}

impl From<std::io::Error> for Failure {
    fn from(err: std::io::Error) -> Self {
        Self::Io(err)
    }
}

fn run(args: &[String], io: &mut CliIo<'_>) -> Result<i32, Failure> {
    let parsed = Args::try_parse_from(args).map_err(|err| {
        let message = err.kind().as_str().map_or_else(
            || err.render().to_string(),
            |kind| {
                // clap's first line, without its "error: " prefix.
                let rendered = err.render().to_string();
                let first = rendered.lines().next().unwrap_or(kind).to_string();
                first.strip_prefix("error: ").unwrap_or(&first).to_string()
            },
        );
        UsageError::new(format!("{}\n{USAGE}", message.trim_end()))
    })?;
    if parsed.help {
        io.stdout.write_all(USAGE.as_bytes())?;
        return Ok(EXIT_OK);
    }
    let positionals = &parsed.positionals;
    if positionals.len() != 2 || positionals[0] != "run" {
        return Err(UsageError::new(USAGE).into());
    }
    let spec_path = &positionals[1];

    let root = resolve(&io.cwd, Path::new(parsed.root.as_deref().unwrap_or(".")));
    let file = load_spec_file(&resolve(&io.cwd, Path::new(spec_path)))?;
    let inputs = parse_inputs(&parsed.input, &io.cwd)?;
    let Some(agent_id) = parsed
        .agent
        .clone()
        .or_else(|| file.agent.clone())
        .or_else(|| file.setup_harness.clone())
    else {
        return Err(UsageError::new(
            "no agent: pass --agent, or set run.agent or setup.harness in the spec",
        )
        .into());
    };
    let Ok(agent) = agent_id.parse::<AgentName>() else {
        let names = BUILTIN_AGENTS.map(AgentName::as_str).join(", ");
        return Err(
            UsageError::new(format!("unknown agent \"{agent_id}\"; one of: {names}")).into(),
        );
    };
    let resolved = resolve_call(&file, &root, &inputs)?;
    let adapter = adapter_for(agent, crate::CommandOptions::default());
    let planned =
        plan_call(adapter.as_ref(), &resolved.spec).map_err(|e| UsageError::new(e.to_string()))?;

    if parsed.explain || parsed.dry_run {
        io.stderr
            .write_all(explain_text(&planned, &resolved.unsupported).as_bytes())?;
    }
    if file.strict {
        let bad = note_lines(&strict_violations(&planned.notes), &resolved.unsupported);
        if !bad.is_empty() {
            let listed = bad
                .iter()
                .map(|b| format!("  {b}"))
                .collect::<Vec<_>>()
                .join("\n");
            writeln!(
                io.stderr,
                "agent-call: strict mode refused the call:\n{listed}"
            )?;
            return Ok(EXIT_STRICT);
        }
    }
    if parsed.dry_run {
        return Ok(EXIT_OK);
    }

    let result = call_agent(
        adapter.as_ref(),
        &resolved.spec,
        CallOptions {
            cancel: Some(io.cancel.clone()),
            ..CallOptions::default()
        },
    )
    .map_err(|e| std::io::Error::other(e.to_string()))?;
    io.stdout
        .write_all((js::stringify_pretty(&result_json(&result, &planned)) + "\n").as_bytes())?;
    if io.cancel.is_cancelled() {
        return Ok(EXIT_INTERRUPTED);
    }
    Ok(if result.ok { EXIT_OK } else { EXIT_AGENT_ERROR })
}

/// The result as the CLI prints it: without `raw`, `planned` and `events`,
/// plus the agent and the notes.
fn result_json(result: &crate::AgentResult, planned: &PlannedCall) -> Value {
    let mut value = serde_json::to_value(result).unwrap_or(Value::Null);
    if let Some(map) = value.as_object_mut() {
        // `retain` keeps the order of the rest (`remove` may swap the last
        // key in, and `shift_remove` needs a newer serde_json than the floor).
        map.retain(|key, _| !matches!(key.as_str(), "raw" | "planned" | "events"));
        map.insert("agent".into(), Value::from(planned.agent.clone()));
        map.insert(
            "notes".into(),
            serde_json::to_value(&planned.notes).unwrap_or(Value::Null),
        );
    }
    value
}
