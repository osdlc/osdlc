---
'@osdlc/agent-call': minor
---

**Breaking:** `ClaudeLaunchFlags.harnessSessionId` is now `conversationId`.

The flag that presets Claude Code's session id (`--session-id`) is named for what the value is: the id of the conversation, which `sessionIdFromArgv` reads back. There is no alias.
