---
title: Harness processes
description: List every harness process on the machine, whatever started it, and tell which pane of which host each one runs in.
---

A host's `list` shows the panes that host has. That leaves two gaps for a program that
supervises agents:

- A person starts `claude` in a plain terminal window. No host lists it, so the program does
  not know the work is in hand and may open a second session for it.
- A pane holds something the host did not start: a harness the person ran after the first one
  exited, or one that a wrapper script or another harness started.

`listHarnessProcesses` closes both. It reads the machine's process table and returns every
harness process it recognises: Claude Code, Codex, Cursor's agent, OpenCode, Pi
and Grok Build.

It is experimental: placing a process in a host's pane has been run on macOS only, and for
Claude Code it reads a file the harness does not document.

## List them

```ts
import { listHarnessProcesses } from '@osdlc/agent-seat'

const { processes, complete } = listHarnessProcesses()
// processes: [{ harness: 'claude', pid: 501, ppid: 500, cwd: '/work/repo',
//               tty: '/dev/ttys001', conversationId: '0b9f6c1e-…', sessionId: 'pr-7' }, ...]
```

| Field | What it is |
|---|---|
| `harness` | `claude`, `codex`, `cursor`, `opencode`, `pi` or `grok` |
| `pid`, `ppid` | The process and the one that started it |
| `cwd` | Its working folder now, or null when that could not be read |
| `tty` | Its terminal device, or null for a process with none (a headless run) |
| `conversationId` | The harness's own id for the conversation it has open, or null |
| `sessionId` | The id this package opened it for (`AGENT_SEAT_SESSION_ID` in its environment), or null |
| `env` | The variables you asked for with `envKeys`, by name. Absent when you asked for none |
| `host`, `handle` | The pane it runs in, when one of the hosts you passed lists that pane |

`complete` is false when the process table could not be read, and always on Windows. Then a
harness may be running and not listed, so do not conclude "none". The call never throws.

It only reads. There is no part here that sends to, focuses or closes a process: for those,
the process must be in a pane of a host, and you address the pane.

## Which pane each one is in

Pass the hosts whose panes matter. Each one that is available and has the `list` part is
asked once:

```ts
const hosts = hostRegistry({ runtimeDir })
const { processes, hosts: listed } = listHarnessProcesses({ hosts: [hosts.tmux, hosts.orca] })

// A process in a pane a host lists names the host and the pane's handle.
// processes[0]: { harness: 'claude', pid: 501, ..., host: 'tmux', handle: 'sd-pr-7-c1cec5c4' }

// Each listed session has the harness processes in its pane.
for (const s of listed.tmux?.sessions ?? []) console.log(s.handle, s.processes?.length)

// A process with no host is one no host shows: a harness in a plain terminal.
const loose = processes.filter((p) => p.host === undefined)
```

`listed` holds what each host's `list` returned, by host name, so the one call gives both
halves and nothing is counted twice: sessions with their processes, and the processes that
are in no session.

`processes` on a session is:

| Value | Meaning |
|---|---|
| a list with entries | The harness processes in the pane, in process-table order |
| an empty list | The pane could be matched and holds no harness (a shell, an editor) |
| absent | This host gives nothing to match its panes by |

A pane is matched in one of three ways, depending on what the host reports:

| Host | Matched by |
|---|---|
| `tmux` | The pane's terminal (`tty` on the session), else the process tmux started in it (`pid`) for a process with no terminal |
| `wezterm` | The pane's terminal (`tty`) |
| `herdr-app` | The pane's foreground process (`pid`): that process and the ones started under it |
| `orca` | The terminal handle Orca puts in the environment of every process it starts (`Host.paneEnv`) |
| `cmux`, `otty`, `herdr`, `vscode`, `jetbrains` | Not matched |

How a mark is read: everything started from a pane inherits its variable, a tmux server
started there and that server's panes included. So the mark is followed up to the topmost
process that carries it, which is the pane's own, and a process is placed in the pane only
when it is on that process's terminal or has no terminal.

## Without blocking

`listHarnessProcesses` blocks the event loop while it reads, on macOS for a few seconds at
worst. A program that lists on a timer and must stay responsive, such as a supervisor with a
terminal UI, uses `listHarnessProcessesAsync`. It takes the same options and resolves to the
same listing:

```ts
import { listHarnessProcessesAsync } from '@osdlc/agent-seat'

const stop = new AbortController()
const { processes, complete } = await listHarnessProcessesAsync({ signal: stop.signal })
```

- `signal` stops the reads: a `ps` or `lsof` that is running is stopped. The call then
  resolves to no processes with `complete: false`, whatever it had read by then. It never
  rejects.
- Asking the `hosts` still blocks, because a host's `list` is synchronous. They are asked
  before the call returns its promise. To keep the loop free, list without `hosts`.
- For a test, `ps` and `lsof` are async runners here. `asAsync` of `@osdlc/command-seam` makes
  one from a sync fake.

## Your own variables

A program that opens sessions can tag each one with variables of its own (`env` on the
request), such as a work item and a role. `envKeys` gives them back, so the program can find
its sessions again after a restart:

```ts
const { processes } = listHarnessProcesses({ envKeys: ['TOOL_WORK_ID', 'TOOL_ROLE'] })
const mine = processes.filter((p) => p.env?.['TOOL_WORK_ID'] === 'item-42')
// mine[0].env: { TOOL_WORK_ID: 'item-42', TOOL_ROLE: 'reviewer' }
```

They come from the read that gives `sessionId`, so asking for them reads nothing more. Only
the variables you name are returned, though on macOS a value can hold more than its own text.

- A variable the process does not have is absent. One set to nothing is an empty string.
- `env` is empty when the process's environment could not be read. It never falls back to
  your own environment or the parent's, which could hold another session's tags.
- Everything started from a session inherits its variables. A harness that an agent starts
  has the same tags as the agent, so expect more than one process for a tag.
- On Linux names and values are exact. On macOS they are rebuilt from `ps` output, which joins
  the variables with spaces, so a tag is a hint there, not proof:
  - Text shaped like `NAME=` after a space inside a value is read as a variable of its own.
    The value is cut there, and the text can be returned as a variable the process does not
    have, or in place of the real one.
  - Only names made of letters, digits and `_`, not starting with a digit, are found. A
    variable with any other name, such as `npm_config_//registry.example/:_authToken`, is read
    as part of the value before it. A returned value can then be longer than the real one and
    hold another variable's value, a secret included. Do not log or pass on values as if they
    held only what you set.

  `sessionId` is read the same way, whether or not you pass `envKeys`, so both points hold for
  it too.

## The conversation id

`conversationId` is the harness's own id for the conversation, the one its resume flag
takes. It is the same value a `session` part returns under the same name. It names the
conversation and not the process: resume it elsewhere and the id comes back under a new
`pid`.

Where it comes from:

| Harness | Source |
|---|---|
| Claude Code | The file it keeps per running process, `~/.claude/sessions/<pid>.json` (under the process's own `CLAUDE_CONFIG_DIR` when it has one). It follows `/clear` inside the process. Before the folder is trusted the file is not there yet, and the id on the command line is used |
| Claude Code, Codex, Cursor, OpenCode, Pi | An id on the command line: `--session-id`, `--resume <id>`, `codex resume <id>`, `--session <id>` |

A file that began before its process started was left by an earlier process with the same
pid, and is not used. A command line that forks a session (`--fork-session`, `--fork`) gives
no id: the one on it is the parent's. `@osdlc/agent-call`'s `sessionIdFromArgv` does the
reading of a command line.

For every harness but Claude Code the id is known only when the process was started with
one, and it does not follow a new conversation started inside the process. Otherwise it is
null.

## What is recognised

A process is a harness when its command line starts with the harness's command name:
`claude`, `codex`, `opencode`, `pi`, `grok`, and `agent` or `cursor-agent` when the command line
also names Cursor's install folder. A subcommand that runs no session is left out: Codex's
background `app-server`, `claude mcp serve`, `opencode serve`, `pi install` and the like.
The rules live in `@osdlc/detect-harness` (`harnessOfCommand`).

### A program called `agent`

Cursor's CLI and Grok Build can both be installed as `agent`, and so can a program that is no
harness. A process of that name is left out unless its command line names Cursor's install
folder. To have the others settled, let the call run the program:

```ts
const { processes } = listHarnessProcesses({ allowExec: true })
```

- **It runs the program the process was started from**, as `<program> --help`, for at most 3
  seconds: the path on the command line, or the name looked up on the process's own `PATH`.
  That is any running program called `agent`, so turn it on only where that is acceptable.
- It runs it once, however many processes were started from it, and again only when its file
  changes. A program that failed or took too long is not run again for a minute.
- A program whose process hides its environment from you, as another user's does, is not run.
  Root sees every process's, so as root this can run any user's program.
- The async call stops a slow program with everything it started, and a process the program leaves
  holding its output, also when the program itself ended in time. The sync call stops only the
  program itself.
- A program that names neither harness, fails, or takes too long is left out.

The process table, and each process's terminal, environment and folder, are read by
[`@osdlc/process-table`](https://www.npmjs.com/package/@osdlc/process-table).

`ps` joins a command line's arguments with spaces, which hides two things. Both are settled
by what the system knows exactly: every argument on Linux (`/proc/<pid>/cmdline`), the first
argument alone on macOS.

- Where a program path that holds a space ends. `…/Application Support/…/claude` is
  recognised, and a program under a folder called `pi projects` is not taken for Pi.
- Whether the word after the program is a subcommand or the start of a prompt:
  `claude update` and `claude "update the changelog"` look the same. On Linux they are told
  apart exactly. On macOS a rule of thumb decides: it is a session started with a prompt when
  the process is on a terminal, at least two more words follow, and none of them is a flag.
  So `claude update the changelog` is listed, and `claude mcp serve`,
  `opencode serve --port 4096` and Codex's background `app-server` are not. The rule can be
  wrong both ways: a two-word prompt such as `claude "update deps"` is missed, and
  `claude plugin install <name>` is listed for the moment it runs.

Only the first word after the program is looked at, so `codex -c key=value app-server` is
listed as a session. Cursor's subcommands (`agent login`, `agent mcp`) are not known and are
listed too.

Not recognised: a harness started through an interpreter under the interpreter's name
(`node /path/to/cli.js`), and Antigravity. Nothing on a command line tells Pi from another
program called `pi`.

## Limits

- macOS and Linux. On Linux it was run in a container, with no host to join.
- The environment of a process is readable only for your own processes, so another user's
  harness has no `sessionId`, an empty `env`, and cannot be matched to an Orca terminal. When one is running,
  `processes` is left off Orca's sessions: "none here" cannot be known.
- Only the current pane of a tmux session is matched. A harness in another window or pane
  of that session has no `host`, and the session's `processes` does not hold it.
- A dead pane (tmux with `remain-on-exit`) holds no process: nothing is placed in it, and its
  `processes` is empty. A pane counts as dead when the host reports it with `alive: false` and a
  `tty`. On `orca` and `herdr-app`, `alive: false` means that the app shows no agent in the
  terminal. A harness there is placed all the same.
- A harness whose parent process belongs to another user (started through `sudo`) inside a
  multiplexer that was itself started in an Orca terminal is placed in that Orca terminal:
  the mark cannot be followed past a process whose environment is unreadable.
- `herdr-app` reports the pane's foreground process. A harness that is not that process or
  started under it (one moved to the background) is not matched to the pane, and the pane's
  `processes` is then empty.
- An id read from a command line is read from words. A prompt on the command line that
  holds a session flag can be taken for one. Claude Code's file is not affected.
- A harness process that exits, or replaces itself with another program, between the read
  of the table and the read of its details is still listed. Its `tty` and `sessionId` are
  then null, its `env` is empty, and its `cwd` too when it has exited.
- Reading takes a few tenths of a second on a machine with several hundred processes: one
  `ps`, then one `ps` and one `lsof` over the harness processes alone. Listing the hosts
  takes longer than that. [Without blocking](#without-blocking) says how to keep the event
  loop running meanwhile.

## In a test

`ListHarnessProcessesOptions` lets a test replace `ps`, `lsof` and the file reads, and this
package's own tests do. `@osdlc/process-table` exports the argument lists a fake `ps` is
called with (`psProcessTableArgv` and the others). For code that calls `listHarnessProcesses`, it is simpler to take the
function as a parameter and pass a fake that returns a listing:

```ts
type ListProcesses = typeof listHarnessProcesses

function inHand(cwd: string, list: ListProcesses = listHarnessProcesses): boolean {
  return list().processes.some((p) => p.cwd === cwd)
}

inHand('/work/repo', () => ({ processes: [], complete: true, hosts: {} })) // false
```
