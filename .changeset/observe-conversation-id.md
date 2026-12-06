---
'@osdlc/observe': minor
---

**Breaking:** the key `harnessSessionId` is now `conversationId`.

It is renamed on the session record, on the `host_attached` and `harness_session_resolved` events, and `InteractiveRun.presetHarnessSessionId` is now `presetConversationId`. The value is the id a harness gives its own resumable thread, which outlives a process and can be replaced inside one; "session" already names several other things here.

The old key is not read. A `record.json` or a `host_attached` line written before this version loads with `conversationId: null`, and a `harness_session_resolved` line written before it is skipped, with the transcript path it reported. A session that is still open across the upgrade loses its conversation id and transcript path at its next event, until the harness resolves again.
