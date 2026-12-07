---
id: D-12
type: decision
state: accepted
created: 2026-12-06
---

# D-12: The harness's own id is `conversationId`, and the old key is not read

## Decision

- The key `harnessSessionId` is renamed `conversationId` in the three places that define it:
  the session record, the `host_attached` event and the `harness_session_resolved` event.
  `InteractiveRun.presetHarnessSessionId` becomes `presetConversationId`.
- The old key is not mapped to the new one. It is not added to `RENAMED_KEYS`.
- On `host_attached` the key may be absent and then reads as `null`, so a line written before
  0.6 still gives its host and pid.
- The event kind `harness_session_resolved` keeps its name.

## Why

The value is the id a harness gives its own resumable thread. It names a conversation, not a
running program: the same id comes back when the harness is resumed in a new process, and a
harness can start another one inside the same process. "Session" already names several other
things around this package: a place a program runs in, a running harness process, a
multiplexer's set of windows, and the record kept here. A consumer that says "harness
session" for the running program cannot use `harnessSessionId` for the thread (#1166).

No mapping, because the package is below 1.0 and the model should carry no legacy name.
`@osdlc/agent-seat` (its D-13) and `@osdlc/agent-call` make the same rename.

## What an old store reads as

| On disk, written before 0.6 | Reads as |
|---|---|
| `record.json` with `harnessSessionId` | The record, with `conversationId: null` |
| A `host_attached` line | The event, with its host and pid and `conversationId: null` |
| A `harness_session_resolved` line | Skipped, with its `transcriptPath` |

A session that is still open across the upgrade is the one affected: its next event rebuilds
`record.json` from the log, and the record then has no conversation id and no transcript
path, until the harness resolves again. A session that has ended is read from its
`record.json`, which keeps the transcript path.

## Options considered

- **Map the old key** (`RENAMED_KEYS`). Nothing is lost, and the old name stays in the model
  for as long as old stores exist. Rejected in #1166.
- **No mapping, and require the key on `host_attached`.** The line would be skipped whole, and
  an open session would lose its host and pid as well: nothing could reach its pane.
- **No mapping, the key optional on `host_attached` (chosen).** No old name is read; a line
  whose other fields are still good is kept.
- **The same for `harness_session_resolved`.** Its id would have to be nullable, for an event
  whose point is the id. Not done; its transcript path is the cost.

## Consequences

- A writer on 0.5 and a reader on 0.6 (or the reverse) on one store do not see each other's
  conversation ids.
- The on-disk compatibility test states what the legacy fixture now reads as.
- Open: whether `harness_session_resolved` should become `conversation_resolved` (#1166).
