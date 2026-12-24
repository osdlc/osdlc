# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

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

- The Orca host keeps a truncated listing's first page, marked incomplete,
  when the re-list with `--limit` is not a listing. It used to return no
  terminals, marked complete.
