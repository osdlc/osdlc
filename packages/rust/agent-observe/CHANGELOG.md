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

### Changed

- **Breaking:** the key `harnessSessionId` is now `conversationId`, as in
  `@osdlc/observe` 0.6: on the session record, on the `host_attached` event
  and on the `harness_session_resolved` event. The fields are
  `conversation_id`, and `InteractiveRun::preset_harness_session_id` is
  `preset_conversation_id`. The old key is not read. In a store written
  before 0.6 a record reads with `conversation_id: None`, a `host_attached`
  line reads with its host and pid and no id, and a
  `harness_session_resolved` line is skipped. The crate moves to 0.6.0 with
  it.
