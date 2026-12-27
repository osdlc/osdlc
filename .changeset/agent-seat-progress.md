---
"@osdlc/agent-seat": minor
---

A new `progress` part, `progress(query, { fraction, label })`, shows how far a session has come. On `cmux` it is the bar on the workspace's row in the sidebar (`cmux set-progress`, built by `cmuxSetProgressArgv`). It returns `false` instead of throwing when cmux refuses. No other host has the part.

**Breaking:** `HostParts` has a new required member, `progress`. Code that builds a whole `HostParts` value itself must add it. A host of your own needs no change, since its parts are optional.
