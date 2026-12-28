# @osdlc/agent-seat

Open an interactive coding-agent session where a person already works.

A tool that starts coding agents for a person (a task runner, a review bot,
an orchestrator) has to put each session somewhere the person can see and
answer it: a new terminal tab, a tmux session, a WezTerm pane, a VS Code
terminal. Each of those places has its own CLI or protocol, its own way to
name a pane, and its own failure modes. This package gives them one contract.

- A **host** is one place a session can open. Eleven are built in: `terminal`,
  `tmux`, `wezterm`, `cmux`, `herdr`, `herdr-app`, `orca`, `otty`, `vscode`,
  `jetbrains` and `window`.
- A **harness** is the agent CLI that runs in it: `claude`, `codex`, `cursor`,
  `pi` and `opencode` have an interactive launch.
- The two are independent. Every host runs any harness, so where a session
  opens and which agent runs in it are separate choices.

A host fulfils the contract in parts: open a session, run a command, send text
into an open session, find, list, focus, capture its screen, interrupt it, change its title,
show its progress, close it, open a workspace. A host offers only the parts its app supports. A caller asks for the
part it needs with `requirePart` and gets a `HostPartMissing` error naming the
host and the part when it is missing, never a silent fallback to another host.

**Not for:** headless agent runs whose output a program reads (`claude -p`,
`codex exec`); use [`@osdlc/agent-call`](https://www.npmjs.com/package/@osdlc/agent-call)
for those. Not for embedding a terminal in your own UI either: a host drives
an app the person already has.

## Install

```sh
npm install @osdlc/agent-seat
```

ESM only, with type declarations. Node `^22.22.2 || ^24.15.0 || >=26.0.0`.

The range is not a choice of this package. It is the range of `@osdlc/typed-git`,
a dependency, which takes it from its own dependency `hosted-git-info`. A package
never declares a range wider than a dependency's.

## Quick start

```ts
import { hostRegistry, requirePart } from '@osdlc/agent-seat'

// Hosts that remember panes keep their files under <runtimeDir>/hosts/<name>.
const hosts = hostRegistry({ runtimeDir: '/tmp/my-tool/run' })

const tmux = hosts.tmux
if (tmux.available()) {
  const open = requirePart(tmux, 'session')
  const { exitCode } = open({
    cwd: process.cwd(),
    harness: 'claude',
    binary: 'claude',
    prompt: 'Summarise the open TODOs in this repository.',
    title: 'todo review',
    sessionId: 'todo-review', // your id; later calls reach this pane by it
  })
}
```

Later, type into the same session and read it back:

```ts
const query = { cwd: process.cwd(), sessionId: 'todo-review' }

const receipt = requirePart(tmux, 'send')({ ...query, text: 'Also check FIXME comments.' })
// { accepted: true, ack: false }: typed and submitted; tmux cannot confirm the agent read it

const screen = requirePart(tmux, 'capture')(query) // what the pane shows now
```

`examples/readme.test.ts` and `examples/guide.test.ts` run these examples
against a recording command runner.

## Guide

- [Getting started](./docs/guide/getting-started.md): hosts, harnesses and parts;
  opening a session; choosing a host.
- [Working with open sessions](./docs/guide/sessions.md): send, find, list,
  focus, capture and close, and what a send receipt means.
- [Harness processes](./docs/guide/processes.md): every harness running on the
  machine, whatever started it, and which pane each one is in.
- [Hosts](./docs/guide/hosts.md): what each host needs and how it behaves.
- [Testing](./docs/guide/testing.md): fake command runners and fake hosts.

Why the package has the shape it has, and the research on each host app, are in
[docs/planning/](./docs/planning/README.md).

## Hosts

| Host | Platforms | Needs | Parts beyond `session` and `terminal` |
|---|---|---|---|
| `terminal` | all | nothing; runs in the caller's own terminal and blocks until the session exits | none |
| `tmux` | macOS, Linux | `tmux` on `PATH` | send, find, list, focus, capture, interrupt, retitle, close; can wait for the session to exit |
| `wezterm` | all | `wezterm` on `PATH` and a running WezTerm | send, find, list, focus, capture, close |
| `cmux` | macOS | the cmux app and its CLI (`makeCmuxHost({ binary })` names it; a `sessionId` is bound through the workspace description) | send, find, focus, capture, progress, close |
| `herdr` | macOS, Linux | `herdr` on `PATH` | send, find, list, focus, capture, close |
| `herdr-app` | macOS, Linux | the Herdr desktop app's `hc` on `PATH`; `herdr-app` on `PATH` to name and show the tab | send, find, list, focus, capture, interrupt, close |
| `orca` | macOS | the Orca app (its bundled CLI is found) | send, find, list, focus, interrupt, retitle, close |
| `otty` | macOS | the otty app and its CLI | send, find, focus, capture, close |
| `vscode` | all | a VS Code, Cursor or Windsurf window with the `sdlc-host` extension | send, find, list, focus, close |
| `jetbrains` | macOS | a JetBrains IDE with the companion plugin, and `curl` | send, find, focus, open workspace |
| `window` | macOS | Terminal.app, or an opener you supply for another app | none; opens a new window and returns; can wait for the session to exit |

`host.platforms` and `supportsPlatform(host)` say where a host runs;
`available()` says whether it can open a session right now.

The `vscode` and `jetbrains` hosts talk to a companion extension or plugin
over a local socket or loopback HTTP. The companions are not published yet, so
outside the project that builds them these two hosts report themselves
unavailable.

## Sessions, panes and state

A launch can carry a session id (`SessionRequest.sessionId`). A host binds
the pane it opens to that id, so a later `send`, `find`, `focus`, `capture`,
`interrupt` or `close` reaches that pane even when another session shares the working
directory. Hosts that cannot name a pane by itself remember the binding in a
file under `<runtimeDir>/hosts/<name>/sessions/`; the VS Code and JetBrains
companions register their windows under `<runtimeDir>/hosts/<name>/`. Pass the
same `runtimeDir` to every process that should see the same sessions.

Each stateful host factory (`makeOrcaHost`, `makeHerdrHost`, `makeWeztermHost`,
`makeVscodeHost`, `makeJetbrainsHost`) takes `runtimeDir`, or `registryDir`
for the host's own directory.

The session id comes back. `find` and `list` report it as
`FoundSession.sessionId` (null for a pane the host did not open for an id), and
on macOS and Linux the pane's process finds it in the `AGENT_SEAT_SESSION_ID`
variable (`SESSION_ID_ENV`), so a hook or wrapper there can tell which session
it runs in.

### Name a session for the person

`title` is what a host shows, and it can change. `name` is fixed for the session's life, so
`tmux ls` says which work each session serves:

```ts
requirePart(tmux, 'session')({ ...request, name: 'PR-1234-fix-login', sessionId: 'pr-1234' })
requirePart(tmux, 'retitle')({ cwd: request.cwd, sessionId: 'pr-1234' }, 'step 2 of 3: tests')
```

Only `tmux` uses `name`. Later calls find the session by its `sessionId`, never by the name.
`retitle` changes what `tmux` and `orca` show after the launch, and `progress` shows a bar on
`cmux`. See
[Working with open sessions](./docs/guide/sessions.md#name-a-session).

### List every session

`find` needs a folder. `list` needs nothing: it returns every session the host
shows, so a program that restarted can match them to its own records.

```ts
const { sessions, complete } = requirePart(hosts.tmux, 'list')()
for (const s of sessions) console.log(s.handle, s.cwd, s.sessionId)
if (!complete) console.log('the host did not answer in full; some sessions may be missing')
```

`complete: true` with no sessions means the host has none. `complete: false`
means the host could not be read, so "none" must not be concluded. `tmux`,
`wezterm`, `herdr`, `herdr-app`, `orca` and `vscode` have the part.

On `orca`, `herdr-app`, `tmux` and `wezterm`, each session from `find` and
`list` also has a `title`: what the host shows for it now, after any rename,
not the title it was opened with.

### Harness processes nobody opened here

`list` shows a host's panes. A harness a person started in a plain terminal is
in no host's listing, and a pane can hold a harness the host did not start.
`listHarnessProcesses` reads the machine's process table and returns every
harness process: Claude Code, Codex, Cursor's agent, OpenCode, Pi
and Grok Build.

```ts
const { processes, complete, hosts: listed } = listHarnessProcesses({
  hosts: [hosts.tmux, hosts.orca],
})
for (const p of processes) console.log(p.harness, p.pid, p.cwd, p.conversationId, p.host ?? '-')
```

Each process has its `harness`, `pid`, working folder, terminal, the harness's
own `conversationId` where it can be read, and the `sessionId` it was opened
for when this package opened it. With `hosts`, a process that runs in a pane
one of them lists also has that `host` and the pane's `handle`, and each listed
session has the `processes` in its pane. A process with no `host` is one no
host shows. It only reads: nothing here sends to or closes a process. macOS and
Linux; experimental. See [Harness processes](./docs/guide/processes.md).

To find your own sessions again after a restart, set variables of your own in
`SessionRequest.env` and ask for them back with `envKeys`:

```ts
const tagged = listHarnessProcesses({ envKeys: ['TOOL_WORK_ID', 'TOOL_ROLE'] })
for (const p of tagged.processes) console.log(p.pid, p.env?.['TOOL_WORK_ID'])
```

`listHarnessProcesses` blocks the event loop while `ps` and `lsof` run.
`listHarnessProcessesAsync` gives the same listing without that, and takes a
`signal` that stops the reads. Asking the `hosts` still blocks:

```ts
const now = await listHarnessProcessesAsync({ signal: AbortSignal.timeout(5_000) })
if (!now.complete) console.log('not known: the read failed or was stopped')
```

Cursor's CLI and Grok Build can both be installed as `agent`. Such a process is
listed when its command line names Cursor's install folder, and is left out
otherwise. With `allowExec: true` the call **runs the program**, as
`<program> --help`, to learn which one it is. Without it nothing is run.

On macOS, text shaped like `NAME=` after a space inside another value is read as
a variable of its own, so a tag is a hint there, not proof. Only names made of
letters, digits and `_`, not starting with a digit, are found: a variable with
any other name is read as part of the value before it, so a returned value can
hold another variable's, a secret included.

### Why focus did nothing

`focus` returns a boolean. `tryFocus` brings the session forward and says why
when it could not, and `checkFocus` asks the same without moving anything on
screen:

```ts
import { checkFocus, tryFocus } from '@osdlc/agent-seat'

const query = { cwd: '/work/repo', sessionId: 'todo-review' }
const can = checkFocus(hosts.tmux, query) // nothing moves
const result = tryFocus(hosts.tmux, query)
if (!result.ok) console.log(result.error.kind, result.error.message)
// kind: 'not-found' | 'host-unavailable' | 'unsupported' | 'failed'
```

A failure is the `@osdlc/result` shape: a `kind` to branch on, a `message` for
the person and, where the host printed something, a `detail`. Both functions
work on every host: one with no `focus` part answers `unsupported`. A host of
your own gets the parts from one function with `focusParts`. See
[Working with open sessions](./docs/guide/sessions.md).

### The Herdr desktop app

`herdr-app` is the Herdr desktop app; `herdr` is the older terminal
multiplexer. They do not share sessions. The app host runs each session as a
terminal in herdr-core through `hc`, and the window shows it as a tab:

```ts
const app = hosts['herdr-app']
if (app.available()) {
  requirePart(app, 'session')({
    cwd: process.cwd(),
    harness: 'claude',
    binary: 'claude',
    prompt: 'Summarise the open TODOs in this repository.',
    title: 'todo review',
    sessionId: 'todo-review',
  })
}
```

Opening a session starts a herdr-core when none is running. No other part does.
See [Hosts](./docs/guide/hosts.md#herdr-app).

## Harnesses

`harnessArgv(harness, binary, prompt, claudeFlags?, choice?)` builds the argv
for an interactive launch: the bare CLI with the first message, plus the model
and effort flags of a resolved `choice`. `binary` is one word or a launcher
prefix such as `['npx', '-y', 'claude']`, whose words lead the argv; the
session flags follow them. `harnessAvailable(harness, binary)` asks
whether `binary` (its first word, for a prefix) is on PATH.
`claudeSessionArgv` and `claudeHookSettings` build the Claude Code flags a session can carry (plugins, a system prompt, hook
settings, and `allowedTools`, the tools it may use in every turn without asking). `findCodexSessionId` finds the id of a codex session from its
rollout file.

## Argv builders

The pure functions that build each host's CLI argv are exported, so a caller
that needs one extra flag can build the argv itself and run the rest through
its own runner: `orcaCreateArgv`, `cmuxCreateArgv`, `ottyCreateArgv`,
`herdrWorkspaceCreateArgv`, `hcRunArgv`, `weztermSpawnArgv`, `tmuxCreateArgv`, and the
send, focus, interrupt, close, list and read builders beside them (`orcaSendArgv`,
`cmuxCloseArgv`, `tmuxListAllArgv`, ...). They run nothing and read no state, except
that `hcRunArgv` without a `space`, like `hcSpaceId`, resolves the folder on disk.

Each host's builders and reply parsers also load on their own, from a sub-path named
after the host: `@osdlc/agent-seat/orca`, and `/cmux`, `/herdr`, `/herdr-app`, `/otty`,
`/tmux`, `/wezterm` and `/window`. The other hosts have none: `terminal` runs the command as
it is, and `vscode` and `jetbrains` talk to a companion. Those paths import neither zod nor the root of `@osdlc/detect-harness`, so a command-line tool that
only borrows them does not pay for importing the rest of the package:

```ts
import { orcaCloseArgv, orcaSendArgv, parseOrcaTerminalList } from '@osdlc/agent-seat/orca'
import { herdrAppDoArgv } from '@osdlc/agent-seat/herdr-app'
import { parseTmuxSessions, tmuxListAllArgv } from '@osdlc/agent-seat/tmux'

orcaSendArgv(handle, 'run the tests', { waitSubmitSecs: 5 }) // --wait-submit 5, not 10; 2.5 or -1 throws a RangeError
orcaCloseArgv(handle, { tab: true }) // closes the tab as well as the terminal
parseOrcaTerminalList(stdout) // every entry of `orca terminal list --json`, tabId and preview included
herdrAppDoArgv('space.new', { folder: '/work/dir', argv: ['sh'], focus: false })
tmuxListAllArgv() // run `tmux` with it, then parseTmuxSessions(stdout) reads the sessions
```

`orcaCreateArgv` with an empty `argv` opens a plain shell (no `--command`), and without a
`title` Orca names the tab itself. The Orca host itself still refuses an empty `argv`, as
every host does.

`listHarnessProcesses` and `listHarnessProcessesAsync` run `ps` and, on macOS, `lsof`, through
[`@osdlc/process-table`](https://www.npmjs.com/package/@osdlc/process-table).

### Environment variables

`SessionRequest.env` sets variables on the harness process, and
`CommandRequest.env` sets them on a plain command, such as a workspace shell
whose later agents inherit them. Every host applies `env` with `withEnv`
(`commandArgv(req)` is `req.argv` under `req.env`, and under
`AGENT_SEAT_SESSION_ID` when the request has a `sessionId`); an `undefined` value unsets
the variable. A host that types the command into the person's shell (Orca, cmux, otty,
herdr, a new window) uses `commandLine(req)` instead, which puts the session id in a plain
`K=V` prefix, so a harness that is a shell alias or function still runs. `withEnv` builds `env K=V cmd`, which cannot run a shell function
or alias. For a line typed into an interactive shell, use `envPrefixLine(argv, env)`,
which builds the plain POSIX prefix `K=V cmd`.

## Compared with other tools

| Tool | Difference |
|---|---|
| [`@osdlc/agent-call`](https://www.npmjs.com/package/@osdlc/agent-call) | Runs an agent headless and returns its output to your program. This package opens a session a person sees and can answer. |
| `pi-terminal-mux` | One API over terminal multiplexers (tmux, zellij, WezTerm, herdr, cmux, otty, Orca). No caller's own terminal, no editors, no find, focus or open-workspace, and no notion of which agent runs where. |
| tmux wrappers (`node-tmux`, `libtmux`) | One multiplexer only. |
| Agent managers (claude-squad, ccmanager, uzi) | Applications with their own UI, mostly tmux-only, not libraries. |
| `node-pty` | Embeds a terminal in your own process. This package drives an app the person already has open. |

## Shell-outs

Every host runs its app's CLI through an injectable
[`@osdlc/command-seam`](https://www.npmjs.com/package/@osdlc/command-seam)
runner (the `runner` option; `streamRunner` on `terminal`, `transport` on
`vscode`), never through a shell string, so a test can replace the app with a
recording fake.

## API

The package entry exports the host contract (`Host`, `HostParts`,
`requirePart`, `HostPartMissing`, `supportsPlatform`, `HOST_NAMES`), one
factory per host, `hostRegistry`, the harness argv builders and
`ensureWorkspace`. Each export carries TSDoc; the [guide](#guide) shows them in
use.

The Rust twin is the `agent-seat` crate in `packages/rust/agent-seat`. This
package is the reference for their shared conformance suite,
`packages/conformance/agent-seat/`: after a behaviour change, run
`pnpm --filter @osdlc/agent-seat... build` and `pnpm run conformance:write` and
commit the suite.

## Stability

The package is at 0.x: a minor release may change any item. The items below are
experimental as well: they may change or go away in any release, and their TSDoc
says why.

- Hosts that need a companion that is not published yet: `makeVscodeHost`,
  `makeJetbrainsHost`, `JetbrainsSettings`, `JETBRAINS_PROTOCOL`,
  `liveWindows`, `subprocessTransport`, `VscodeWindow`, `VscodeReply`,
  `VscodeTransport`.
- tmux attach helpers, to be replaced by an `attach` part: `tmuxSessionName`,
  `tmuxIdSessionName`, `tmuxAttachArgv`, `tmuxSwitchClientArgv`, `insideTmux`.
- `hostCanWait`, to become a declaration on the host.
- The process listing, which has placed a process in a host's pane on macOS
  only and reads a file Claude Code does not document: `listHarnessProcesses`,
  `listHarnessProcessesAsync`, `HarnessProcess`, `HarnessProcessListing`,
  `ListHarnessProcessesOptions`, `AsyncListHarnessProcessesOptions`.
- The interactive argv helpers re-exported from `@osdlc/agent-call`, which owns
  each CLI's command line and marks them experimental: `hasInteractiveArgv`,
  `claudeSessionArgv`, `claudeResumeArgv`, `claudeHookSettings`,
  `CLAUDE_HOOK_EVENTS`, `ClaudeSessionFlags` and `ClaudeLaunchFlags`.

## Known limits

- `listHarnessProcesses`: run on macOS, and on Linux in a container with no
  host to join. Windows is not supported (`complete: false`). On macOS a
  process started with a prompt whose first word is a subcommand's name
  (`claude "update the changelog"`) is told from the subcommand by a rule of
  thumb. A
  conversation id is certain only for Claude Code, from its per-process file;
  for the others it is the id on the command line, when there is one. Only the
  current pane of a tmux session is matched. On `cmux`, `otty`, `herdr` and the
  editor hosts a process cannot be placed in a pane.
- `herdr-app`: run on macOS only; Linux follows the app's documentation, so
  there an empty `list` is reported as not complete unless the core's socket
  was found. A harness that reports no status to the app (only Claude Code was
  seen to) can be opened, found and closed there, and cannot be sent to.
- Windows: not yet run on Windows. Env overrides (`withEnv`) and hosts that hand
  a terminal one command line go through Windows PowerShell 5.1, which passes
  an argument containing `"` to the program without escaping it and drops an
  empty argument; `powershell -Command` also reports the program's exit code
  only as 0 or 1. A session
  on Windows gets no `AGENT_SEAT_SESSION_ID`, except in the `terminal` and
  `window` hosts: the variable alone would put the command behind PowerShell.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
