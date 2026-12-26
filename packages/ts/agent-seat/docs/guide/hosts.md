---
title: Hosts
description: What each built-in host needs, which parts it has, and how it behaves.
---

Each host drives one app through that app's own command-line tool or
companion. This page lists what each needs and where it differs. The research
behind each host, with what was run against the real app and what comes only
from its documentation, is in [`../planning/research/`](../planning/research/).

| Host | Platforms | Needs | send acks | Binds a pane to a session id | `list` |
|---|---|---|---|---|---|
| `terminal` | all | nothing | no `send` | no | no |
| `tmux` | macOS, Linux | `tmux` on `PATH` | no | yes, by session name or a session option | yes |
| `wezterm` | all | `wezterm` on `PATH` (`wezterm.exe` on Windows) and a running WezTerm | no | yes, by pane id | yes |
| `cmux` | macOS | `cmux` on `PATH` | no | yes, by a marker in the workspace's description | no |
| `herdr` | macOS, Linux | `herdr` on `PATH` | yes | yes, by pane id | yes |
| `herdr-app` | macOS, Linux | `hc` on `PATH`; `herdr-app` on `PATH` to name and show the tab | yes | yes, by a terminal label | yes |
| `orca` | macOS | `orca` on `PATH`, or the Orca app's bundled CLI | yes | yes, by terminal handle | yes |
| `otty` | macOS | `otty` on `PATH` | no | yes, by a tab-title tag | no |
| `vscode` | all | a VS Code, Cursor or Windsurf window with the `sdlc-host` extension | no | yes, by the extension | yes |
| `jetbrains` | macOS | a JetBrains IDE with the companion plugin, and `curl` | no | no | no |
| `window` | macOS | Terminal.app, or your own opener | no `send` | no | no |

## `terminal`

Runs the agent in the caller's own terminal and returns when it exits. It is the
only host that always blocks. Like `window`, it has nothing to find or send to
afterwards. Use it for a person running your tool by hand. Do not use it from a
server process that has no terminal of its own.

## `window`

Opens a new GUI terminal window running the command and returns as soon as the window is open, so
the person works in a window of their own and your process keeps its TTY. The built-in opener drives
Terminal.app through `osascript` (`do script`). To use another app, pass an opener:

```ts
import { makeWindowHost } from '@osdlc/agent-seat'

const host = makeWindowHost({
  opener: {
    available: () => true,
    // `shellCommand` is `cd <cwd> && <command>`, ready for a POSIX shell. A request that waits
    // wraps it in a line that reports the exit code.
    argv: (shellCommand) => ['open', '-na', 'Ghostty', '--args', '-e', 'sh', '-c', shellCommand],
  },
})
```

The host keeps no state: it cannot find, focus, send to or close the window afterwards. With `wait`
on the request it holds until the command in the window ends, and returns its exit code (see
[Working with open sessions](./sessions.md#wait-for-a-session-to-finish)); without it, the call returns 0 once the window is open. `focus: false` leaves out `activate`, but Terminal may still come to the front and, when it was not running, start with an empty window of its own. A supplied opener runs on any platform unless you pass `platforms`. With the built-in Terminal.app opener the window's shell stays open after the command ends; a supplied opener decides this itself.

## `tmux`

Opens a detached tmux session named after the id, `sd-<first 12 characters>-<hash>` (or
`sd-<hash of cwd>` with no id), or after the request's `name` when it has one, and returns at once. `focus` switches the current tmux client to it,
so it works only when your process runs inside tmux; outside, `tryFocus` answers `unsupported`. `send` pastes the text through a tmux buffer
and then presses Enter, so multi-line messages arrive whole. tmux cannot tell when an agent has read
its input, so `ack` is always false. `interrupt` presses Escape in the pane, which stops the
agent's turn and leaves the session open. Like `window`, it can wait for a session to exit (see
[Working with open sessions](./sessions.md#wait-for-a-session-to-finish)).

A launch with a session id stores the id on the tmux session as a user option
(`@agent-seat-session`), so `list` reports it for every session on the server, and a session
opened with a `name` is found by its id. With no
tmux server running, `list` answers a complete, empty listing. `list` asks tmux for UTF-8
output (`tmux -u`), so it reads the same under cron or launchd as in a terminal.

## `wezterm`

Spawns a pane with `wezterm cli spawn` and remembers its id. `send` and `close`
act only on a pane this host spawned and that is still live, so they never touch
a pane the person opened. `list` reports every pane, with the session id only for a
pane this host spawned for one. A pane whose folder is on another machine (an ssh session)
is listed with an empty `cwd`.

## `herdr`, `orca`

`herdr` here is the terminal multiplexer. Both apps know which agent runs in which pane and confirm that the agent took a
message, so `send` can return `ack: true`. `send` with a `harness` targets the one
matching terminal. herdr reads text that starts with `-` as a flag, so `send` refuses it.

Orca opens a terminal without `--focus` and then switches to it, so a slow worktree
adoption cannot make a create that already opened the terminal look failed. Pass
`focus: false` on the request to leave the new terminal in the background; `host.focus`
brings it forward later. A create whose reply holds no handle cannot be switched to, so it
stays in the background. `find` sees every terminal, not only Orca's first page.
`interrupt` sends Orca's interrupt-style input (`orca terminal send --interrupt`) to the
session's terminal; like `close`, it acts only on a terminal the host remembers for the id. So
does `retitle` (`orca terminal rename`), which names the terminal's tab.
`list` reads every worktree's terminals in one call.

To drive Orca yourself, take its builders and parsers from `@osdlc/agent-seat/orca`, which
loads quickly (see the README's "Argv builders"). `orcaCreateArgv` opens a plain shell for
an empty `argv` and lets Orca name the tab when there is no `title`; `orcaCloseArgv(handle,
{ tab: true })` closes the tab too; `orcaSendArgv(handle, text, { waitSubmitSecs })` sets
how long the send waits for the turn to start (10 seconds by default). `parseOrcaTerminalList`
reads every field of a listing entry, where `find` keeps only those a `FoundSession` has.

## `herdr-app`

The Herdr desktop app. It is a different program from the `herdr` multiplexer, and the two
do not share sessions. Two CLIs come with the app:

- `hc` drives herdr-core, the server that runs the terminals and keeps them when the window
  closes. The host needs it on `PATH`.
- `herdr-app` drives the open window. The host uses it to name the new tab after the
  request's `title` and to bring a terminal forward. Without it on `PATH`, or with no window
  open, the session still opens in the core and shows when a window next opens; `focus`
  returns false.

A launch runs the command with `hc run`, in the window's space on that folder when there is
one, else in a space named after the folder. `focus: false` leaves the window's view where
it is.

Any `hc` command starts a herdr-core when none is running. A launch may do so. Every other
part first looks for the core's socket and answers "nothing there" without running `hc`
when it finds none: `find` returns `[]`, `send` is not accepted, `list` returns an empty
listing. That listing is complete only where the host knows where the socket would be: on
macOS, with the default paths, an absolute `HC_SOCKET` or a plain `socket` setting in
herdr-core's `config.toml`. Anywhere else (Linux, a relative path, a setting the host cannot
read) it is not complete, because a core may run where the host did not look.
`available()` is true whenever `hc` is installed, with or without a running core.

The session id is stored as a label on the terminal (`agent-seat.session`), which the core
keeps. The host has no state file, so any process on the machine reaches a session by its
id, with or without the same `runtimeDir`.

The app knows what runs in a terminal from the status the program itself reports. `send`
and `interrupt` act only on a terminal that reports one: a shell would run the message as a
command, and Claude Code's folder-trust dialog, which reports nothing, would take the Enter
as its answer. So trust the folder first, or `send` is refused until the person has
answered the dialog. `send` returns `ack: true` when the core saw the agent start its turn.

```ts
import { makeHerdrAppHost } from '@osdlc/agent-seat'

// A named core (HC_SESSION), kept apart from the person's own.
const host = makeHerdrAppHost({ session: 'ci' })
```

The builders and parsers are also at `@osdlc/agent-seat/herdr-app`. `herdrAppDoArgv`
passes its arguments to `herdr-app do` as one JSON object, of any JSON values:

```ts
import { herdrAppDoArgv } from '@osdlc/agent-seat/herdr-app'

// A space on a folder, running a command, without moving the person's view.
herdrAppDoArgv('space.new', { folder: '/work/dir', argv: ['sh', '-c', 'make'], focus: false })
```

Run on macOS; Linux follows the app's documentation. Research:
[R-10](../planning/research/herdr-app.md).

## `cmux`, `otty`

Workspace and tab apps on macOS. A cmux launch with a session id puts a marker derived from
the id in the new workspace's description. Later calls look for it in cmux's workspace list,
which needs cmux's control socket: by default cmux refuses callers it did not start. When no
workspace carries the marker they work by directory, leaving out workspaces marked for another
session. When the list is refused they work by directory alone. `close` is the exception: with an id it
closes the marked workspace or nothing. `send` types only when exactly one agent is found, and
`close` acts only when exactly one workspace with an agent is. `progress` shows a bar and a label
on the workspace's row in the sidebar (`cmux set-progress`); it needs the control socket, and with
an id it acts only on the marked workspace. `send` also refuses text that
holds a line break or a `\n`, `\r` or `\t` escape, which cmux would press as keys.

otty puts a tag derived from the id, or from the directory without one, in the tab's title.
`send` types only into a tagged tab with an agent in its foreground, and only when exactly one is
left.

## `vscode`, `jetbrains`

These drive an editor through a companion that runs inside it:

- `vscode`: the `sdlc-host` extension opens a private local socket per window and
  registers the window under `<runtimeDir>/hosts/vscode/`.
- `jetbrains`: a plugin serves a small HTTP API on `127.0.0.1` and registers each
  IDE under `<runtimeDir>/hosts/jetbrains/`, with a per-IDE token.

The host picks the window whose open folder contains the session's directory,
the deepest one first. The companions are not published yet, so outside the
project that builds them these hosts report `available() === false`.

The JetBrains host can also open a project when no IDE has the directory open
(`openWorkspace`); the IDE then asks the person to trust it. `ensureWorkspace`
calls it for you when you turn workspace opening on:

```ts
import { ensureWorkspace } from '@osdlc/agent-seat'

ensureWorkspace(hosts.jetbrains, '/work/my-repo', true, (line) => console.log(line))
// opening /work/my-repo in WebStorm… (approve the trust prompt in the IDE if it asks; waiting up to a minute)
```

## On Windows

`terminal`, `wezterm` and `vscode` run on Windows. A terminal there runs
PowerShell, so a command line with environment variables is built for
PowerShell. Windows has not been run end to end yet.
