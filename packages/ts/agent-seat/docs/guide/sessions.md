---
title: Working with open sessions
description: Name a session, send text into a running agent, find, list, focus, read, retitle, interrupt and close it, and what a send receipt means.
---

Once a session is open, a program often needs to reach it again: a review bot
posts feedback into the agent that wrote the change, a scheduler checks whether
the agent is still running, a person's "stop" button interrupts or closes it. These are the
`send`, `find`, `focus`, `capture`, `interrupt`, `retitle`, `progress` and `close` parts.

## Address a session

Every one of these calls takes a `FindQuery`: the session's working directory,
and optionally the id you gave it when you opened it.

```ts
const query = { cwd: '/work/my-repo', sessionId: 'todo-1' }
```

With `sessionId`, the host reaches the pane it opened for that id, even when
another session runs in the same directory. Without it, the host picks the
session at `cwd`. That is fine when one session per directory is the rule, and
ambiguous otherwise. On `tmux` a query without an id reaches only a session that
was opened without one, because the id is part of the session's name.

How a host finds the pane again depends on the app:

| Host | How it remembers the pane |
|---|---|
| `tmux` | Names the tmux session after the id's first 12 characters and a hash of the whole id (`sd-todo-1-d7071d09`), or after the request's `name`, and stores the id on the session |
| `wezterm`, `orca`, `herdr` | Writes `<runtimeDir>/hosts/<name>/sessions/<id prefix>-<hash>.json` with the id and the app's pane id |
| `herdr-app` | Labels the terminal with the id (`agent-seat.session`); the app keeps the label |
| `otty` | Puts a tag derived from the id in the tab title |
| `vscode` | Sends the id to the companion extension, which binds the terminal |
| `cmux` | Puts a marker derived from the id in the workspace's description. Reading it back needs cmux's control socket; without that, or with no marked workspace, it uses `cwd` |
| `jetbrains` | Cannot bind a pane to an id; it uses `cwd` |

tmux, otty and cmux name a session by the id's first 12 characters followed by a
hash of the whole id, so `build-step-001` and `build-step-002` get separate
sessions.

A remembered pane id is only a hint. The host checks it against the app's live
list before it acts, because panes close and a restarted app reissues ids.

## Name a session

`sd-todo-1-d7071d09` tells a person little. Give a launch a `name`, and `tmux ls` shows that:

```ts
requirePart(hosts.tmux, 'session')({
  cwd: '/work/my-repo',
  harness: 'claude',
  binary: 'claude',
  prompt: 'Fix the login redirect.',
  title: 'fix login',
  name: 'PR-1234-fix-login',
  sessionId: 'pr-1234',
})
```

The name is fixed for the session's life. tmux allows few characters in one, so anything outside
`[A-Za-z0-9_-]` becomes `-`, and the name is cut to 64 characters. When a session already has the
name, the new one gets `-2`, then `-3` and so on. `find` returns the name it got as `handle`.

Give a `sessionId` with it. The host stores the id on the tmux session, and every later call finds
the session by that id, whatever its name. Without an id, a named session is not found again by its
folder. A launch whose id already has an open session throws, with a name or without. The exception
is a waiting launch that has a `runId` and no `name`: it is named after its run, and may share the id.

The other hosts ignore `name` and show `title`.

## Send text into a running agent

```ts
const receipt = requirePart(hosts.tmux, 'send')({
  cwd: '/work/my-repo',
  sessionId: 'todo-1',
  text: 'The tests in auth.test.ts fail; please fix them.',
})
```

The text is typed into the session as if the person typed it, then submitted.
Multi-line text stays one message, except on `cmux`, which refuses it.

`send` never throws. It answers with a `SendReceipt`:

| `accepted` | `ack` | `uncertain` | Meaning | What to do |
|---|---|---|---|---|
| `false` | `false` | | Nothing was sent: no one session to send to, or the app refused | Try another route, or tell the person |
| `true` | `true` | | The app confirmed the agent took the message (Orca, herdr, the Herdr app) | Done |
| `true` | `false` | | Sent, but the app cannot confirm it (tmux, WezTerm, cmux, otty, VS Code, JetBrains) | Treat as unconfirmed; check later with `capture` where the host has it |
| `true` | `false` | `true` | It may have landed: the app cannot say, gave no answer before it was stopped or closed the connection, or took the text and not the Enter after it | Do not send it again: it may be there |

`host.acksSend` tells you in advance whether a host can ever return `ack: true`.

When you name the harness, a host that can tell which agent runs in each pane
sends only to the one matching pane, and refuses when there is not exactly
one:

```ts
requirePart(hosts.orca, 'send')({ cwd: '/work/my-repo', harness: 'codex', text: 'continue' })
```

## Find, focus, read, interrupt and close

```ts
const found = requirePart(hosts.tmux, 'find')(query)
// [{ cwd: '/work/my-repo', harness: null, alive: true, lastOutputAt: null,
//    handle: 'sd-todo-1-d7071d09', sessionId: 'todo-1', title: 'claude',
//    pid: 4242, tty: '/dev/ttys004' }]

requirePart(hosts.tmux, 'focus')(query) // true: switched to it (inside tmux)
requirePart(hosts.tmux, 'capture')(query) // the pane's visible text, or null
requirePart(hosts.tmux, 'interrupt')(query) // true: Escape pressed; the agent stops its turn, the pane stays
requirePart(hosts.tmux, 'close')(query) // true: the pane and the agent in it are gone
```

These calls never throw. A failed call means "no session": `find` returns `[]`,
`focus`, `interrupt` and `close` return `false`, and `capture` returns `null`.

`interrupt` stops what the agent is doing without ending the session, so a
person or a program can send it new instructions next. tmux presses Escape in
the pane; Orca sends its interrupt-style input to the terminal; the Herdr app
presses the agent's stop key. Only `tmux`, `orca` and `herdr-app` offer the part;
on any other host `requirePart` throws `HostPartMissing`.

`interrupt`, `retitle`, `progress` and `close` are stricter than the others. Given a `sessionId`, they
act only on the pane bound to that id and never fall back to "whatever runs in
this directory", so they cannot reach a session the person started by hand. On
`cmux` that takes a workspace list it can read, so `close` returns `false`
where the control socket is refused. One host is looser: when no terminal is
bound to the id, the VS Code extension answers `close` from the terminals it
opened without one.

## Why a session was not brought forward

`focus` returns `false` for every failure. `tryFocus` does the same thing and says why, so
you can tell the person what to do next:

```ts
import { tryFocus } from '@osdlc/agent-seat'

const result = tryFocus(hosts.tmux, query)
if (!result.ok) console.log(result.error.kind, result.error.message)
```

The result is `{ ok: true }` or `{ ok: false, error }`. The error is a `Failure` from
`@osdlc/result`:

| Field | What it holds |
|---|---|
| `kind` | The reason, to branch on |
| `message` | One sentence for the person. When the host's command printed an error, this is its first line |
| `detail` | Everything the host's command printed, when it printed something |
| `hint` | What to do next, when known |

| `kind` | Meaning | What a caller can do |
|---|---|---|
| `not-found` | The host answered and shows no such session | Offer to open one |
| `host-unavailable` | The app is not running, is not installed or did not answer in time | Start it, or try again |
| `unsupported` | This host cannot bring a session forward, or cannot from where the caller runs (tmux, outside a tmux client) | Nothing to retry |
| `failed` | The host has the session and bringing it forward did not work | Show `message` |

The reason does not depend on which of the host's commands met the problem. A command that is
not installed or does not answer in time is `host-unavailable`, whether it was the lookup or
the call that moves. A query folder that no longer exists is `not-found` on the hosts that run
their command in it (`tmux`, `wezterm`, `otty`, `herdr`, `cmux`, `orca`).

An app that is not running is `host-unavailable` where a person has to start it (Orca, cmux,
WezTerm, otty, herdr, an editor). It is `not-found` on `tmux`, and on `herdr-app` where the
core is known to be stopped (macOS): there the first session starts the server, so the thing
to offer is a new session. On Linux this package cannot tell a stopped herdr-core from one it
did not find, and answers `host-unavailable`.

`checkFocus(host, query)` answers the same question without moving anything on screen, so a
"go to session" control can be disabled, or explain itself, before anyone clicks it. It asks
the host each time, so it costs about what `find` costs. `ok` means the host answers and shows
the session; the focus call itself can still fail.

Both work on any host. A host with no `focus` part answers `unsupported`. The built-in hosts
give the reason through two parts, `focusResult` and `canFocus`. A host that has only the
boolean `focus` is asked through its `find`: nothing there is `not-found`, anything else
`failed` with no detail.

### In a host of your own

Write one function and let `focusParts` make `focus`, `focusResult` and `canFocus` from it,
so the boolean and the reason always agree. `act` is false for `canFocus`: find the session
and stop before the call that moves something.

```ts
import { focusParts, notFocused, type Host } from '@osdlc/agent-seat'

const mine: Host = {
  name: 'window',
  platforms: 'all',
  available: () => true,
  ...focusParts((query, act) => {
    const pane = lookUp(query)
    if (pane === undefined) return notFocused('not-found', `Nothing is open at ${query.cwd}.`)
    if (act) raise(pane)
    return { ok: true, value: undefined }
  }),
}
```

What the function throws becomes `failed`. A host made by spreading another and replacing
`focus` is asked through the new `focus`, not through the reasons of the host it copied.

## List every session

`find` asks about one folder. A program that has just restarted may not know which
folders to ask about. `list` returns every session the host shows:

```ts
const { sessions, complete } = requirePart(hosts.tmux, 'list')()
// sessions: [{ cwd: '/work/my-repo', harness: null, alive: true, lastOutputAt: null,
//              handle: 'sd-todo-1-d7071d09', sessionId: 'todo-1', title: 'claude',
//              pid: 4242, tty: '/dev/ttys004' }, ...]
```

Each session has the folder the host reports for it and, in `sessionId`, the id it was
opened for. `sessionId` is null for a pane the host did not open for an id, such as a
person's own terminal. Match on `sessionId`, not on `handle`: several apps issue new
handles when they restart.

`list` never throws. Read `complete` before you conclude anything from what is missing:

| `complete` | `sessions` | Meaning |
|---|---|---|
| `true` | some | Every session the host shows |
| `true` | none | The host has no sessions (also when its server is known to be stopped) |
| `false` | any | The host did not answer in full; a session not listed may still exist |

`tmux`, `wezterm`, `herdr`, `herdr-app`, `orca` and `vscode` have the part. The other
hosts cannot enumerate their sessions, and `requirePart` throws `HostPartMissing`.

`list` shows panes, not programs. For the harness processes in each pane, and the ones in
no pane of any host, see [Harness processes](./processes.md).

## The title a session shows

`find` and `list` report, in `title`, what the host shows for the session now. It is not the
title you opened the session with: a person can rename a tab, and the program in it can set
its own.

| Host | `title` is |
|---|---|
| `orca` | The terminal's title. The program in it sets it (Claude Code writes a summary of the conversation), and Orca puts the folder back when that program exits |
| `herdr-app` | The name of the tab the terminal is in. Null when no Herdr window is open |
| `tmux` | The name of the session's current window. tmux names a window after the program in it until someone renames it |
| `wezterm` | The tab's title when one was set, else the pane's own title |

`title` is null when the host reports none, and absent on the other hosts.

### Change it

`retitle` sets the title after the launch, for example to the step a workflow is at:

```ts
requirePart(hosts.tmux, 'retitle')(query, 'step 2 of 3: tests') // true: tmux shows it
```

`tmux` renames the session's current window, and keeps that name when the program in it changes.
`orca` renames the terminal's tab. The other hosts do not have the part. The title is plain text on
one line: a line break becomes a space, and a tmux format such as `#(command)` is shown, not run. For a title
with `#[` in it, tmux shows `#[` in its status line, but `find` and `list` return `##[`.
`retitle` returns `false` for a blank title, for a session that is not open and for a call the host
refused.

## Show how far a session has come

`cmux` can show a progress bar on a workspace's row in its sidebar, so a person sees how a task is
going without opening the pane:

```ts
requirePart(hosts.cmux, 'progress')(query, { fraction: 0.4, label: 'running tests' })
```

`fraction` goes from 0 to 1, and a number outside that is taken as the nearer end. The call never
throws. It returns `false` when cmux refuses (its control socket is closed to programs it did not
start, unless the person opened it), when the fraction is not a number, and when there is not
exactly one workspace to show it on. Only `cmux` has the part, so check for it before you ask:
`hosts[name].progress?.(query, { fraction: 0.4 })`.

## The session knows its id

On macOS and Linux a launch with a `sessionId` sets `AGENT_SEAT_SESSION_ID` for the process
in the pane (exported as `SESSION_ID_ENV`). A hook or a wrapper script there can read it to
report back under the right id. Your own value for that name in `env` wins. On Windows only
the `terminal` and `window` hosts set it.

A host that runs the command itself (tmux, WezTerm, the Herdr app, VS Code, JetBrains) puts the
variable under `env`; `terminal` sets it in the process's environment. A host that types the command into your shell (Orca, cmux, otty, herdr, a new window)
writes it as a plain prefix, `AGENT_SEAT_SESSION_ID=todo-1 claude ...`, so a `claude` that is
a shell alias or function still runs.

## Wait for a session to finish

A scheduled job sometimes wants a visible session and its exit code. The
`tmux` and `window` hosts can hold the launch until the agent exits:

```ts
import { hostCanWait, WAIT_TIMEOUT_EXIT } from '@osdlc/agent-seat'

if (hostCanWait('tmux')) {
  const { exitCode } = requirePart(hosts.tmux, 'session')({
    cwd: '/work/my-repo',
    harness: 'codex',
    binary: 'codex',
    prompt: 'Run the nightly dependency check.',
    title: 'nightly',
    wait: { runId: 'nightly-2026-11-07', timeoutMs: 30 * 60_000 },
  })
  if (exitCode === WAIT_TIMEOUT_EXIT) console.log('killed at the deadline')
}
```

The session is named after the run, so a person can watch it with
`tmux attach -t sd-nightly-2026-11-07`.

On `window` the person gets a window of their own instead, and your process keeps its terminal while
it waits. The wait ends when the agent does, also when the person closes the window: the exit code is
then the one of a hangup, 129, or what the agent chose. At the deadline the agent and what it started
are stopped, and the window stays. Four things to know:

- When the agent cannot be stopped at the deadline, the launch throws instead: the system's process
  table could not be read, or the agent started something as another user (`sudo`). What the error
  names by its pid still runs, and `onDeadline` is not called. Do not launch again on that error
  without looking.
- The window reports through a private folder under the system's temp folder, which is removed when
  the wait ends. It must be on the same machine as your process.
- Its shell must be a POSIX one, such as zsh or bash. In another shell, fish for example, the line
  does not run and the wait goes on.
- The host cannot see a window that opened and never ran the line. Give a `timeoutMs`, so such a wait
  ends too. A window that gets to it after the deadline does not start the agent.
