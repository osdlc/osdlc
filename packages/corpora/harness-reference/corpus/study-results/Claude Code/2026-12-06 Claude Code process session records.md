---
kind: run
specifiedBy: "[Running process](../../methods/Running%20process/Running%20process.md)"
harness: "[Claude Code](../../harnesses/Claude%20Code.md)"
version: 2.1.314
version_basis: exact
observed: 2026-12-06
locator: node fixture/records.mjs claude '.claude/sessions/{pid}.json' sessionId --session-id --resume -r
excerpt:
  exact: "record files: 27, for a pid that is not running: 0"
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

Every `claude` process running on the machine, 27 of them, each past the folder-trust question. Eleven were started with `--session-id` or `--resume`.

```text
processes named claude: 27
  16  no id in argv
  1  no tty, record, kind=interactive
  26  on a tty, record, kind=interactive
  27  record.cwd is the process cwd
  27  record.pid is the pid
  11  record.sessionId is the id in argv
record versions: 2.1.314
record keys: asksForConvertedSkills bridgeSessionId cwd entrypoint kind messagingSocketPath name nameSince nameSource peerFeatures peerProtocol pid pidDomain procStart sessionId startedAt status statusUpdatedAt tmux updatedAt version waitingFor
record files: 27, for a pid that is not running: 0
```
