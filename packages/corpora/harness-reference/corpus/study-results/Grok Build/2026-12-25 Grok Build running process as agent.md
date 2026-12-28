---
kind: run
specifiedBy: "[Running process](../../methods/Running%20process/Running%20process.md)"
harness: "[Grok Build](../../harnesses/Grok%20Build.md)"
version: 1.0.116
version_basis: exact
observed: 2026-12-25
locator: sh fixture/probe.sh agent 10
excerpt:
  exact: "28250 28249 agent"
  prefix: ""
  suffix: ""
contributions:
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: created
    date: 2026-12-25T15:55:00Z
---

The same binary as in the run under its own name, copied to a file called `agent`. Linux (x64),
in a container, not signed in.

```text
## version
grok 1.0.116 (d45bc0d81417)
## processes on the pane's tty: pid ppid args
28250 28249 agent
## the same processes: pid comm
28250 agent
## cwd of each: pid path
28250 <tmp>/work
```

`agent --help` starts with `Grok Build TUI`.
