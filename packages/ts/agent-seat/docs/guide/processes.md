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
harness process it recognises: Claude Code, Codex, Cursor's agent, OpenCode and Pi.

It is experimental: it has been run on macOS only, and for Claude Code it reads a file the
harness does not document.

## List them

```ts
import { listHarnessProcesses } from '@osdlc/agent-seat'

const { processes, complete } = listHarnessProcesses()
// processes: [{ harness: 'claude', pid: 501, ppid: 500, cwd: '/work/repo',
//               tty: '/dev/ttys001', conversationId: '0b9f6c1e-…', sessionId: 'pr-7' }, ...]
```

| Field | What it is |
|---|---|
| `harness` | `claude`, `codex`, `cursor`, `opencode` or `pi` |
| `pid`, `ppid` | The process and the one that started it |
| `cwd` | Its working folder now, or null when that could not be read |
| `tty` | Its terminal device, or null for a process with none (a headless run) |
| `conversationId` | The harness's own id for the conversation it has open, or null |
| `sessionId` | The id this package opened it for (`AGENT_SEAT_SESSION_ID` in its environment), or null |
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
// processes[0]: { harness: 'claude', pid: 501, ..., host: 'tmux', handle: 'sd-pr-7-4f1c2a9e' }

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
| `tmux` | The pane's terminal, and the process tmux started in it (`tty`, `pid` on the session) |
| `wezterm` | The pane's terminal (`tty`) |
| `herdr-app` | The pane's foreground process (`pid`) |
| `orca` | The terminal handle Orca puts in the environment of every process it starts (`Host.paneEnv`) |
| `cmux`, `otty`, `herdr`, `vscode`, `jetbrains` | Not matched |

If you already hold a listing, pass it in `listings` and the host is not asked again:

```ts
const tmuxListing = requirePart(hosts.tmux, 'list')()
listHarnessProcesses({ hosts: [hosts.tmux], listings: { tmux: tmuxListing } })
```

## The conversation id

`conversationId` is the harness's own id for the conversation, the one its resume flag
takes. It is the same value a `session` part returns as `harnessSessionId`. It names the
conversation and not the process: resume it elsewhere and the id comes back under a new
`pid`.

Where it comes from:

| Harness | Source |
|---|---|
| Claude Code | The file it keeps per running process, `~/.claude/sessions/<pid>.json` (under `CLAUDE_CONFIG_DIR` when set). It follows `/clear` inside the process. Before the folder is trusted the file is not there yet, and the id on the command line is used |
| Claude Code, Codex, Cursor, OpenCode, Pi | An id on the command line: `--session-id`, `--resume <id>`, `codex resume <id>`, `--session <id>` |

For every harness but Claude Code the id is known only when the process was started with
one, and it does not follow a new conversation started inside the process. Otherwise it is
null.

## What is recognised

A process is a harness when its command line starts with the harness's command name:
`claude`, `codex`, `opencode`, `pi`, and `agent` or `cursor-agent` when the command line
also names Cursor's install folder. Codex's background `app-server` processes are left out.
The rules live in `@osdlc/detect-harness` (`harnessOfCommand`).

Not recognised: a harness started through an interpreter under the interpreter's name
(`node /path/to/cli.js`), and Antigravity.

## Limits

- macOS and Linux. The Linux path reads `/proc` and has not been run.
- The environment of a process is readable only for your own processes, so another user's
  harness has no `sessionId` and cannot be matched to an Orca terminal.
- Only the current pane of a tmux session is matched. A harness in another window or pane
  of that session has no `host`.
- A harness started from an Orca terminal keeps Orca's mark when it is moved to the
  background, so it stays attributed to that terminal while the terminal is open. A process
  inside tmux is never attributed by a mark.
- `herdr-app` reports the pane's foreground process. While a harness runs a child in the
  foreground, the harness is not matched to the pane.
- Reading takes about a second on a machine with a few hundred processes: one `ps`, then
  one `ps` and one `lsof` over the harness processes alone.

## In a test

Every command and file read can be replaced, so a test needs no harness running:

```ts
const listing = listHarnessProcesses({
  platform: 'darwin',
  ps: { run: (argv) => ok(argv[0] === '-A' ? '  501   500 ttys001  claude\n' : '501 claude HOME=/h\n') },
  lsof: { run: () => ok('p501\nfcwd\nn/work/repo\n') },
  readText: () => null,
})
// listing.processes[0]: { harness: 'claude', pid: 501, cwd: '/work/repo', ... }
```
