---
id: D-10
type: decision
state: accepted
created: 2026-12-05
---

# D-10: The Herdr desktop app is its own host, `herdr-app`

## Decision

- The Herdr desktop app gets a host of its own, `herdr-app`, beside `herdr` (the terminal
  multiplexer). `HostName` gains the value.
- `available()` means `hc` is installed, as on every other host. It does not ask whether a
  herdr-core is running.
- A launch (`session`, `terminal`) may start a herdr-core. No other part does: each first checks
  for the core's socket and answers "nothing there" when it finds none.
- "No socket found" is a complete, empty `list` only where the host knows where the socket would
  be: on macOS, with paths that were observed (R-10). On Linux, or with a socket path the host
  cannot read, the listing is not complete.
- A session is bound to its terminal by a label the core keeps (`agent-seat.session`). The host
  keeps no state file.
- `send` and `interrupt` act only on a terminal whose program reports a status.

## Why

The app and the multiplexer are different programs with different CLIs, and a session opened in
one does not show in the other (R-10, #1197). A caller picks a host by where the person works, so
the two need separate names.

Every `hc` command starts a core when none is running. A launch needs one, so it may. A `find`
or `list` that started a server as a side effect would turn a question into a change on the
person's machine, and would make "no sessions" cost a process.

`hc send` pastes and presses Enter whatever runs in the terminal. A shell would run the message
as a command, and Claude Code's folder-trust dialog would take the Enter as its answer. A status
report is the only sign that an agent is at its prompt. `hc interrupt` presses Ctrl+C in a
program that reports none, which ends it.

## Options considered

- **Teach the `herdr` host both CLIs.** One name, but the host would have to guess which app the
  caller means, and the two differ in every part.
- **A separate host (chosen).**
- **`available()` true only with a core running.** Tells the caller more, but a core starts on
  demand, so "not running" does not mean "cannot open a session". A stopped core shows as an
  empty listing instead.
- **Create the terminal through the window (`herdr-app do space.new`).** The window then runs the
  command inside a login shell that outlives it, and nothing opens when no window is. `hc run`
  with a `herdr.space` label runs the command directly, and the window shows it as a tab now or
  when it next opens.

## Consequences

- A consumer with its own `Record<HostName, …>` must add a `herdr-app` key.
- With `herdr-app` not on `PATH` the host still opens sessions; it cannot name the tab or bring
  it forward, and `focus` returns false.
- A harness that never reports a status can be opened, found, read and closed on this host, and
  cannot be sent to. Only Claude Code was observed reporting (R-10).
- Linux is declared from the documentation and not yet run.
