---
'@osdlc/agent-seat': minor
---

**Breaking:** a `session` part returns `conversationId`, not `harnessSessionId`.

`session(req)` now returns `{ exitCode, conversationId }`, the same name a `HarnessProcess` from `listHarnessProcesses` has for the same value: the harness's own id for the conversation, the one its resume flag takes. The re-exported `ClaudeLaunchFlags` renames its field the same way. There is no alias; the type checker reports each place.
