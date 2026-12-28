# agent-call

One call spec for headless coding-agent CLIs: planning a call for each
built-in adapter, reading its output, classifying a failure, the
`agent-conversation/1` model, model and effort arguments, template adapters,
interactive launches, the child environment, the output cap, agent detection
and the `agent-call run` command line.

| Implementation | Language | Directory |
|---|---|---|
| `@osdlc/agent-call` (reference) | TypeScript | `packages/ts/agent-call` |
| `osdlc-agent-call` | Rust | `packages/rust/osdlc-agent-call` |

The suite is split into one file per section, because it is several MB as
one file. A file holds one section, named as the file is (`plan.json` holds
`plan`). Write a new case's `input` by hand, then run

```sh
pnpm --filter @osdlc/agent-call build
pnpm --filter @osdlc/agent-call conformance:write
```

to write its `expect` or `error`. Never write either by hand. The generator
runs the built `dist/`, so build first. Both runners fail on a section file
they do not run, and on a case they skip without a `platforms` or `skip`
reason.

## Sections

| Section | What it checks |
|---|---|
| `plan` | `planCall` for every built-in adapter with its factory options: argv, stdin, prompt, env, cwd, output format, temp files, project-file edits (as data) and notes |
| `custom_plan` | `customAdapter` with fixed argument builders |
| `template`, `template_refusal` | `templateAdapter` and `templateRefusal` |
| `adapter_command` | each adapter's name, binary and command prefix |
| `parse_result`, `to_conversation` | each adapter's parser and transcript conversion, over the outputs the TypeScript tests use plus empty and malformed output |
| `parse_output` | `parseOutput` per adapter and format |
| `classify_failure` | `classifyFailure`, with reset times read at a pinned `now` in UTC |
| `assemble_result` | a finished run turned into the `AgentResult`: which error, its cause, the conversation |
| `call_agent_refusal` | specs `callAgent` refuses before it plans |
| `conversation_helpers` | `assistantText` and `toolCalls` |
| `model_args` | `modelArgs` and `modelArgsRefusal` |
| `interactive_argv`, `claude_helpers` | `interactiveArgv`, `hasInteractiveArgv` and the claude session, resume, hook and plugin helpers |
| `session_id_from_argv` | `sessionIdFromArgv` over the command lines the adapters plan, the interactive helpers write and the corpus states, and the forms a person types |
| `parse_key_list`, `key_ring` | `parseKeyList`, and `callWithKeys` over one `KeyRing` across several calls, with each run's result given by the case: which key each run gets, which keys are retired and when nothing runs |
| `constants` | `BUILTIN_AGENTS`, `BASELINE_ENV`, `TMP_TOKEN`, `EFFORT_LEVELS`, `CONVERSATION_SCHEMA`, `CLAUDE_HOOK_EVENTS` |
| `child_env`, `missing_path`, `env_policy_lines` | the agent's environment, the refusal when a trimmed environment leaves no `PATH`, and the plan's policy lines |
| `cursor_tool_map`, `project_file_content` | the cursor permission rules and the `.cursor/cli.json` text a call holds |
| `output_cap` | one stream decoded as it arrives, with the per-stream byte cap cut back to a character boundary |
| `detect_rule` | what `detectAgents` reports from a `--version` output, including cursor's date-stamped-version rule |
| `cli_spec_file`, `substitute`, `parse_inputs`, `resolve_call`, `contained_path` | the command line's spec-file reader, placeholders, `--input` arguments, prompt and context resolution, and path containment |
| `explain_text`, `strict_violations`, `cli_main` | `--explain` text, strict mode, and whole `agent-call` runs that spawn no agent |

Each section's `description` says what its inputs mean.

## Where the inputs come from

The `plan`, `parse_result`, `to_conversation`, `parse_output`,
`classify_failure` and `assemble_result` inputs were captured from the
TypeScript package's own tests (every spec they plan and every output they
parse), then extended with one spec per capability-map row, each factory
option, and empty and malformed output in each format. The rest are written
for the suite. A deepseek spec with a relative `context.dirs` entry carries a
`cwd`, so the case does not depend on where the runner runs.

## Comparison

- Numbers compare by value: the TypeScript writes `15` where serde writes
  `15.0`.
- Reset times are read at `2026-10-07T12:00:00Z` in UTC, unless a case gives
  its own `now`.
- In the scratch sections (`parse_inputs`, `resolve_call`, `contained_path`,
  `cli_main`) the scratch directory reads `<dir>` and an operating-system
  error text reads `<os error>`, since each runtime words it differently.
- `cli_spec_file`: a text the YAML or JSON parser cannot read compares the
  kind only (`usage_error`); the message after `cannot parse spec: ` is the
  parser's own.
- `cli_main`: a case with `argvError` set is a command line the argument
  parser rejects. It compares the exit code and stdout, and that stderr
  starts with `agent-call: ` and ends with the usage text; the message
  between is the parser's own.

## Error kinds

The TypeScript package throws untyped errors in several places. The runner
maps each to a snake_case kind, and the Rust crate returns the matching
error:

| Kind | TypeScript | Rust |
|---|---|---|
| `usage_error` | `UsageError` (command line) | `cli::UsageError` |
| `not_a_json_object` | `ProjectFileError` | `NotAJsonObject` |
| `invalid_max_output_bytes` | `RangeError` starting `maxOutputBytes` | `CallAgentError::InvalidMaxOutputBytes` |
| `needs_prompt_slot` | `Error` "…: promptVia 'argv' needs a {prompt} slot" | `TemplateError::NeedsPromptSlot` |
| `prompt_slot_on_stdin` | `Error` "…: promptVia 'stdin' cannot have a {prompt} slot" | `TemplateError::PromptSlotOnStdin` |
| `template_refused` | `Error` "…: its headless template …" at plan time | `PlanError` from a template adapter |
| `locked_refused` | `Error` "…: permissions.locked …" at plan time | `PlanError::LockedRefused` |
| `no_interactive_launch` | `Error` "… has no interactive launch" | `InteractiveError::NoInteractiveLaunch` |
| `model_args_refused` | `Error` with the text `modelArgsRefusal` gives | `ModelArgsRefused` |
| `parse_error` | an adapter parser that throws (no case does today) | — |

Messages compare as text, except where the Comparison rules above say.

## Not in the suite

- Spawning a process: `callAgent` itself, the timeout and its SIGTERM then
  SIGKILL, the process group, cancellation, signal forwarding, the
  `onOutput` and `onSpawn` callbacks, temp-file read-back and `detectAgents`'
  probes. They need real processes and timing; each implementation tests them
  in its own tests (`tests/call_agent.rs` and `tests/cli.rs` in the crate).
  The pure parts are here: `assemble_result`, `child_env`, `missing_path`,
  `output_cap` and `detect_rule`.
- The cursor lock file and its stale-lock recovery: they race other
  processes and read pids. `project_file_content` covers the text written.
- Values only TypeScript can express: fractional, negative or non-number
  `maxOutputBytes` and `timeoutMs`, and wrongly typed arguments. The Rust
  types refuse them when a spec is read.
- The temp-file name check (a name that would escape the temp dir), which
  throws before anything runs; the crate tests it on its own.
- The scratch sections on Windows: they read and print paths with `/`, so
  their cases are `platforms: ["unix"]`.
- The live smoke tests against installed CLIs.
