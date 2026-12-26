# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.5.0] - 2026-12-25

### Added

- **Breaking:** `HarnessId::Grok`, the short id `grok` for the slug
  `grok-build`. An exhaustive `match` over `HarnessId` needs an arm for it.
- The file says how a running Grok Build shows in the process table.

## [0.4.0] - 2026-12-06

### Added

- The Rust twin of `@osdlc/harness-knowledge` 0.3: the compiled knowledge
  file and its schema, shipped in `data/`; `Knowledge` and its parts as serde
  types; `load_knowledge`, `lookup`, `fact`; `HARNESS_SLUGS`, `HarnessId`,
  `slug_for`, `id_for`, `credential_env` and `config_dir_env`; and the
  `versions` module. Checked against the shared conformance suite
  `packages/conformance/harness-knowledge/suite.json`.
- The data of `@osdlc/harness-knowledge` 0.4: two new subjects,
  `cli/process` (how a running harness shows in the process table: Claude
  Code, Codex CLI, Cursor, OpenCode, Pi) and `cli/process-record` (the file a
  harness keeps per running process that names its session: Claude Code).
