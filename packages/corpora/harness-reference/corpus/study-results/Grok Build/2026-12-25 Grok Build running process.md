---
kind: run
specifiedBy: "[Running process](../../methods/Running%20process/Running%20process.md)"
harness: "[Grok Build](../../harnesses/Grok%20Build.md)"
version: 1.0.116
version_basis: exact
observed: 2026-12-25
locator: sh fixture/probe.sh grok 10
excerpt:
  exact: "28118 28117 grok"
  prefix: ""
  suffix: ""
contributions:
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: created
    date: 2026-12-25T15:55:00Z
---

Run on Linux (x64) in a container, tmux, with the binary of the npm package
`@xai-official/grok-linux-x64`, not signed in.

```text
## version
grok 1.0.116 (d45bc0d81417)
## processes on the pane's tty: pid ppid args
28118 28117 grok
## the same processes: pid comm
28118 grok
## cwd of each: pid path
28118 <tmp>/work
```
