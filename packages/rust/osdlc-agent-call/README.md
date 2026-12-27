# osdlc-agent-call

One call spec for headless coding-agent CLIs, for Rust.

You describe a call once: the prompt, the permission posture, the context, the
output shape and the session. Each adapter turns that into a command line for
`claude`, `codex`, `agy`, `opencode`, `copilot`, `pi`, `qwen`, `droid`,
`agent` (Cursor) or `dsh` on a best-effort basis and records every
approximation as a capability note. `call_agent` runs the command with a
timeout and a per-stream output cap, in its own process group, and returns
the result normalized (final text, structured output, session id, token
usage, cost) with the raw output kept. On request the whole transcript is
also converted into one conversation model, `agent-conversation/1`.

This is the Rust twin of the npm package
[`@osdlc/agent-call`](https://github.com/osdlc/osdlc/tree/main/packages/ts/agent-call),
and shares its minor version, 0.20. That package's README is the full guide to
the call spec, the capability map per CLI and the security rules; they hold here
too. Every type serializes with the TypeScript field names, so a spec, a planned call, a
result or a conversation passes between the two as JSON. A shared
conformance suite checks that both give the same answers; see
[Parity with the TypeScript package](#parity-with-the-typescript-package).

The crate is published as `osdlc-agent-call` because `agent-call` belongs to
another crate. The library is imported as `osdlc_agent_call`, and the binary is
named `agent-call`.

## Install

```sh
cargo add osdlc-agent-call
```

Until its first release on crates.io, depend on it by path or git.

### Cargo features

- `cli` (on by default): the `agent-call run` command line, as the
  `agent-call` binary and the `osdlc_agent_call::cli` module. It brings in `clap`
  and the YAML reader (`yaml-splice`). A library user can leave both out:

  ```toml
  osdlc-agent-call = { version = "0.20", default-features = false }
  ```

## Quick start

```rust,no_run
use osdlc_agent_call::{AgentCallSpec, AgentName, CallOptions, CommandOptions, adapter_for, call_agent};

let adapter = adapter_for(AgentName::Claude, CommandOptions::default());
let spec = AgentCallSpec {
    timeout_ms: Some(120_000),
    ..AgentCallSpec::new("Summarize README.md in one sentence.")
};
let result = call_agent(adapter.as_ref(), &spec, CallOptions::default())?;
if result.ok {
    println!("{}", result.text);
} else if let Some(error) = &result.error {
    eprintln!("{error}");
}
# Ok::<(), osdlc_agent_call::CallAgentError>(())
```

`plan_call` gives the command line without running it:

```rust
use osdlc_agent_call::{AgentCallSpec, AgentName, CommandOptions, adapter_for, plan_call};

let adapter = adapter_for(AgentName::Codex, CommandOptions::default());
let planned = plan_call(adapter.as_ref(), &AgentCallSpec::new("hi"))?;
assert_eq!(planned.argv[..2], ["codex", "exec"]);
for note in &planned.notes {
    println!("{} ({}): {}", note.field, note.support.as_str(), note.detail);
}
# Ok::<(), osdlc_agent_call::PlanError>(())
```

`cargo run --example plan` prints the plan of one spec for every built-in
agent.

### Watching and stopping a run

`CallOptions` carries the per-run hooks:

- `on_output` gets each piece of output as it is read, as whole UTF-8
  characters tagged with its stream. Nothing past `max_output_bytes` is
  delivered.
- `on_spawn` gets the pid and the argv (temp-file paths filled in) once the
  agent started.
- `cancel` takes a `CancelToken`. Cancelling it stops the agent's process
  group; the result is `ok: false` with reason `timeout` and detail
  `aborted by the caller`.
- `groups` takes the `command_seam::ProcessGroups` handle the agent's group
  registers with. Call `stop_on_signals()` on it once in the host, and
  SIGINT, SIGTERM or SIGHUP stop a running agent.

A callback that panics is caught: it is not called again for that run, and
the run carries on.

### Judging text you do not trust

`locked` holds a read-only call to a posture that is safe over a repository
someone else wrote. The agent has only the tools that read files, inside the
working directory, and loads no settings, hooks, MCP servers, plugins or skills.
Only claude can hold to it. Every other agent, and every field that would loosen
it, is a `PlanError::LockedRefused`. The TypeScript README has the full rules,
under the same heading.

```rust
use osdlc_agent_call::{
    AgentCallSpec, AgentName, BASELINE_ENV, CommandOptions, InheritEnv, PermissionMode,
    PermissionSpec, adapter_for, plan_call,
};

let judge = AgentCallSpec {
    permissions: Some(PermissionSpec {
        mode: Some(PermissionMode::ReadOnly),
        locked: Some(true),
        deny_tools: Some(vec!["Read(./.git/**)".into(), "Read(.env)".into()]),
        ..PermissionSpec::default()
    }),
    // `LC_*` is a prefix: every name that starts with `LC_`.
    inherit_env: Some(InheritEnv::only(
        BASELINE_ENV.iter().copied().chain(["LC_*", "ANTHROPIC_API_KEY"]),
    )),
    ..AgentCallSpec::new("Does this change keep the documented behaviour?")
};
let claude = adapter_for(AgentName::Claude, CommandOptions::default());
assert!(plan_call(claude.as_ref(), &judge)?.argv.contains(&"--restricted".to_string()));
let codex = adapter_for(AgentName::Codex, CommandOptions::default());
assert!(plan_call(codex.as_ref(), &judge).is_err());
# Ok::<(), osdlc_agent_call::PlanError>(())
```

### Your own runner

`CallOptions::runner` takes a `command_seam::CommandRunner`, for a host that
starts every process through its own, or a test that starts none. `call_agent`
still plans, writes the temp files, builds the environment and reads the output.
The runner gets the whole command line, with the binary as an absolute path, so
it must not be bound to a binary as `SpawnRunner` is.

```rust
use command_seam::{CommandResult, testing::FakeRunner};
use osdlc_agent_call::{AgentCallSpec, CallOptions, CommandOptions, call_agent, claude_adapter};

let runner = FakeRunner::from_fn(|argv, _options| {
    assert_eq!(argv[0], "/opt/claude");
    Some(CommandResult::exited(0).stdout(r#"{"result":"pong"}"#))
});
// A binary given as a path is not looked up, so the test needs no claude.
let claude = claude_adapter(CommandOptions::binary("/opt/claude"));
let options = CallOptions { runner: Some(&runner), ..CallOptions::default() };
let result = call_agent(&claude, &AgentCallSpec::new("ping"), options)?;
assert_eq!(result.text, "pong");
# Ok::<(), osdlc_agent_call::CallAgentError>(())
```

A runner with no `run_observed` of its own gives `on_output` each stream once,
when the run ends, and `cancel` does not reach a run in progress.

### Command line

```sh
agent-call run .github/agents/pr-answer.yml --input pr=42 --input request=@req.txt
```

The spec file (YAML or JSON), the options (`--agent`, `--root`, `--input`,
`--explain`, `--dry-run`), strict mode, the JSON on stdout and the exit codes
(0 ok, 1 the agent failed or the output could not be written, 2 a usage or spec
error, 3 a strict refusal, 130 stopped by SIGINT, SIGTERM or SIGHUP) are the
TypeScript `agent-call run`'s; see its README.
`osdlc_agent_call::cli::main` runs the same command line in process, with the
output streams, the working directory and a cancel token passed in.

### Reading a session id back

`session_id_from_argv(tool, argv)` is the inverse of the session flags the
adapters and `interactive_argv` write: the id a command line opens or
resumes, or `None`. It reads `--session-id <id>`, `--resume=<id>` and `-r <id>`
for claude, `resume <id>` for codex, `--resume` and `--new-session-id` for
cursor, `--session` and `-s` for opencode and `--session-id` or `--session` for
pi. A command line that forks (`--fork-session`, `--fork`) gives `None`, since the id on it
is the parent's, as does a value that is not an id there (a picker, a session
name, a pi session file). Use it on the command line of a process found
running. The id is borrowed from `argv`.

```rust
use osdlc_agent_call::session_id_from_argv;

let argv = ["claude", "--model", "sonnet", "-r", "0b9f6c1e-2a4d-4c8e-9f3a-7d5e1b2c3a4f"];
assert_eq!(
    session_id_from_argv("claude", &argv),
    Some("0b9f6c1e-2a4d-4c8e-9f3a-7d5e1b2c3a4f"),
);
assert_eq!(session_id_from_argv("pi", &["pi", "--session", "chat.jsonl"]), None);
```

## Module map

The TypeScript modules map to these items. Names are snake_case; types keep
their names.

| TypeScript | Rust |
| --- | --- |
| `spec.ts` | `AgentCallSpec` and its parts (`PermissionSpec`, `ContextSpec`, `OutputSpec`, `SessionSpec`, `McpSpec`, `PluginSpec`, `Limits`, `InheritEnv`), `AgentName` |
| `plan.ts` | `plan_call`, `PlannedCall`, `CapabilityNote`, `Support`, `TempFile`, `TMP_TOKEN`, `ProjectFileEdit` |
| `adapters/*.ts` | `claude_adapter` … `deepseek_adapter` with their `*AdapterOptions`, the `AgentAdapter` trait, `ParsedOutput`, `RawProcessOutput` |
| `adapters/custom.ts`, `adapters/template.ts` | `custom_adapter`, `template_adapter`, `template_refusal` |
| `registry.ts` | `adapter_for`, `BUILTIN_AGENTS`, `detect_agents`, `AgentAvailability` |
| `run.ts`, `spawn.ts` | `call_agent`, `CallOptions`, `AgentResult`, `CallError`, `CallErrorReason`, `CancelToken` |
| `env.ts` | `BASELINE_ENV`, `child_env`, `missing_path_reason`, `env_policy_lines` |
| `failure.ts`, `parse.ts` | `classify_failure`, `ClassifyOptions`, `FailureCause`, `parse_output`, `ParseOptions` |
| `conversation.ts` | `Conversation`, `ConversationMessage`, `Part`, `Role`, `Usage`, `CONVERSATION_SCHEMA`, `assistant_text`, `tool_calls` |
| `model-args.ts` | `model_args`, `model_args_refusal`, `ModelChoice` |
| `models.ts` | `osdlc_agent_call::models`: `EFFORT_LEVELS`, `EffortLevel` |
| `interactive.ts` | `interactive_argv`, `has_interactive_argv`, `claude_session_argv`, `claude_resume_argv`, `claude_hook_settings`, `CLAUDE_HOOK_EVENTS`, `claude_plugin_argv`, `claude_resume_flag` |
| `session-argv.ts` | `session_id_from_argv` |
| `keys.ts` | `parse_key_list`, `KeyRing`, `call_with_keys`, `KeyedCall`, `RetiredKey`, `RetireCause` |
| `cli/*.ts` | `osdlc_agent_call::cli` (feature `cli`) and the `agent-call` binary |

The failure reasons are `CallErrorReason`, a `#[non_exhaustive]` enum with
the TypeScript spellings (`spawn-failed`, `timeout`, `nonzero-exit`,
`agent-error`, `output-limit`). Errors that stop a call before it runs are
`Err` values (`CallAgentError`, `PlanError`, `TemplateError`,
`InteractiveError`, `ModelArgsRefused`), where the TypeScript package throws.

## Parity with the TypeScript package

Both packages run one conformance suite, `packages/conformance/agent-call/`
in the [osdlc/osdlc](https://github.com/osdlc/osdlc) repository: one file per
section, over 4,600 cases. The TypeScript package writes the expected
answers; this crate's `tests/conformance.rs` runs every case and compares.
It covers planning for every adapter and its options (argv, stdin, prompt,
env, cwd, output format, temp files, project-file edits and notes), output
parsing per adapter and format, failure classification, the conversation
model, model and effort arguments, template adapters, interactive argv and
the claude helpers, the child environment, the output cap, the detect
version rule, and the command line's spec-file reader, inputs, path
containment and dry runs. The suite's README lists what it leaves out, which
is mostly the parts that need a real process: spawning, timing, signals and
the cursor lock. The crate's own tests cover those against real processes on
unix.

### What only this crate has

- `ClassifyOptions::at(now).in_zone(zone)`: the time and the time zone a
  rate-limit reset time is read in. The TypeScript package reads the clock
  and the host's time zone.
- `CancelToken` and `CallOptions::groups` in place of an `AbortSignal` and the
  global group registry.
- `CallOptions::runner`: a call on the caller's own `CommandRunner`.
- `AgentResult` dereferences to its `ParsedOutput`, so `result.text` works
  as the flattened TypeScript object does.

### Known differences

- Text from the operating system differs: the detail of `spawn-failed`, a
  file that cannot be read, and the refusal when the host is stopping
  (`not started: the host is stopping (…)`).
- Output that is not valid UTF-8 is decoded lossily, as Node.js does, but a
  parser that throws in TypeScript may panic here. The panic is caught, with
  the same result: `agent-error` from `call_agent`, an empty `text` from
  `parse_output`.
- Half of a character that is two UTF-16 units, such as an emoji, written as an
  escape (`\ud83d` with no second half) reads as U+FFFD in an agent's output,
  since a Rust string cannot hold it.
- When the agent's process exits but one it started still holds its output open,
  the call returns about a second later with the output read so far. The
  TypeScript package waits for the output to close, or for the timeout to stop
  the group.
- JSON numbers go through `serde_json`, so an integer outside `i64`/`u64`
  becomes a float where JavaScript keeps a double throughout.
- `timeout_ms` and `max_output_bytes` are `u64`, `limits.max_turns` is `u32`:
  a fractional, negative or NaN value is refused when the spec is read, where
  TypeScript checks it at call time. `max_output_bytes: Some(0)` is
  `CallAgentError::InvalidMaxOutputBytes`.
- The failure phrases and the spec-file placeholders are matched with the
  `regex` crate, through a translation of the TypeScript patterns.
  Case-insensitive matching folds by Unicode rules.
- deepseek resolves relative `context.dirs` with POSIX path rules on every
  platform.
- `call_with_keys` takes the run as a closure returning `Result`, so an `Err`
  from it stops the call and is returned as it is, as a rejection is in
  TypeScript. `parse_key_list` takes `Option<&str>` where TypeScript takes
  `string | null | undefined`.
- `claude_resume_argv` takes a typed spec, so the TypeScript checks of a
  wrongly typed argument have no counterpart.
- On a platform without unix signals the cursor lock treats every recorded
  pid as alive, so a stale lock that records one is never taken over and has to
  be deleted by hand. A lock record whose pid is `null` is reported without a
  pid.
- The cursor lock keeps its own protocol (`<file>.agent-call.lock`), the
  TypeScript package's, so a Rust and a Node.js call take turns on one
  `.cursor/cli.json`. That is why it does not use `osdlc-file-lock`.
- The command line: argument errors are clap's text (the exit code, stdout and
  the usage text after the message are the same); YAML is read with
  `serde-saphyr`, whose error text differs from the `yaml` package's, and a few
  rare forms read differently (`0b11` is a number here; the docs of
  `yaml_splice::read::to_json` list them); the keys of the JSON on
  stdout follow the struct order. A second SIGINT, SIGTERM or SIGHUP ends the
  binary at once, and an agent that ignores SIGTERM can outlive it. Paths are
  contained the way the TypeScript `cli/contain.ts` does, not with `path-guard`,
  whose lexical rules refuse `a/../b`.
  `osdlc-cli-tool` is not used because its exit-code table differs from
  `agent-call run`'s.

## Stability

The crate stays on 0.x and is numbered with its TypeScript twin. A breaking
change ships only in a new 0.x minor release, with a CHANGELOG entry. The
items the TypeScript README calls experimental (`model_args`,
`template_adapter`, `classify_failure`, `parse_output`, `interactive_argv`,
the claude helpers, `session_id_from_argv` and the key ring: `parse_key_list`,
`KeyRing`, `call_with_keys` and their types) are experimental here too and may change in any
minor release. `osdlc_agent_call::__conformance` is hidden, not part of the API,
and may change in any release.

## Platforms

Linux and macOS are supported and tested. The crate builds on Windows, where
it is untested: the agent runs without a process group, so a timeout or a
cancel stops the direct child only and a grandchild can outlive it, and
`on_output` gets each stream once when the run ends instead of as it is
read. The `PATH` lookup uses absolute `PATH` entries only on every platform.
The minimum supported Rust version is 1.89.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT License](LICENSE-MIT), at your option.
