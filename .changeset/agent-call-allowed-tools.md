---
"@osdlc/agent-call": minor
---

`ClaudeSessionFlags` gains `allowedTools`: the tools an interactive claude session may use in every turn without asking. `claudeSessionArgv` passes them as one comma-joined `--allowedTools` value, before `--append-system-prompt`, and `claudeResumeArgv` passes them again on resume, since claude does not keep them with the session. An empty list adds no flag. Existing calls are unchanged.
