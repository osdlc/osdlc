# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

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
