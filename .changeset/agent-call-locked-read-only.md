---
"@osdlc/agent-call": minor
---

`permissions.locked` holds a `read-only` call to a locked-down posture, for an agent that judges text or a repository you do not trust: only the tools that read files, inside the working directory, with no settings files, hooks, MCP servers, plugins or skills. It is never approximated. Planning throws for an agent that cannot hold to it (only claude can), for a field that would loosen it, and for a context file the agent could not read. The `agent-call run` spec file takes it too.

`inheritEnv` and `unsetEnv` take a prefix: an entry that ends in `*`, such as `LC_*`, matches every name that starts with it.
