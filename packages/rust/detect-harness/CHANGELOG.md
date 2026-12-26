# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.10.0] - 2026-12-25

### Added

- **Breaking:** Grok Build is a built-in harness: `BuiltinHarness::Grok`, id
  `grok`, alias `grok-build`. `detect` returns a report for it, so a catalogue
  has seven, and `harness_of_command` recognises its process. An exhaustive
  `match` over `BuiltinHarness` needs an arm for it.

## [0.9.0] - 2026-12-08

### Added

- The Rust twin of `@osdlc/detect-harness` 0.7: `detect` over the six
  built-in providers (Claude Code, Codex, Cursor, opencode, pi, Antigravity)
  and custom `HarnessProvider`s; the report as serde types with the
  TypeScript package's JSON; MCP secret redaction; the location table and
  its resolvers; `current`, `which` and `harness_id`; the shared readers in
  `read` and `frontmatter`; and the experimental plugin model in `model`.
  Folder listings sort as the TypeScript package's `localeCompare` does,
  names outside ASCII included, by an ICU-free collation. Checked against
  the shared conformance suite
  `packages/conformance/detect-harness/suite.json`.
- `@osdlc/detect-harness` 0.8: `harness_of_command(argv)`, which harness a
  running process is from its command line, and
  `process_record_path(harness, pid, ctx)`, where a harness keeps its file
  about a running process. The location table gains `process`
  (`ProcessSigns`: names, marker, helper arguments of subcommands that run
  no session) and `process_record` (`ProcessRecord`, Claude Code only).
  Experimental.

### Changed

- The Claude Code provider finds a linked worktree's main checkout with
  `typed-git`'s `resolve_git_dirs`, a new dependency, still through the
  detection context's reads (so project mode's limits hold) and still
  without running git. The answer is the same: the main checkout when the
  `.git` file and its `commondir` name one, else none.
- The version moves to 0.9 to stay level with `@osdlc/detect-harness` 0.9,
  which made the same change.
