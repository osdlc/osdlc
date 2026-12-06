---
kind: run
specifiedBy: "[Running process](../../methods/Running%20process/Running%20process.md)"
harness: "[Pi](../../harnesses/Pi.md)"
version: 1.7.0
version_basis: exact
observed: 2026-12-06
locator: sh fixture/probe.sh pi 10
excerpt:
  exact: "10340 10338 pi"
  prefix: ""
  suffix: ""
contributions:
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: created
    date: 2026-12-06T06:10:00Z
---

Run on macOS 26 (Darwin 25.6.0, arm64), tmux 3.8.

```text
## version
1.7.0
## processes on the pane's tty: pid ppid args
10340 10338 pi
## the same processes: pid comm
10340 pi
## cwd of each: pid path
10340 <tmp>/work
## open files that look like a session store
## screen (first lines)
 ▀▀█  v1.7.0
 █▀ █ escape interrupt · ctrl+c/ctrl+d clear/exit · / commands · ! bash · ctrl+o more
 Press ctrl+o to show full startup help and loaded resources.
 Pi can explain its own features and look up its docs. Ask it how to use or extend Pi.
```
