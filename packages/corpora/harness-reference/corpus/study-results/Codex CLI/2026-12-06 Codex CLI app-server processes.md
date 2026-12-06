---
kind: run
specifiedBy: "[Running process](../../methods/Running%20process/Running%20process.md)"
harness: "[Codex CLI](../../harnesses/Codex%20CLI.md)"
version: 0.174.0
version_basis: inferred
observed: 2026-12-06
locator: sh fixture/named.sh codex
excerpt:
  exact: app-server --listen unix:// --managed-daemon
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

No interactive Codex session was open. Both processes are the background app-server, with no tty. The version is the one in the path of the binary.

```text
??       ~/.codex/packages/app-server-daemon/releases/0.174.0-aarch64-apple-darwin/bin/codex app-server daemon pid-update-loop
??       ~/.codex/packages/app-server-daemon/releases/0.174.0-aarch64-apple-darwin/bin/codex app-server --listen unix:// --managed-daemon
```
