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
- The secret rules: the redactor finds provider keys and tokens with
  betterleaks' rules (MIT) and some of our own, the same file
  `@osdlc/observe` runs. `RedactorOptions::secret_rules` gives a rule set of
  yours, a `SecretRules`, in their place.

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

### Fixed

- The redactor let some secrets through, and now replaces them: a path-like
  value under a key that only ends in `PWD` (`DB_PWD=/...`, `db.pwd=/...`); a
  number under a key that holds `min`, `count` or another count word inside a longer word
  (`adminPassword`, `accountToken`); a value under `tokenString`, `tokenSource`
  and other keys where an `s` follows `token` without making a plural; the rest
  of a cookie or digest header after a quoted value or past 2000 or 400
  characters; a quoted value past 2000 characters, or one of 6 or more cut off
  before its closing quote, unless it starts with a space or with punctuation
  that follows a string; keys and values in JSON inside a string (`\"password\":\"...\"`); and a
  short value with characters outside the BMP, such as emoji.
- `Redactor::redact` took minutes on 200 KB of text that repeats a key it
  leaves alone, such as `tokenizer:`. It now takes time in proportion to the
  text.
- A number is written with the same last digit as in JavaScript. A few were
  not, such as 2^-25: `2.9802322387695313e-8`, now
  `2.9802322387695312e-8`. Both read back as the same number.
- `Redactor::new` no longer panics when this process's environment holds a
  value that is not Unicode. The value is read as Node reads it and scrubbed
  when its name is secret.
- `reconcile_sessions` reports a record as unknown when its last evidence is
  no valid date, such as `i64::MIN` with a start that does not parse. It used
  to return an error there and leave the records after it unchecked.
- A machine id derived from the hostname, because the platform's own id could
  not be read, is no longer cached. One failed probe used to change the
  machine's id for good. Now it changes the id for that process and its
  children only, and reconcile takes a session they recorded for another
  machine's. `uninitialized` in `/etc/machine-id`, which systemd writes before
  the first boot, no longer counts as an id: it gave every such machine the
  same one, and that id is no longer read from the cache. A probe that runs a
  command works when the working directory has been removed.
- The Linux process scan answers "could not tell" when listing `/proc` fails
  part way. It used to return the processes read so far, so reconcile could
  end a live session.
- The docs now say which session events apply and which are ignored after the
  end, when a record that reconcile ended is digested, and which JSON does not
  parse.
