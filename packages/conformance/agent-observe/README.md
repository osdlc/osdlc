---
last_updated: 2026-12-06
---

# agent-observe

Observability for tools that run coding agents: a JSONL log envelope with
correlation ids passed to child processes in `OBSERVE_*` variables, a stable
machine id, a crash-safe JSONL writer, one envelope for hook payloads, session
records with their state machine and reducer, a process scan, the reconcile
decision that ends a record whose process is gone, and a secret redactor in
front of the writer.

The family is named for the npm package's planned name: `@osdlc/observe` is
renamed `@osdlc/agent-observe` in a later release, not yet.

| Implementation | Language | Directory |
|---|---|---|
| `@osdlc/observe` (reference) | TypeScript | `packages/ts/observe` |
| `agent-observe` | Rust | `packages/rust/agent-observe` |

`suite.json` holds the cases. Each section's `description` says what a case
gives and takes. Write a new case's `input` by hand, then run

```sh
pnpm --filter @osdlc/observe conformance:write
```

to write its `expect` or `error`. Never write those by hand. The generator
also runs every redactor case that sets no `lint` with an empty rule set in
place of secretlint. A case the rule set decides must carry a Rust skip, and
a case with that skip must be one the rule set decides; the generator stops
on either mismatch.

A case that records text (a JSON line, a file's bytes, `record.json`) is
compared byte for byte. Other results are compared as JSON values, object
keys in any order and numbers by value.

## Coverage

| Section | TypeScript | Rust |
|---|---|---|
| `envelope_parse` | `LogEnvelopeSchema.safeParse`, `JSON.stringify` | `LogEnvelope::from_value`, `LogEnvelope::to_json` |
| `envelope_line` | `LogEnvelopeSchema.parse` and a spread, `JSON.stringify` | `LogEnvelope::new`, `with_correlation`, `line`, `append_jsonl` |
| `correlation_from_env` | `correlationFromEnv` | `correlation_from_env` |
| `author_from_env` | `authorFromEnv` | `session::author_from_env` |
| `read_tag` | `readTag` | `read_tag` |
| `session_env` | `sessionEnv` | `session::session_env` |
| `sortable_id` | `newSortableId` | `new_sortable_id` |
| `machine_id_derive` | `deriveMachineId` | `derive_machine_id` |
| `machine_id_cache_path` | `machineIdCachePath` (internal) | `machine_id_cache_path` |
| `machine_id_resolve` | `resolveMachineId` (internal) | `resolve_machine_id` |
| `resolve_originator` | `resolveOriginator` | `resolve_originator_with` |
| `jsonl_append` | `appendJsonl` | `append_jsonl` |
| `jsonl_parse` | `parseJsonl` | `parse_jsonl` |
| `jsonl_read_from` | `readJsonlFrom` | `read_jsonl_from` |
| `hook_normalize` | `normalizeHook`, `normalizeHookText`, `rawString`, `rawNumber`, `rawValue` | `hook::normalize_hook`, `normalize_hook_text`, `raw_string`, `raw_number`, `raw_value` |
| `permission_notification` | `isPermissionNotification` | `hook::is_permission_notification` |
| `run_state_for_status` | `runStateForStatus` | `session::run_state_for_status` |
| `legal_transition` | `isLegalTransition` | `session::is_legal_transition` |
| `reduce_events` | `parseSessionEvents`, `reduceSessionEvents` | `session::parse_session_events`, `reduce_session_events` |
| `record_parse` | `SessionRecordSchema.safeParse` | `SessionRecord::from_value` |
| `session_dir` | `recordSessionEventAppliedIn`, `readSessionRecordIn`, `tailSessionEvents` | `record_session_event_applied_in`, `read_session_record_in`, `tail_session_events` |
| `scan_ps` | `parsePsEnvironment` (internal) | `session::parse_ps_environment` |
| `scan_darwin` | `scanTaggedProcesses` on `darwin` with a fake `ps` | `scan_tagged_processes` on `Platform::MacOs` with a fake runner |
| `scan_proc` | `scanTaggedProcesses` on `linux` over a temporary `/proc` | `scan_tagged_processes` on `Platform::Linux` over a temporary `/proc` |
| `process_scan_supported` | `processScanSupported` | `process_scan_supported` |
| `reconcile_decide` | `decideReconcile` | `session::decide_reconcile` |
| `reconcile_run` | `reconcileSessions` | `session::reconcile_sessions` |
| `ended_as_lost` | `endedAsLost` | `session::ended_as_lost` |
| `lifecycle_end_session` | `endSession` | `session::end_session` |
| `lifecycle_headless` | `runHeadlessSession` | `session::run_headless_session` |
| `lifecycle_interactive` | `runInteractiveSession` | `session::run_interactive_session` |
| `resolve_run` | `resolveRun` | `session::resolve_run` |
| `resolve_lineage` | `resolveLineage` | `session::resolve_lineage` |
| `redact` | `createRedactor(...).redact` | `redact::Redactor::redact` |
| `redact_json` | `createRedactor(...).redactJson` | `redact::Redactor::redact_json` |
| `redacted_line` | `appendRedactedJsonl` | `redact::append_redacted_jsonl` |
| `redactor_create` | `createRedactor` | `redact::Redactor::new` |
| `redact_pattern_problem` | `redactPatternProblem` | `redact::redact_pattern_problem` |
| `merge_redactions` | `mergeRedactions` | `redact::merge_redactions` |

`reduce_events`, `record_parse` and `session_dir` run two vocabularies:
`loose` (the TypeScript `looseSessionModel`, the Rust `LooseVocabulary`) and
`strict` (harness `alpha` or `beta`, host `tmux` or `wezterm`, launch flags
`{model?: string, verbose?: boolean}`), which each runner defines.

The lifecycle sections drive the run through ports that answer the state and
the clock from the case and record what is emitted. The TypeScript
`runInteractiveSession` takes a `beforeLaunch` callback that `open` calls;
the Rust `open` writes the launch itself. Both runners record a
`beforeLaunch` marker at that point.

## Error kinds

| Kind | When |
|---|---|
| `invalid_envelope` | A line that is not a log envelope. |
| `invalid_record` | A value that is not a session record of the vocabulary. |
| `invalid_event` | A `session_dir` step's event that is not an event of the vocabulary (a step result, not a case error). |
| `end_failed` | `reconcile_run`: writing an end threw. |
| `invalid_pattern` | `redactor_create`: a custom pattern that does not compile or has a catastrophic shape. |

`redact_pattern_problem` reports `catastrophic` or `invalid` rather than the
message: an invalid pattern's message is the regex engine's own, and the
engines differ.

## Skipped by an implementation

The TypeScript redactor runs secretlint's recommended preset as its secret
rule set. The Rust crate ships no rule set yet: whether it ports secretlint's
rules or adopts gitleaks is not decided. A redactor case whose result depends
on the rule set is skipped for Rust with that reason. Today two are: a
connection string that the preset redacts whole (the built-in rule redacts
only its password). Most cases avoid the rule set, and the cases with a
`lint` input replace it on both sides: none, one that fails, or fixed ranges.

## Not in the suite

- The secret rule set itself: secretlint's detections (GitHub, Slack, npm,
  Stripe, SendGrid and GCP keys, the strict Anthropic and OpenAI shapes, an
  AWS secret beside its access key id, basic-auth URLs), its rule ids in the
  markers, and the TypeScript side's prefilter and byte-order-mark handling
  for it.
- Reading this machine: `machineId()` and its environment override, the live
  hostname, OS login, git user name and time zone, the system `ps`, and
  `liveSessionIds`. Every case passes a probe, a fake runner or a temporary
  directory instead.
- Custom redaction patterns beyond simple shapes. A pattern is a JavaScript
  regex in TypeScript and a `regex`-crate pattern in Rust; `\s`, `\d` and
  `\w` and lookaround differ between them.
- What JavaScript gives values JSON cannot carry: a `Date`, an `Error`, a
  `Map`, a `Set`, a `BigInt`, a cycle or a `toJSON` method in `redactJson`.
- The redactor's ranges in a rule set's own units: TypeScript counts UTF-16
  code units and Rust counts UTF-8 bytes, so cases with `lint` ranges use
  ASCII text.
- Concurrent writers: the ordering of `appendRedactedJsonl` calls that are not
  awaited, and a log that keeps growing while it is projected.
- Numbers JSON parsers read differently: integers above 2^53, which
  JavaScript rounds and Rust keeps exact, and lone surrogate escapes.
- `machine_id_cache_path` on Windows: the path is joined with the platform's
  separator, so those cases are marked `unix`.
