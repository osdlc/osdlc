# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- The Rust twin of `@osdlc/agent-call` 0.16.0, numbered with it. One call
  spec (`AgentCallSpec`) planned by `plan_call` for the ten built-in
  adapters (claude, codex, antigravity, opencode, copilot, pi, qwen, droid,
  cursor with its `.cursor/cli.json` permission edit and lock, and
  deepseek), `custom_adapter` and `template_adapter`; `adapter_for`,
  `BUILTIN_AGENTS` and `detect_agents`.
- `call_agent`: the temp dir and `TMP_TOKEN`, the child environment
  (`BASELINE_ENV`, `inherit_env`, `unset_env`), a `PATH` lookup on absolute
  entries only, its own process group, a timeout that sends SIGTERM and then
  SIGKILL after 5 s, a per-stream `max_output_bytes` cap, `on_output` and
  `on_spawn` callbacks and a `CancelToken`, through `command-seam`.
- `parse_output`, `classify_failure`, the `agent-conversation/1` model with
  `assistant_text` and `tool_calls`, `model_args`, `interactive_argv` and the
  claude session, resume, plugin and hook helpers.
- The `agent-call run` command line as the `agent-call` binary, behind the
  default `cli` feature.
- The shared conformance suite, `packages/conformance/agent-call/`, run by
  `tests/conformance.rs`.
- `session_id_from_argv(tool, argv)`, as `@osdlc/agent-call` 0.17's
  `sessionIdFromArgv`: the session id a CLI's command line opens or resumes,
  read back from the flags the adapters write; `None` for a fork and for a
  value that is not an id for that CLI (a pi session file name is not one).
  Experimental. The crate moves to 0.17.0 with it.

- `PermissionSpec::locked`, as `@osdlc/agent-call` 0.20's `permissions.locked`: a
  read-only call held to a locked-down posture, for an agent that judges text or
  a repository you do not trust. An agent that cannot hold to it (only claude
  can), a field that would loosen it, and a context file the agent could not
  read, are each `PlanError::LockedRefused`. The crate moves to 0.20.0 with it.
- `inherit_env` and `unset_env` entries that end in `*` are prefixes, such as
  `LC_*`.
- `CallOptions::runner`: run a call on a `command_seam::CommandRunner` of the
  caller's own.

### Changed

- **Breaking:** `ClaudeLaunchFlags::harness_session_id` is now
  `conversation_id`, as in `@osdlc/agent-call` 0.18. It is the id a harness
  gives its own resumable thread, which `claude --session-id` presets. The
  crate moves to 0.18.0 with it.
- `parse_key_list`, `KeyRing` and `call_with_keys`, as `@osdlc/agent-call`
  0.19's `parseKeyList`, `KeyRing` and `callWithKeys`: several API keys for one
  environment variable, tried in order. A run that fails with cause `auth` or
  `quota` retires its key for the ring's life and runs again with the next
  key; any other result is returned as it is. `call_with_keys` takes the run
  as a closure, so a host passes `call_agent` with its own options.
  Experimental. The crate moves to 0.19.0 with it.

### Fixed

- cursor drops an allow entry that names a bare command with no trailing `*`,
  such as `Bash(git)`, with a note. It used to become `Shell(git)`, which
  allows every git command.
- A spec path that is a link which cannot be resolved, such as one to
  `/proc/self/fd/0` when stdin is a pipe, is refused. So is a path whose real
  path is too long to name, or names nothing though the system opens the file.
- codex: an MCP server whose name has anything but ASCII letters, digits, `-`
  and `_` is skipped and named in the `mcp.servers` note, since codex cannot
  take it, and a key of a table in a server's entry that is not a bare TOML
  key, such as an `env` name with a dot, is quoted.
- An agent's JSON output that holds half of a character as an escape, such as
  a lone `\ud83d` from a cut emoji, is read, with U+FFFD in its place. The event
  used to be skipped, and a json envelope made the run an `agent-error`.
- An empty `TMPDIR` means `/tmp`. The per-call temp directory used to be made
  in the current folder.
- `agent-call run` exits 130, not 1, when a signal stopped the run and its
  terminal or pipe is gone, and exits 1 instead of panicking when stderr is
  gone. An option given twice takes the last value, as in the TypeScript
  package, instead of being refused. The usage text names SIGHUP.
