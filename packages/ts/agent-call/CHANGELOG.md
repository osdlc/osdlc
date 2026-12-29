# @osdlc/agent-call

## [Unreleased]

## [0.20.0] - 2026-12-28

### Changed

- edb1107: `permissions.locked` holds a `read-only` call to a locked-down posture, for an agent that judges text or a repository you do not trust: only the tools that read files, inside the working directory, with no settings files, hooks, MCP servers, plugins or skills. It is never approximated. Planning throws for an agent that cannot hold to it (only claude can), for a field that would loosen it, and for a context file the agent could not read. The `agent-call run` spec file takes it too.

  `inheritEnv` and `unsetEnv` take a prefix: an entry that ends in `*`, such as `LC_*`, matches every name that starts with it.

## [0.19.2] - 2026-12-25

### Changed

- Updated dependencies:
  - @osdlc/command-seam@0.16.3

### Fixed

- 4d97782: how MCP servers reach codex, and the usage text.

  - A server whose name has anything but ASCII letters, digits, `-` and `_`, such as `my.docs`, is skipped and named in the `mcp.servers` note, which is `dropped` when no server is left. codex splits the name at each `.` and starts no server with such a name, so the call used to pass it a broken setting.
  - A key of a table in a server's entry, such as an `env` name, is quoted when it has a dot, a space or another character that a bare TOML key cannot have. codex used to read the table as something else.
  - `agent-call --help` says that SIGHUP, such as a closed terminal, also exits 130.
- 7e0c878: cursor drops an allow entry that names a bare command with no trailing `*`, such as `Bash(git)`, with a note. It used to become `Shell(git)`, which allows every git command.
- 7e0c878: `agent-call run` refuses three kinds of spec path that it used to accept: a link that leaves `--root` by a `..` after another link in its target, a link that cannot be resolved, and a path whose real path is too long to name or names nothing though the file opens.

## [0.19.1] - 2026-12-23

### Changed

- 637c343: Four fixes, and corrections to the README and TSDoc.

  - `callAgent` passes the right temp-file paths when the temp directory's path holds a `$` pair such as `$$` or `$&`. The agent used to get a path that does not exist.
  - `agent-call run` stops the agent on SIGHUP too, such as when its terminal closes, and exits 130. The agent used to keep running.
  - When a write of `agent-call run`'s output fails, such as to a closed pipe, it stops an agent still running and exits 1, or 130 when a signal came first. It used to end with an uncaught `EPIPE` or `EIO`, which could leave the agent running.
  - `sessionIdFromArgv` returns `null` for a tool named like an inherited property (`constructor`, `toString`) instead of throwing.

  The TSDoc of `AgentCallSpec.inheritEnv` now gives the order the code follows: a variable an adapter sets for a spec field, such as `OPENCODE_PERMISSION` for `permissions.mode`, wins over the same name in `env`.
- Updated dependencies:
  - @osdlc/command-seam@0.16.1

## 0.19.0

### Minor Changes

- c2736a4: Several API keys for one agent, tried in order. `parseKeyList(value)` splits a
  value such as a CI secret set to `work-key,personal-key` on commas and ASCII
  whitespace. A `KeyRing` holds the keys for one environment variable, and
  `callWithKeys(ring, spec, call)` runs `call` with the first key that still works
  set in `spec.env`. A run that fails with `error.cause` `auth` or `quota` retires
  its key for the ring's life and runs again with the next; any other result, a
  rate limit included, is returned as it is. `KeyedCall` says which key ran, which
  keys the call passed over (by position, never the key) and whether every key is
  retired. Experimental. The Rust twin `osdlc-agent-call` gains the same as
  `parse_key_list`, `KeyRing` and `call_with_keys`, and the conformance suite gains
  the `parse_key_list` and `key_ring` sections.

## 0.18.0

### Minor Changes

- 1bc5229: **Breaking:** `ClaudeLaunchFlags.harnessSessionId` is now `conversationId`.
  
  The flag that presets Claude Code's session id (`--session-id`) is named for what the value is: the id of the conversation, which `sessionIdFromArgv` reads back. There is no alias.

## 0.17.0

### Minor Changes

- e798e91: `sessionIdFromArgv(tool, argv)` reads the session id back from a CLI's command line.
  
  It is the inverse of the session flags the adapters and `interactiveArgv` write: `--session-id <id>` and `--resume=<id>` for claude, `resume <id>` for codex, `--resume` and `--new-session-id` for cursor, `--session` for opencode, `--session-id` and `--session` for pi. It returns `null` when the line names no session, when what follows the flag is not an id (a picker, a session name, a file path), and for a command line that forks a session, since the id on it is the parent's. `pi --session` also takes the start of an id, which is returned as written. Use it on the command line of a process found running. Experimental.

## 0.16.0

### Minor Changes

- cd3c10f: `ClaudeSessionFlags` gains `allowedTools`: the tools an interactive claude session may use in every turn without asking. `claudeSessionArgv` passes them as one comma-joined `--allowedTools` value, before `--append-system-prompt`, and `claudeResumeArgv` passes them again on resume, since claude does not keep them with the session. An empty list adds no flag. Existing calls are unchanged.

## 0.15.1

### Patch Changes

- Updated dependencies [9c11a22]
  - @osdlc/command-seam@0.16.0

## 0.15.0

### Minor Changes

- fa8118b: New experimental `interactiveArgv(tool, spec)`: the command line of an interactive session (claude, codex, cursor, pi, opencode), with the first message guarded behind `--`, beside the headless adapters. `hasInteractiveArgv` says which tools have one. Claude's session flags move here too: `claudeSessionArgv`, `claudeResumeArgv`, `claudeHookSettings`, `CLAUDE_HOOK_EVENTS` and the `ClaudeSessionFlags`, `ClaudeLaunchFlags` and `InteractiveSpec` types. Existing calls are unchanged.
- 63b5800: Add `permissions.tools`, the exact set of built-in tools (claude `--tools`, `--tools ""` for `[]`; dropped on the other adapters), also read from a run spec's `permissions.tools`. Add the `onSpawn` run option, called once after the process starts with its `pid` and `argv`.

### Patch Changes

- Updated dependencies [6d37030]
  - @osdlc/command-seam@0.15.1

## 0.14.0

### Minor Changes

- 6c329b7: The spec can now control what the agent process inherits. `unsetEnv` names variables the child must
  not get, such as `GH_TOKEN` and `GITHUB_TOKEN`. `inheritEnv` (default `'all'`) can be a list, so the
  child inherits only those parent variables. `BASELINE_ENV` is a new export listing the names a CLI
  usually needs; it is never added for you, so spread it into the list. A bare binary name with no
  `PATH` in the child fails with `spawn-failed`. The two fields are library-only for now: the CLI spec
  file does not accept them yet. Existing calls are unchanged.

## 0.13.0

### Minor Changes

- 9a1d13c: A failed run now says why. `CallError.cause` (experimental) is `{ kind: 'auth' }`, `{ kind: 'rate-limit', resetAt, limit }` or `{ kind: 'quota' }` when the adapter can tell, and `AgentAdapter` gains an optional `classifyFailure`. The claude, codex and cursor adapters implement it. The cursor out-of-credit wording is an unverified guess.
  
  Two new experimental functions serve a caller that spawned the CLI itself: `classifyFailure(agent, output, { now })` returns the cause of a failed run, and `parseOutput(agent, stdout, format, options)` returns the same fields as `parseResult` without a `PlannedCall`, with `model` read from claude's `modelUsage`. Both take an adapter or a built-in agent name and never throw.

## 0.12.0

### Minor Changes

- 20dfeb4: The adapters' binary names, flags and permission-mode arguments are now asserted against the harness knowledge file by a test. Fixes the research showed wrong: Antigravity passes `context.dirs` with `--add-dir` and `permissions.mode: edits` with `--mode accept-edits`; dsh passes `context.dirs` with `--add-dir`, no longer restates the `{{cwd}}` persona suffix that fails prompt assembly (dsh headless runs no longer get the "Your working directory is {{cwd}}" persona clause), resolves relative `context.dirs` to absolute paths for `--add-dir`, and says its read-only mode needs a configured preset (dsh ships none); opencode 2.x has no `--variant`, so `opencodeAdapter({ version: '2.x' })` sends the effort as a `#variant` suffix on `--model`. Without `version` opencode keeps `--variant`.

## 0.11.0

### Minor Changes

- e1a5941: The agent's process group is now registered with `@osdlc/command-seam`. A host that calls `installGroupSignalForwarding()` once has SIGINT, SIGTERM and SIGHUP kill the agent (and what it started) before the host exits; before, the agent, in its own group, outlived a Ctrl-C or kill of the host unless the host passed a `signal`. Once such a signal has been forwarded, `callAgent` starts no agent and resolves `ok: false` with reason `spawn-failed`. Passing `signal` still works, and the timeout and abort kills are unchanged.

### Patch Changes

- Updated dependencies [e1a5941]
  - @osdlc/command-seam@0.15.0

## 0.10.0

### Minor Changes

- 3a8af1e: cursor: `permissions.allowTools` and `permissions.denyTools` now take effect. The adapter maps tool names (`Read`, `Edit`, `Bash(git:*)`, `mcp__server__tool`, cursor-form rules) to cursor permission rules and writes them to `.cursor/cli.json` in the working directory for the length of the call, then restores the original file. Existing `permissions.deny` entries in the file are kept and the call's denies are added; the call's `allow` replaces the file's. A second cursor call in the same directory is refused while one runs; a stale lock from a killed run is recovered. `PlannedCall.projectFiles` shows the planned file edit. Unmappable names are dropped with a note.
- 3d4a6d7: Add an `agent-call run` command that runs one call from a YAML or JSON spec file: prompt parts from files, text with `{{input}}` placeholders and `--input` values, context files, `--explain` and `--dry-run`, and a `strict` mode that refuses approximated or dropped fields. Paths are confined to `--root`. The library import is unchanged; the package gains a second runtime dependency, `yaml`, loaded only by the command. The spec gains `limits.maxTurns`, a turn limit: native on claude (`--max-turns`) and qwen (`--max-session-turns`), dropped with a note elsewhere. `run.maxTurns` in a spec file maps to it.

### Patch Changes

- 6422022: Make `agent-call run` forward SIGINT and SIGTERM to the agent run, so interrupting the command kills the agent's process group instead of leaving it running. An interrupted run exits 130.

## 0.9.0

### Minor Changes

- da5e6a3: Behaviour change (stricter): a bare agent binary name (`claude`, `codex`, ...) is now looked up on the absolute entries of the child's `PATH` only, and the absolute path found is spawned. A relative or empty `PATH` entry (`.`, `bin`, `a::b`) is skipped, so an agent binary planted in the call's `cwd`, such as a pull request's checkout, is no longer run in place of the installed one. A name found only that way, or not at all, resolves `ok: false` with reason `spawn-failed` and a detail saying relative and empty `PATH` entries are skipped. A binary given as a path is still run as given. `detectAgents` probes through the same lookup.
  New runtime dependency: `@osdlc/command-seam`, whose `which` does the lookup (with `PATHEXT` on Windows).

### Patch Changes

- Updated dependencies [da5e6a3]
  - @osdlc/command-seam@0.14.0

## 0.8.0

### Minor Changes

- b835ae4: An argument list Node rejects before it starts anything (a NUL byte in argv or env, say) now resolves the call as a spawn failure, the same as a missing binary, instead of throwing. A `timeoutMs` of `Infinity` now means no timeout, and a value above 2^31-1 ms is capped at that; before, either killed the agent at once.

## 0.7.1

### Patch Changes

- fb712e0: Make every package follow the same conventions. The published manifests and READMEs change; the runtime code and the `dist/` files do not.
  
  - `author` is `sksizer` in every manifest (`@osdlc/typed-gh` had none).
  - `engines.node` is no wider than any dependency's. `@osdlc/typed-gh` and `@osdlc/code-host` now declare `^22.22.2 || ^24.15.0 || >=26.0.0`, the range of `@osdlc/typed-git` and its dependency `hosted-git-info`. `@osdlc/cli-tool` and `@osdlc/trust-repo` declare `>=22`, not `>=22.18`: a `dist/` install needs no TypeScript stripping.
  - `@osdlc/tsconfig` and `@osdlc/prettier-config` are ESM with `sideEffects: false`, and ship SECURITY.md and CONTRIBUTING.md. `@osdlc/prettier-config` has an `exports` map (`.` is `index.json`) in place of `main`.
  - Every README has `## Install` and `## Licence` sections, and every CHANGELOG starts `# @osdlc/<name>`.
  - `@osdlc/color` and `@osdlc/markdown-contract` no longer set a coverage threshold.
  - `@osdlc/yaml-splice` reaches its WebAssembly glue through a `#wasm` entry in `imports`. The shipped `dist/` files are the same.

## 0.7.0

### Minor Changes

- 2824994: `customAdapter` takes a `command` option, as the built-in adapters do: an argv prefix that replaces `binary` when it has at least one element (an empty array is ignored). `planned.argv` starts with it, `binary` is its first element, and `binary` now defaults to `name`. The adapter's `command` is set, so `detectAgents` probes the whole prefix.
  
  `detectAgents` counts `agent`, the default cursor adapter's binary, as the Cursor CLI only when its version is date-stamped, such as `2026.10.01-abc123`, because `agent` is a generic name. Otherwise it tries `cursor-agent`, the CLI's other install name. `AgentAvailability` gains `command`: the command that answered, when available, which `cursorAdapter({ command })` takes.
  
  A claude-style json envelope that is valid JSON but not an object (`42`, `null`, a string) is now an error result ("no parseable envelope") for claude, cursor, qwen and droid, where before it read as a successful empty answer.
  
  - **Breaking:** `customAdapter` now sets `AgentAdapter.command`, so an adapter copied with only a new `binary` (`{ ...customAdapter(options), binary }`) probes the original command in `detectAgents`. Pass `binary` or `command` to `customAdapter` instead.
  - **Breaking:** `detectAgents` reports the default cursor adapter unavailable when `agent --version` does not print a date-stamped version and `cursor-agent` is not installed, where before any `agent` that exited 0 counted.

## 0.6.0

### Minor Changes

- 0972a45: **Breaking:** `AgentName` and `BUILTIN_AGENTS` gain six built-in agents:
  `copilot` (GitHub Copilot CLI), `pi`, `qwen` (Qwen Code), `droid` (Factory
  Droid), `cursor` (Cursor CLI) and `deepseek` (DeepSeek Harness, `dsh`). Each
  has an adapter factory and options type (`copilotAdapter`, `piAdapter`,
  `qwenAdapter`, `droidAdapter`, `cursorAdapter`, `deepseekAdapter`), and takes
  `binary` or a `command` prefix like the other four. An exhaustive `switch`
  over `AgentName` needs the new cases. Their `effort` handles the `none` and
  `minimal` levels: copilot takes both, pi and DeepSeek Harness have an `off`
  level for `none`, and the others raise `none` and `minimal` to `low`. The README's
  capability map lists every mapping.
  
  The conversation of a claude run no longer lifts sub-agent events (those with
  a `parent_tool_use_id`) into the main thread; they stay in `raw`.

## 0.5.0

### Minor Changes

- 778129e: The built-in adapters take a `command` option: the command to run as argv, for an agent that runs through a launcher or needs arguments before the adapter's own, such as `['npx', '-y', '@anthropic-ai/claude-code']` or `['codex', '--profile', 'work']`. It replaces `binary` when it has at least one element, and an empty array is ignored. `planned.argv` starts with it, `adapterFor` passes it through, and `detectAgents` runs it with `--version` appended. `AgentAdapter` gains an optional `command` field, which the built-in adapters always set; `binary` is its first element.
  
  - **Breaking:** `detectAgents` probes `command` when it is set, so an adapter copied with only a new `binary` (`{ ...claudeAdapter(), binary: '/opt/claude' }`) now probes the original command, where before it probed the copy's `binary`. Pass `binary` or `command` to the factory instead.
- 778129e: Add `maxOutputBytes` to `AgentCallSpec`: a cap on the bytes read from each output stream, stdout and stderr. It counts the bytes the agent wrote, so output that is not valid UTF-8 can decode to a longer string. A stream that passes it stops the agent's process group as a timeout does (SIGTERM, then SIGKILL after 5s), and `callAgent` resolves `ok: false` with the new `CallError` reason `output-limit`, whose `detail` names the stream. The output read so far stays in `raw`, truncated to the cap on a UTF-8 character boundary, and the new `RawProcessOutput.outputLimit` names the stream that passed it. A timeout or abort that came first stays the cause, and `outputLimit` still marks a stream it truncated. `Infinity` means no cap and a fraction rounds up; `0`, a negative value or `NaN` makes `callAgent` reject with a `RangeError`, and a value that is not a number with a `TypeError`, the same rule as `@osdlc/command-seam`. Output is now read as bytes and decoded with the same streaming UTF-8 decoder as before, so collected text is unchanged.
- 778129e: Add `onOutput` to `CallOptions`: a callback that gets the agent's output as it arrives, for a host that shows progress while a person waits. Each call gets a chunk of decoded UTF-8 text, whole characters only, and its stream (`'stdout'` or `'stderr'`); one stream's chunks join to exactly what `raw` collects. Output is still collected and parsed as before, and nothing is delivered past `maxOutputBytes`. A throw from the callback, or a rejection of a promise it returns, is swallowed, stops later calls for that run, and does not affect the result.
- 03e5f5d: **Breaking:** adds `none` and `minimal` to `EffortLevel` and `EFFORT_LEVELS`, below `low`. An exhaustive `switch` or a `Record<EffortLevel, …>` must now handle them. codex and opencode pass them through; claude and antigravity raise them to `low` and record an approximation note. The claude launch argv helper does the same, and the pi launch argv helper sends `none` as `off`.

## 0.4.1

### Patch Changes

- 828fa0f: The changelog no longer names a private repository.

## 0.4.0

### Minor Changes

- e02c4d9: The first release on npm. Earlier versions were used only during development and were never
  published, so this entry lists everything the package does. It is one call spec for headless
  coding-agent CLIs: describe the prompt, permissions, context, output shape and session once, and
  each adapter turns it into a `claude`, `codex`, `agy` (Antigravity) or `opencode` command line,
  recording every approximation. Results come back normalized, with the raw output kept. No
  dependencies.
  
  - The call spec: `AgentCallSpec` with `PermissionSpec`, `PermissionMode`, `ContextSpec`,
    `OutputSpec`, `OutputFormat`, `SessionSpec`, `McpSpec`, `PluginSpec` and `AgentName`.
    `EFFORT_LEVELS` (`low`, `medium`, `high`, `xhigh`, `max`) and `EffortLevel` are also exported
    from `@osdlc/agent-call/models`, which has no Node imports.
  - Planning and running: `planCall` turns a spec into a `PlannedCall` with no side effects, and
    `callAgent` runs it with a library-level timeout. Supporting types and values: `CapabilityNote`,
    `Support`, `TempFile`, `TMP_TOKEN`, `AgentResult`, `CallError` and `CallOptions`. Agent failures
    come back as `ok: false` with a `CallError`; `callAgent` rejects only when planning throws,
    a temp file name is not a plain file name, or the temp directory cannot be written. A nonzero
    exit reports the parser's text, the exit code and the end of stderr together in
    `error.detail`, and a caller abort reports `aborted by the caller`.
  - Built-in adapters: `claudeAdapter`, `codexAdapter`, `antigravityAdapter` and `opencodeAdapter`,
    with their options types `ClaudeAdapterOptions`, `CodexAdapterOptions`,
    `AntigravityAdapterOptions` and `OpencodeAdapterOptions`, plus `adapterFor`, `BUILTIN_AGENTS`,
    `detectAgents` and `AgentAvailability`.
  - Your own adapters: `customAdapter` and `CustomAdapterOptions` for any one-shot CLI (they note
    the fields they fold into the prompt and `permissions.mode`, and not the fields your `args`
    leave out), and the contract types `AgentAdapter`, `ParsedOutput` and `RawProcessOutput`.
  - The conversation model `agent-conversation/1`, from `callAgent` with `captureConversation`:
    `Conversation`, `ConversationMessage`, `Part`, `Role`, `Usage`, `CONVERSATION_SCHEMA`,
    `assistantText` and `toolCalls`.
  
  The claude adapter passes MCP server config as a temp file, so tokens in server `env` stay off the
  command line. codex has no file option and uses `-c` overrides.
  
  Eight exports are experimental and may change in any minor release: `modelArgs`,
  `modelArgsRefusal`, `ModelChoice`, `templateAdapter`, `templateRefusal`, `TemplateAdapterOptions`,
  `claudePluginArgv` and `claudeResumeFlag`. They build launch arguments for callers that assemble
  a command line themselves. The other exports are stable within 0.x: a breaking change goes in a
  minor release and is marked `Breaking` in the changelog. `CallError.reason` is open, so a minor
  release may add a reason. `CallOptions` accepts `undefined` for its optional fields, and
  `BUILTIN_AGENTS` and `EFFORT_LEVELS` are frozen.
  
  The history before this release is in CHANGELOG.md. Node.js 22 or later, ESM only, shipped as
  compiled JavaScript with type declarations. Tested on Linux and macOS; Windows is untested, and on
  Windows a timeout may not stop the agent's child processes. The agent runs in its own process group
  and keeps running if the host is interrupted, so a host that can be interrupted must abort its calls
  through the `signal` option. `detectAgents` reports a CLI as unavailable when `--version` has not
  finished within 10 seconds. `templateAdapter` throws when `promptVia` and the `{prompt}` slot
  disagree. Licensed `MIT OR Apache-2.0`.

## History before the first public release

These versions were never published. The package was developed in a private repository. The
version numbers were assigned afterwards, from its git history, and have no tags.

### [0.3.0] - 2026-10-11 (unpublished)

#### Added

- `modelArgs(tool, choice)` and `modelArgsRefusal(tool, choice)` build the model and effort
  flags for the claude, codex and pi CLIs from a resolved `ModelChoice`, and refuse a tool that
  has no such flags. `ModelChoice.via` holds a launch mode's flags, placed before the model.
- `templateAdapter` runs a CLI from an argument template with `{prompt}`, `{model}` and
  `{effort}` slots; `templateRefusal` says why a template cannot take a choice.

#### Changed

- `EFFORT_LEVELS` gains `xhigh`: `low, medium, high, xhigh, max`. claude takes it as
  `--effort xhigh`, codex as `model_reasoning_effort`, opencode as `--variant`; antigravity
  clamps it, like `max`, to `--effort high`.
- The codex adapter passes every effort through, `max` included. It used to send `max` as
  `high`.

#### Removed

- **Breaking:** model tiers left the call spec. The `modelTier` field of `AgentCallSpec`, the
  `ModelTier` type, the `CLAUDE_TIER_MODEL` table and the `applyModelTier` helper are removed.
  Pass a concrete model in `model`.

### [0.2.0] - 2026-10-10 (unpublished)

#### Changed

- **Breaking:** the `gemini` adapter is replaced by `antigravity`. `AgentName` swaps `'gemini'` for
  `'antigravity'`, and `BUILTIN_AGENTS`, `adapterFor` and `detectAgents` follow.
  `antigravityAdapter` and `AntigravityAdapterOptions` drive the `agy` CLI headlessly; effort,
  the output schema, session continuation and the permission posture map to native flags.

#### Removed

- **Breaking:** `geminiAdapter`, `GeminiAdapterOptions` and `GEMINI_TIER_MODEL`. Use
  `antigravityAdapter`.

### [0.1.7] - 2026-10-06 (unpublished)

#### Added

- `AgentCallSpec.plugins` (`PluginSpec`), claude only: `dirs` load with `--plugin-dir`, and
  `disable` turns installed plugin ids off through `--settings`.
- `claudePluginArgv(plugins)` and `claudeResumeFlag(id)` are exported.

#### Fixed

- The claude adapter passes `session.resume` as `--resume=<id>`, so an id that starts with `-`
  stays bound to the flag.

### [0.1.6] - 2026-10-05 (unpublished)

#### Added

- The `./models` entry point exports `EFFORT_LEVELS` and the effort and tier types with no Node
  imports, so a browser bundle can use them.

### [0.1.5] - 2026-10-05 (unpublished)

#### Added

- `EFFORT_LEVELS` and the claude and gemini tier-to-model tables are exported.

### [0.1.4] - 2026-09-05 (unpublished)

#### Fixed

- The spec types accept an explicit `undefined` for every optional field, so callers that use
  `exactOptionalPropertyTypes` compile.

### [0.1.3] - 2026-09-05 (unpublished)

#### Added

- `RawProcessOutput.stdinError` records a prompt that could not be fully written to the
  child's stdin, so a caller can tell that the agent answered a truncated prompt.

#### Fixed

- An agent that exited without reading its stdin no longer crashes the calling process.
- Multi-byte characters split across two reads of stdout or stderr are decoded correctly.
- The gemini adapter no longer applies `systemPrompt` twice.
- An already-aborted signal stops the call before the agent is spawned.
- A claude `stream-json` run that ends without its result event reports an `agent-error`,
  with the events still returned. A caller that ignored the missing envelope saw `ok: true`
  before.

### [0.1.2] - 2026-08-24 (unpublished)

#### Fixed

- Permission-mode and model-tier flags are built from shared tables in the claude, codex and
  gemini adapters. The argv and the capability notes are unchanged.

### [0.1.1] - 2026-07-12 (unpublished)

#### Fixed

- A timeout or abort kills the agent's whole process group, so a child that started its own
  children no longer keeps the call running past its deadline.

### [0.1.0] - 2026-07-12 (unpublished)

#### Added

- `AgentCallSpec`: one agent call in agent-agnostic terms (prompt, model and model tier,
  reasoning effort, system prompts, permission posture, context files and directories, output
  format and JSON schema, session behaviour, MCP servers, budget, timeout). Only `prompt` is
  required.
- `planCall(adapter, spec)` translates a spec into a `PlannedCall` (argv, stdin, env, temp
  files) with no side effects. Every planned call carries one `CapabilityNote` per field that
  did not map one to one: `native`, `approximated`, `emulated` or `dropped`.
- Adapters for `claude`, `codex`, `gemini` and `opencode`, `customAdapter` for any one-shot
  CLI, and `detectAgents` to probe which CLIs are installed.
- `callAgent(adapter, spec)` runs the planned call with a library-level timeout and never
  throws on agent failure: errors are `spawn-failed`, `timeout`, `nonzero-exit` or
  `agent-error`.
- `AgentResult` carries the final text, structured output, session id, token usage, cost and
  the plan that ran, with raw stdout and stderr kept.
- `captureConversation: true` lifts a transcript into `agent-conversation/1`: role-tagged
  messages of typed parts with usage, cost, duration and stop reason.
