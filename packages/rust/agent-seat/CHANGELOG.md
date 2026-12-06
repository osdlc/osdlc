# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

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
