# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `SessionRequest::name` and `CommandRequest::name`: a readable name for the
  session, which the `tmux` host gives the tmux session. Later parts find it
  by its `session_id`, stored on the tmux session. **Breaking** for code that
  builds `SessionRequest` or `CommandRequest` field by field.
- The `retitle` part (`RetitlePart`, `HostPart::Retitle`) changes the title a
  host shows for a session, on `tmux` and `orca`. `tmux_rename_window_argv`
  and `orca_rename_argv` build its commands. **Breaking** for a `match` on
  `HostPart` with no wildcard.
- The `progress` part (`ProgressPart`, `HostPart::Progress`,
  `SessionProgress`) shows how far a session has come, on `cmux`
  (`cmux_set_progress_argv`).
- The `window` host honours `wait`: the launch holds until the command in the
  window ends and returns its exit code, or stops it at `timeout_ms`
  (an error when it cannot find or stop it).
  `host_can_wait(HostName::Window)` is now true. Before this the host ignored
  `wait` and returned at once. **Breaking** for a caller that
  passed `wait` to it and relied on that. `WindowOptions` has `sleep` and
  `now`: **Breaking** for code that builds it field by field.
- `list_harness_processes` lists Grok Build's sessions, as `grok`. A process
  called `agent` that does not name Cursor's folder is left out:
  `@osdlc/agent-seat`'s `allowExec`, which runs the program to tell, has no
  counterpart here yet.
  **Breaking**: the re-exported `Platform` comes from `detect-harness` 0.10.
  The crate moves to 0.18.0 with it.
- `ListHarnessProcessesOptions::env_keys` names environment variables to
  return for each process, in the new `HarnessProcess::env`. They come from
  the read that gives `session_id`. A variable the process does not have is
  absent, and `env` is empty when its environment could not be read.
  **Breaking** for code that builds either struct field by field. The crate
  moves to 0.17.0 with it.
- Level with `@osdlc/agent-seat` 0.16.0. `parse_orca_terminal_list` reads
  every field of an `orca terminal list --json` entry (`OrcaTerminalEntry`:
  `tab_id`, `title`, `connected`, `writable` and `preview` included),
  `parse_orca_truncated_total` reads a truncated listing's `totalCount`, and
  `orca_error_code` an Orca reply's `error.code`. `orca_found_session` turns
  an entry into a `FoundSession`. `ORCA_SEND_WAIT_SUBMIT_SECS` is public.
- `orca_create_argv` opens a plain shell for an empty `argv` (no
  `--command`), and leaves out `--title` for an empty title, so Orca names the
  tab.
- Level with `@osdlc/agent-seat` 0.14.0. `try_focus` and `check_focus` say
  why a session was not, or cannot be, brought forward: a `FocusFailure`
  whose `kind` is `NotFound`, `HostUnavailable`, `Unsupported` or `Failed`,
  with the host's own message and output. The built-in hosts back them with
  the new optional parts `FocusResultPart` and `CanFocusPart`; `HostPart`
  gains `FocusResult` and `CanFocus`, and a host of your own gets all three
  focus parts from one `FocusAttempt` impl.
- `list_harness_processes` lists every harness process on the machine,
  whatever started it, with its harness, pid, folder, terminal, conversation
  id and the session id it was opened for, and places each one in the pane
  of a listed host. Experimental: run on macOS and Linux only.
- `FoundSession` gains `title` (what the host shows now: Orca, the Herdr
  app, tmux and WezTerm), `pid` and `tty` (the join keys: tmux both, WezTerm
  the `tty`, the Herdr app the foreground `pid`) and `processes`. `Host`
  gains `pane_env`; Orca declares `ORCA_TERMINAL_HANDLE`.
- `tmux_list_all_argv` prints the pane's process, terminal and window name,
  and `parse_tmux_sessions` reads that format. New `tmux_pane_argv` and
  `tmux_live_pane_argv`; `find` reads the session's pane in the same tmux
  call that checks it exists.
- `find` and `list` run `herdr-app ls` on the Herdr app when there is a
  terminal to name, and the cmux focus lists workspaces first.
- `ListHarnessProcessesOptions::timeout_ms`: how long one `ps` or `lsof`
  call may take. Default 15 seconds.

### Changed

- **Breaking:** `orca_send_argv` takes the seconds to wait for the turn to
  start (`None` for 10), `orca_close_argv` takes whether to close the tab
  too (`--tab`), and `herdr_app_do_argv` takes its arguments as any
  iterable of `(&str, serde_json::Value)` pairs, so `space.new` can be
  given `focus: false` and an `argv` array.
  The crate moves to 0.16.0 with it.
- **Breaking:** a `session` part returns `conversation_id`, not
  `harness_session_id`, as in `@osdlc/agent-seat` 0.15. It is the same value
  `HarnessProcess::conversation_id` holds. The crate moves to 0.15.0 with it.
- `list_harness_processes` reads the process table as
  `@osdlc/process-table` does. A `ps` table cut short at the output cap is
  "not complete", not a short table. On Linux a process that has gone by the
  second read, or whose pid went to another program, is still listed with
  `tty` and `session_id` `None`, and a row that needs its exact arguments is
  left out when the pid is another program by then.

- The Rust twin of `@osdlc/agent-seat` 0.12.0, numbered with it. The host
  contract in parts (`Host`, one trait per part, `require_part`,
  `HostPartMissing`, `HostError`), `host_registry` with the eleven built-in
  hosts (terminal, tmux, WezTerm, cmux, herdr, the Herdr app, Orca, otty,
  VS Code, JetBrains and a new window), and each host's argv builders and
  parsers.
- The harness axis: `harness_argv`, `validate_harness`, `with_env`,
  `env_prefix_line`, `command_argv`, `command_line`, `wrapper_session` and
  `harness_native_send`; codex's session id from its rollout files
  (`find_codex_session_id`).
- The IDE companion registries, the remembered session panes and
  `ensure_workspace`.
- A VS Code window transport that talks to the window's socket directly
  (`socket_transport`), in place of the TypeScript package's Node.js child.
- The shared conformance suite, `packages/conformance/agent-seat/`, run by
  `tests/conformance.rs`.

### Fixed

- `send` answers `SendReceipt::UNCERTAIN`, not `REFUSED`, when the app's
  command was stopped before it exited, as at the time limit: the text may be
  in the session, and a caller that tried its next route could deliver it
  twice. This holds for every host with a `send` part and for
  `harness_native_send`. On JetBrains and VS Code it holds too when the app
  may have taken the request and gave no reply, and on tmux when the text was
  pasted and the Enter after it failed. A Herdr app command that could not
  start is `REFUSED`.
- cmux: `close` with a session id closes only the workspace marked with that
  id. With no marked workspace, or with the workspace list refused, it closed
  the one agent workspace at the cwd, which could be another agent's.
- otty: `send` types only when exactly one tagged tab shows an agent. It typed
  into the first of several.
- tmux: a command of one word whose path holds a space runs. tmux gives a lone
  word to its shell, which split it. A shell command line given as one word no
  longer runs there, as on every other host. `find` reports `alive: false` for
  a dead pane, as `list` does.
- `terminal`: an empty `argv` is refused when `env` is set too. It ran `env`
  alone.
- `list_harness_processes` places a harness in an Orca or Herdr app terminal
  in which the app shows no agent, and reads the process table as
  `@osdlc/process-table` 0.1.1 does: a program whose name starts with
  another's is another program, a process that has exited and is not collected
  yet keeps no details, the first of two values for one variable is the one
  read (Linux), and a no-break space or a line separator in a command line
  neither splits an argument nor hides the process.
- A byte that is not UTF-8 no longer hides a process's arguments or
  environment, an IDE registry file or the Herdr core's `config.toml`.
- The commands that are about no folder run in `/` when the temporary folder
  is missing or cannot be entered, and `TMP` and `TEMP` are read after an
  unset or empty `TMPDIR`. With no `HOME`, the home folder is the one the
  system has on record.
- `pid_alive` is false for zero and a negative number. A negative pid in an
  IDE registry file panicked in a debug build and could read as alive.
- A sign inside a `%XX` escape of a WezTerm cwd, or inside a hexadecimal
  number, is refused.
- The longest `wait_ms` and `timeout_ms` no longer overflow: that panicked in
  a debug build, and in a release build ended the wait at once.
- A failure to write a session's pane record no longer panics when nobody
  reads stderr.
- Docs: which hosts set `AGENT_SEAT_SESSION_ID` on Windows, that the VS Code
  request has a time limit there too, what `focus: false` does on each host,
  when `processes` is left off a session, and several comments.
- The Orca host keeps a truncated listing's first page, marked incomplete,
  when the re-list with `--limit` is not a listing. It used to return no
  terminals, marked complete.
