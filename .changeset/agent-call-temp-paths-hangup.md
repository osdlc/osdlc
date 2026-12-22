---
'@osdlc/agent-call': patch
---

Four fixes, and corrections to the README and TSDoc.

- `callAgent` passes the right temp-file paths when the temp directory's path holds a `$` pair such as `$$` or `$&`. The agent used to get a path that does not exist.
- `agent-call run` stops the agent on SIGHUP too, such as when its terminal closes, and exits 130. The agent used to keep running.
- When a write of `agent-call run`'s output fails, such as to a closed pipe, it stops an agent still running and exits 1, or 130 when a signal came first. It used to end with an uncaught `EPIPE` or `EIO`, which could leave the agent running.
- `sessionIdFromArgv` returns `null` for a tool named like an inherited property (`constructor`, `toString`) instead of throwing.

The TSDoc of `AgentCallSpec.inheritEnv` now gives the order the code follows: a variable an adapter sets for a spec field, such as `OPENCODE_PERMISSION` for `permissions.mode`, wins over the same name in `env`.
