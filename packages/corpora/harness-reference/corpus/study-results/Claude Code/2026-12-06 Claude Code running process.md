---
kind: run
specifiedBy: "[Running process](../../methods/Running%20process/Running%20process.md)"
harness: "[Claude Code](../../harnesses/Claude%20Code.md)"
version: 2.1.314
version_basis: exact
observed: 2026-12-06
locator: sh fixture/probe.sh claude 10 '.claude/sessions/{pid}.json'
excerpt:
  exact: "2193  2188 claude"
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

The harness was still asking whether to trust the folder, and had written no per-process record.

```text
## version
2.1.314 (Claude Code)
## processes on the pane's tty: pid ppid args
 2193  2188 claude
## the same processes: pid comm
 2193 claude
## cwd of each: pid path
2193 <tmp>/work
## open files that look like a session store
## per-process record: ~/.claude/sessions/{pid}.json
pid 2193: absent
## screen (first lines)
────────────────────────────────────────────────────────────────────────────────────────────────────
 Accessing workspace:
 <tmp>/work
```
