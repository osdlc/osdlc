---
kind: run
specifiedBy: "[Running process](../../methods/Running%20process/Running%20process.md)"
harness: "[Codex CLI](../../harnesses/Codex%20CLI.md)"
version: 0.167.2
version_basis: exact
observed: 2026-12-06
locator: sh fixture/probe.sh codex 10
excerpt:
  exact: "3576  3574 codex"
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
codex-cli 0.167.2
## processes on the pane's tty: pid ppid args
 3576  3574 codex
## the same processes: pid comm
 3576 codex
## cwd of each: pid path
3576 <tmp>/work
## open files that look like a session store
~/.codex/goals_1.sqlite
~/.codex/goals_1.sqlite-shm
~/.codex/goals_1.sqlite-wal
~/.codex/logs_2.sqlite
~/.codex/logs_2.sqlite-shm
~/.codex/logs_2.sqlite-wal
~/.codex/memories_1.sqlite
~/.codex/memories_1.sqlite-shm
~/.codex/memories_1.sqlite-wal
~/.codex/queue_1.sqlite
~/.codex/queue_1.sqlite-shm
~/.codex/queue_1.sqlite-wal
## screen (first lines)
  Update available · 0.167.2 → 0.174.0
  Release notes: https://github.com/openai/codex/releases/latest
› 1. Update now (runs `brew upgrade --cask codex`)
  2. Skip
```
