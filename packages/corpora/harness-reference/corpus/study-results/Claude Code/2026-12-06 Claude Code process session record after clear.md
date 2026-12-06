---
kind: run
specifiedBy: "[Running process](../../methods/Running%20process/Running%20process.md)"
harness: "[Claude Code](../../harnesses/Claude%20Code.md)"
version: 2.1.314
version_basis: exact
observed: 2026-12-06
locator: sh fixture/clear.sh claude '.claude/sessions/{pid}.json' sessionId --session-id /clear
excerpt:
  exact: "present, sessionId is the id given on the command line: no"
  prefix: ""
  suffix: ""
contributions:
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: created
    date: 2026-12-06T08:40:00Z
---

Run on macOS 26 (Darwin 25.6.0, arm64), tmux 3.8, in a folder the harness already trusted.

One `claude` started with `--session-id <new uuid>`, then `/clear` typed into it. No prompt was sent.

```text
## version
2.1.314 (Claude Code)
## per-process record once started
present, sessionId is the id given on the command line: yes
## sent: /clear
## per-process record after it
present, sessionId is the id given on the command line: no
## the same process is still running
yes
## per-process record after the process ended
absent
```
