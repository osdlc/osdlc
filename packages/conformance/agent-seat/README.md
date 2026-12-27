# agent-seat

Opening an interactive coding-agent session where a person already works:
the host contract and its parts, the harness argv and environment rules,
every host's argv builders and parsers, the names a host derives, the IDE
companion registries, the remembered session panes, codex's session id, and
each built-in host driven over a scripted app.

| Implementation | Language | Directory |
|---|---|---|
| `@osdlc/agent-seat` (reference) | TypeScript | `packages/ts/agent-seat` |
| `agent-seat` | Rust | `packages/rust/agent-seat` |

One file per section; a file holds one section, named as the file is
(`argv.json` holds `argv`). Write a new case's `input` by hand, then run

```sh
pnpm --filter @osdlc/agent-seat... build
pnpm --filter @osdlc/agent-seat conformance:write
```

to write its `expect` or `error`. Never write either by hand. The generator
runs the TypeScript sources, which import the built dependencies, so build
those first. Both runners fail on a section file they do not run, and on a
case they skip without a `platforms` or `skip` reason.

## Sections

969 cases.

| Section | Cases | What it checks |
|---|---|---|
| `argv` | 112 | every host's pure argv builders, the Terminal.app window command, and the JetBrains `curl` call |
| `parse` | 111 | every host's parsers of its app's output, and the send receipts built from a command result |
| `names` | 19 | tmux session names, the otty tag, the cmux marker, the Herdr app space id, `hostRegistryDir` |
| `harness` | 76 | `harnessArgv`, `harnessOrNull`, `validateHarness`, `withEnv`, `envPrefixLine`, `commandArgv`, `commandLine`, `sessionIdSlug` |
| `native_send` | 5 | `harnessNativeSend`: `codex queue`, and null for a harness without one |
| `contract` | 93 | each built-in host's name, platforms, hints, acks, waiting, pane variable and parts; `requirePart`; `supportsPlatform` |
| `constants` | 11 | the exported constants |
| `codex` | 37 | codex's rollout files: the sessions folder, the meta line, name and creation times, the day folders, the walk and `findCodexSessionId` |
| `wrapper_session` | 13 | `wrapperSession` over a recording terminal, with codex's session id read back |
| `session_panes` | 12 | the remembered session panes under a host's state folder |
| `registry` | 12 | the IDE companion registry: trust checks, `deepestContaining`, `liveWindows`, `windowForCwd` |
| `hc_socket` | 19 | where the Herdr app's core socket is looked for, and the core state |
| `resolve_orca_handle` | 8 | `resolveOrcaHandle` over a scripted `orca terminal list` |
| `open_workspace` | 5 | `ensureWorkspace`, over the JetBrains host |
| `host_terminal` | 9 | the terminal host over a scripted stream runner |
| `host_tmux` | 71 | the tmux host, including a caller's name, `retitle` and a held wait with its polls and deadline |
| `host_wezterm` | 39 | the WezTerm host and its spawn records |
| `host_cmux` | 43 | the cmux host, including `progress` |
| `host_herdr` | 33 | the herdr host |
| `host_herdr_app` | 43 | the Herdr app host over `hc` and `herdr-app` |
| `host_orca` | 48 | the Orca host, including `retitle` |
| `host_otty` | 25 | the otty host |
| `host_vscode` | 30 | the VS Code host over a scripted window transport |
| `host_jetbrains` | 45 | the JetBrains host over its registry files and a scripted `curl` |
| `host_window` | 10 | the window host over a scripted opener, without a wait (each package tests its wait on real shells) |
| `list_harness_processes` | 40 | `listHarnessProcesses` over a scripted `ps` and `lsof`, with the files it reads and the hosts whose panes it joins |

Each section's `description` says what its inputs mean.

## Case shapes

A function case is `{fn, args, files?, showFiles?}`: the function by its
TypeScript name, its arguments as JSON, the files to lay down first, and
whether the answer shows the files afterwards. Its `expect` is the value, or
`{value, files?, skipped?, sleeps?}` when the case asks for more.

A host case (the `host_*` sections) is `{options, script, steps, files?,
dirModes?, now?}`: the host's options, the scripted answers, and the parts to
call in order (`{part, args}`). The args of `retitle` are its query with a
`title`, those of `progress` its query with a `fraction` and a `label`. Its `expect` is `{steps, calls, files,
sleeps?, notices?, deadlines?}`: each step's `{value}` or `{error}`, every
command the host ran, the files under the runtime folder afterwards, and
the sleeps, notices and deadlines it took. Besides the parts, a step may be
`tryFocus` or `checkFocus`, which call the free functions on the host. A
focus result reads `{ok: true}` or `{ok: false, error: {kind, message,
hint?, detail?}}`.

A `list_harness_processes` case is `{platform?, script, texts?, links?,
hosts?, envKeys?, home?, env?}`: the scripted `ps` and `lsof` answers, the text each
file path reads as and the target each link reads as (any other path reads
as missing), and the hosts to join, `{name, options}`, built as a host case
builds them on the same script. `envKeys` names the variables to return for
each process. Its `expect` is `{listing, calls}`.

## The scripted world

Each case gets a fresh runtime folder and a fake clock.

- A command is answered by the first unused answer whose `bin`, `argv` and
  `inputIncludes` (a text its stdin must hold) match; else by the last
  matching answer again; else it fails to spawn with
  `scripted runner: no answer for: <bin> <argv>`. An answer gives `exitCode`,
  `stdout` and `stderr`, or `stop` (`timeout`, `spawn` or `signal`) for a run
  that never exited. A scripted `spawn` stop is read by its `error` text, as
  a real one is: `: cwd ` is a missing folder, `ENOENT` a missing binary,
  `EACCES`, `EPERM` or `ENOEXEC` one that cannot run.
- A command is recorded as `{bin, argv, input?, env?, cwd, timeoutMs?}`,
  `env` with its keys sorted and `null` for an unset. The VS Code transport
  records `{bin: "vscode", argv: [pid, op], body, timeoutMs?}`. Past 200
  calls every command fails, so a loop ends.
- A sleep is recorded and moves the clock on.
- Files are written with mode 0644 and folders 0755, unless `dirModes` or a
  file's `mode` says otherwise; `mtimeAgoMs` backdates a file.

## Placeholders

Inputs may hold `$RUNTIME` (the case's runtime folder) and `$HOME`. Answers
read `$RUNTIME`, `$TMP` (the system temp folder), `$CWD` (where the runner
runs), `$HOME`, `/run/user/$UID/` and `owned by uid $UID,` in place of the
values on the machine, so they hold on any machine.

## Error kinds

The TypeScript package throws plain errors; the runner maps each to a kind by
its message, and the Rust crate returns `HostError` with the matching
`HostErrorKind`, or `HostPartMissing` and `InvalidHarness`. Messages compare
as text.

| Kind | TypeScript message | Rust |
|---|---|---|
| `host_part_missing` | `HostPartMissing` | `HostPartMissing` |
| `invalid_harness` | `must be a tool id…` | `InvalidHarness` |
| `empty_argv` | `argv must not be empty`, `empty argv`, `window opener returned an empty argv` | `EmptyArgv` |
| `invalid_env_name` | `invalid environment variable name…` | `InvalidEnvName` |
| `cannot_unset` | `cannot unset …` | `CannotUnset` |
| `invalid_binary` | `harnessArgv needs a binary…` | `InvalidBinary` |
| `no_interactive_launch` | `… has no interactive launch` | `NoInteractiveLaunch` |
| `model_args_refused` | `tool '…' has no model or effort flags wired…` | `ModelArgsRefused` |
| `not_installed` | `… is not on PATH`, `… binary is not configured`, `… is absent` | `NotInstalled` |
| `server_not_running` | `… server is not running…` | `ServerNotRunning` |
| `unexpected_reply` | `… returned no root pane` or `no address` | `UnexpectedReply` |
| `no_workspace` | `no VS Code window has …`, `no running JetBrains IDE…` | `NoWorkspace` |
| `refused` | `… refused open: …` | `Refused` |
| `launch_failed` | any other | `LaunchFailed` |

## Comparison

- Numbers compare by value: a WezTerm pane id reads `7` in TypeScript and
  may read `7.0` through serde.
- Rollout names and day folders are read in UTC: the TypeScript runner sets
  `TZ=UTC`, and the Rust runner calls the `_in` variants with UTC.

## Not in the suite

- Real apps: every host runs against a scripted runner. The live smoke tests
  against installed apps stay in each implementation.
- The VS Code transport itself. The TypeScript package runs a one-shot Node.js
  client (`subprocessTransport`); the Rust crate connects to the socket
  (`socket_transport`). Each tests its own; the suite scripts the window's
  replies.
- `available` on hosts that probe the real machine (an app bundle, a binary
  on `PATH`, the platform), since its answer depends on where it runs.
- Windows: the host sections, and the cases that build a command line, read
  paths or set file modes, are `platforms: ["unix"]`. The command line on
  Windows goes through PowerShell, which the suite does not script.
