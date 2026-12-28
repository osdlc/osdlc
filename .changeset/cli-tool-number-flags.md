---
"@osdlc/cli-tool": minor
---

Added: a flag can be `kind: 'number'`, with optional `integer`, `min` and `max`. It parses to a `number`. Empty text, `NaN`, `Infinity`, trailing letters and numbers outside the limits are usage errors that name the flag and the limits, and the help states the limits. The command tree's `help`, `schema`, MCP and HTTP surfaces know it too.
