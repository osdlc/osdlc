---
"@osdlc/agent-seat": minor
---

A launch takes a `name`: a readable name for the session, fixed for its life. The `tmux` host names the tmux session after it, with characters tmux does not allow turned into `-`, and adds `-2`, `-3` and so on when the name is taken. Later calls find the session by its `sessionId`, which the host stores on the tmux session. The other hosts ignore `name`. A launch without one gets the same tmux name as before. On `tmux`, a launch now throws when its `sessionId` already has an open session under any name, except a waiting launch that has a `runId` and no `name`.

A new `retitle` part, `retitle(query, title)`, changes the title a host shows after the launch: the window's name on `tmux`, the tab's on `orca`. The argv builders behind it are `tmuxRenameWindowArgv` and `orcaRenameArgv`.

**Breaking:** `HostParts` has a new required member, `retitle`. Code that builds a whole `HostParts` value itself must add it. A host of your own needs no change, since its parts are optional.
