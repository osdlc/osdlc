---
kind: run
specifiedBy: "[Running process](../../methods/Running%20process/Running%20process.md)"
harness: "[Cursor](../../harnesses/Cursor.md)"
version: 2026.11.22-e9042b2
version_basis: exact
observed: 2026-12-06
locator: sh fixture/probe.sh cursor-agent 10
excerpt:
  exact: "6116  6115 ~/.local/bin/cursor-agent --disable-sigusr1 --use-system-ca ~/.local/share/cursor-agent/versions/2026.11.22-e9042b2/index.js"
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
2026.11.22-e9042b2
## processes on the pane's tty: pid ppid args
 6116  6115 ~/.local/bin/cursor-agent --disable-sigusr1 --use-system-ca ~/.local/share/cursor-agent/versions/2026.11.22-e9042b2/index.js
## the same processes: pid comm
 6116 ~/.local/bin/cursor-agent
## cwd of each: pid path
6116 <tmp>/work
## open files that look like a session store
<tmpdir>/cursor-agent-logs-502/session-2026-12-06T06-11-35-968Z-6116-1.log
## screen (first lines)
  ╭─────────────────────────────────────────────────────────────────────────────────────────────────
  │
  │  ⚠ Workspace Trust Required
```
