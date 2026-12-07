---
id: R-10
type: research
state: current
created: 2026-12-05
---

# Herdr desktop app: driving a session through `hc` and `herdr-app`

Source: live checks on macOS against `hc` 0.1.23 (herdr-core) and `herdr-app` 0.1.20, examined
2026-12-05, plus each CLI's own `--help` text and `herdr-app --skill`. Every `hc` command ran
against a throwaway core, `HC_SESSION=agent-seat-probe`, and every window command against a probe
window with its own home (`HERDR_APP_HOME`). The default core and the person's window were never
touched. The probe core was stopped with `hc server stop`, the probe window quit with
`herdr-app do app.quit`, and both state directories removed. No binary or bundle was read.

This is a different app from the herdr terminal multiplexer ([R-05](herdr.md)). The two share a
name, not terminals: a session opened in one does not show in the other.

## Two programs

- **Verified.** `hc` drives herdr-core, a server that runs the terminals and keeps them alive
  when the window closes. `herdr-app` drives the open window. Installed as `~/.local/bin/hc` and
  `~/Applications/Herdr.app/Contents/MacOS/Herdr` (the `herdr-app` command).
- **Verified.** `hc --version`, `hc --help` and `hc <command> --help` do not start a core. Any
  other command does when none is running, `hc server status` included.
- **Docs-only.** On Windows `hc server status` never starts a core. Nothing was run on Windows
  or Linux.
- **Verified.** `HC_SESSION=<name>` selects a separate core with its own terminals and state
  directory. With none set the name is `default`.

## The core's socket

A running core has a socket file; `hc server stop` removes it. So "is a core running" can be read
without running `hc`, which would start one.

- **Verified.** Default: `~/.local/state/herdr-core/<session>/<session>.sock`.
- **Verified.** `HC_SOCKET=<path>` names the socket.
- **Verified.** A top-level `socket = "<path>"` in `$XDG_CONFIG_HOME/herdr-core/config.toml`
  (default `~/.config/herdr-core/config.toml`) names it.
- **Verified.** With `XDG_RUNTIME_DIR` set: `$XDG_RUNTIME_DIR/herdr-core/<session>.sock`. With
  `XDG_STATE_HOME` set: `$XDG_STATE_HOME/herdr-core/<session>/<session>.sock`.
- **Docs-only.** `/run/user/<uid>/herdr-core/` on Linux, and the order `HC_SOCKET`, then the
  config file, then the runtime directory, then the state directory.
- **Not checked.** A core that crashes may leave its socket file. The next `hc` call would then
  start a core.

## Starting a terminal

- **Verified.** `hc run --bg --json --no-parent --no-notify --cwd <dir> --label K=V -- <argv>`
  prints `{"address":"t1","agent":"<argv0 name>","cwd":"<as given>","state":"live","turn":0}` and
  returns once the terminal exists (about 0.3 s).
- **Verified.** The program runs directly, with no shell. When it exits the terminal is
  `finished`.
- **Verified.** The caller's environment is not forwarded. A variable reaches the program only
  through `env K=V` in the argv. The terminal's own environment has `HC_TERMINAL_ID`,
  `HC_SESSION`, `HC_TERMINAL_SOCKET` and `HC_SCOPE`.
- **Docs-only.** Without `--no-parent`, a terminal started from inside another core terminal ends
  with it. Without `--no-notify`, its exit is typed into the parent.
- **Verified.** A missing program or a missing `--cwd` fails with
  `{"error":{"kind":"spawn_failed",…}}`, exit 1.
- **Verified.** `--name` must be unique among live terminals, 1 to 32 of `a-z 0-9 - _ .`, and not
  shaped like an address (`invalid_params`, exit 6; a duplicate is `name_taken`, exit 1). The
  host sets no name: a caller's session id does not fit.
- **Verified.** A label value can be any text: spaces, `/`, `=`, non-ASCII, a newline and 300
  characters were all accepted. A label key may contain dots.
- **Verified.** Addresses are not reused after a core restart (`t7` followed `t6`). Finished
  records persist across a restart. A terminal without `keep` ends on `hc server stop`.

## Reading terminals

- **Verified.** `hc ls --json` prints `{"hidden_finished":N,"terminals":[…]}`, each a summary:
  `address`, `agent`, `cwd`, `state`, `turn`, and `name`, `status`, `where` when set. No labels
  and no current folder. `--label K=V` filters; `--all` includes finished terminals.
- **Verified.** `hc get <t> --json` prints one full record: `argv`, `cwd` (the launch folder, as
  given), `foreground` (`argv`, `cwd` resolved and current, `name`, `pid`), `labels`, `state`,
  `status` (null or `{app, state}`), `keep`, `parent`, `exit_code`, `reason`.
- **Verified.** `hc connect` speaks JSON-RPC on stdin and stdout, one message a line, and exits
  at end of input. `{"jsonrpc":"2.0","id":1,"method":"terminal.list","params":{}}` answers with
  one line, `result.terminals`, holding the full record of every live terminal. An unknown method
  answers `{"error":{"code":-32601,…},"id":1}`. One call replaces `hc ls` plus an `hc get` per
  terminal.
- **Docs-only.** A terminal on another machine has an address of the form `machine/t7`.

## Status

- **Verified.** A terminal's `status` comes from the program itself (OSC 7501). Claude Code
  2.1.314 reports `{"app":"claude-code","state":"idle"}` or `"working"` once it is at its prompt.
- **Verified.** Claude Code at its folder-trust dialog reports nothing: `status` is null. A plain
  program (`cat`, a shell) never reports.
- **Verified.** Before a report, `agent` in `hc ls` is the name of the launch argv's first word
  (`env` under an `env` prefix). `foreground.argv[0]` is the program that runs (`claude`).
- **Docs-only.** `blocked` is the state of an agent waiting for a person.

## Sending text

- **Verified.** `hc send --json -- <t> <text>` pastes the text and presses Enter. Options must
  come before `--`; after it, text starting with `-` is text. Multi-line text arrives as one
  paste.
- **Verified.** To an idle Claude Code it answers `{"started":true,"status":"idle","turn":0}` in
  about 0.3 s; to a working one, also `started: true`. To a plain program it answers
  `{"started":null,"status":null,"turn":0}`: the text was typed, and nothing confirms it.
- **Verified.** `--if idle` against another status fails with `status_mismatch`, exit 10, and
  types nothing. A finished terminal fails with `finished`, exit 11.
- **Docs-only.** A blocked terminal refuses with exit 9 unless `--force`. A send waits up to 60
  seconds for a person's unfinished draft in the terminal.
- **Verified.** Errors are JSON on stderr, `{"error":{"hint","kind","message"}}`. Exit codes: 2
  usage, 3 `not_found`, 7 `needs_target`, 9 `blocked`, 10 `status_mismatch`, 11 `finished`.

## Screen, stop and close

- **Verified.** `hc read --lines N -- <t>` prints the screen with N lines of history above it.
- **Verified.** `hc interrupt <t> --json --timeout <s>` presses the program's stop key and
  reports: `{"key":"esc","outcome":"still_working"}` for Claude Code, whose terminal stays open,
  and `{"key":"ctrl+c","outcome":"exited"}` for `cat`, which ended. So interrupt is only safe on
  a terminal that reports a status.
- **Verified.** `hc kill <t> --json` ends the program and prints the finished record
  (`reason: "killed"`). The record stays listed under `--all` until `hc rm <t>`, which prints
  `{"removed":"t5"}`.

## The window

- **Verified.** Bare `herdr-app` opens or raises the window. The host never runs it bare.
- **Verified.** With no window, `herdr-app status`, `ls` and `do …` print
  `herdr-app: no Herdr window at <home>/herdr-app.sock: …` and exit 2. A stale socket file after
  a quit gives the same exit.
- **Verified.** `herdr-app ls` prints `{"spaces":[{id, name, folder, machine, active,
  tabs:[{id, name, terminals:[{terminal, pane, status, app}]}]}]}`. `herdr-app status` prints the
  focused `space`, `tab` and `focused_pane`.
- **Verified.** `herdr-app do <command>` takes named flags or one JSON object
  (`herdr-app do agent.focus '{"terminal":"t10"}'` prints `{"ok":true}`). A failure prints
  `{"error":"…"}` and exits 1. In the JSON form a boolean must be a JSON boolean.
- **Verified.** A terminal started by `hc run` with no `herdr.space` label does not show in the
  window: `agent.focus` on it fails with `no running terminal "t8"`.
- **Verified.** With the label `herdr.space=<id>` the window adopts the terminal as a new tab
  (`adopt:tb:<address>`) in that space, without taking focus. A space id the window does not
  have is created, named after the folder. Giving the id of a space the window already has puts
  the tab there.
- **Verified.** A labelled terminal started with no window open is adopted when a window opens.
- **Verified.** `agent.focus --terminal <address>` switches to the terminal's tab, across spaces.
  `tab.rename --id <tab> --name <text>` names the tab.
- **Verified.** A terminal the window itself creates (`space.new --argv`) runs its argv inside a
  login shell that stays after the program exits. `hc run` does not.

## What the host does with this

- Launch: `hc run` with `herdr.space` set to the window's space on the folder, else an id
  derived from the folder, and `agent-seat.session` set to the caller's session id. Then, when
  a window answers, name the new tab and show it. May start a core
  ([D-10](../decisions/D-10-herdr-app-host.md)).
- Everything else first checks for the core's socket and answers "nothing there" when it finds
  none. Only on macOS, with a socket path it can read, does it report that as "no core runs"
  (a complete, empty listing): the Linux paths are docs-only.
- A session is bound to its terminal by the `agent-seat.session` label, which the core keeps. The
  host has no state file.
- `send` and `interrupt` act only on a terminal that reports a status.
- `find` and `list` read `herdr-app ls` once for the name of each terminal's tab, which is the
  `title` they report. `focus` reports "no Herdr window" from exit 2 of `herdr-app do`.

## Not run

- Linux and Windows.
- A second machine (`machine/t7` addresses, remote spaces).
- Codex and other harnesses: only Claude Code's status reports were observed. A harness that
  never reports a status can be opened, found and closed, and cannot be sent to.
- How long `hc interrupt` watches by default.
