---
proposition:
  subject: "[Codex CLI](../../harnesses/Codex%20CLI.md)"
  predicate: cli/process
  object:
    names:
      - codex
    helper_args:
      - app-server
    note: The app-server runs with no tty, from a binary under ~/.codex/packages/app-server-daemon.
direction: supports
strength: strong
hasEvidenceLines:
  - hasEvidenceItems:
      - "[2026-12-06 Codex CLI running process](../../study-results/Codex%20CLI/2026-12-06%20Codex%20CLI%20running%20process.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: "`ps` showed one process on the pane's tty, with `codex` as both its arguments and its `comm`."
  - hasEvidenceItems:
      - "[2026-12-06 Codex CLI app-server processes](../../study-results/Codex%20CLI/2026-12-06%20Codex%20CLI%20app-server%20processes.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: "Two processes named `codex` with no tty, both with `app-server` as the first argument."
contributions:
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: created
    date: 2026-12-06T06:10:00Z
harness: "[Codex CLI](../../harnesses/Codex%20CLI.md)"
subject: "[Running process](../../subjects/cli/Running%20process.md)"
scope:
  since: null
  until: null
  platform: []
  model: null
status: current
open:
  - Seen on macOS only. On Windows the name may carry an extension.
  - Whether an interactive session also starts an app-server child on its own tty is open. An earlier run that was not recorded showed one; the recorded run did not.
---
