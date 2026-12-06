# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- The Rust twin of `@osdlc/observe` 0.5: the JSONL log envelope and the
  `OBSERVE_*` correlation ids, sortable ids, the stable machine id and its
  cache, the crash-safe JSONL writer and readers, the hook envelope (`hook`),
  session records with their state machine, reducer, event log, env tags,
  process scan, reconcile and lifecycle (`session`), and the redactor with the
  redacted JSONL writer (`redact`). On-disk formats are byte-compatible with
  the TypeScript package. Checked against the shared conformance suite
  `packages/conformance/agent-observe/suite.json`.
- `SecretRules`, the redactor's secret-rule pass as a trait. No rule set ships
  yet: provider-key detection by rule set (secretlint's preset in the
  TypeScript package) waits on the choice between a secretlint port and
  gitleaks.
