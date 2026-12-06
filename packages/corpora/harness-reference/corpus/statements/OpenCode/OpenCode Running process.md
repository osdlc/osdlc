---
proposition:
  subject: "[OpenCode](../../harnesses/OpenCode.md)"
  predicate: cli/process
  object:
    names:
      - opencode
direction: supports
strength: strong
hasEvidenceLines:
  - hasEvidenceItems:
      - "[2026-12-06 OpenCode running process](../../study-results/OpenCode/2026-12-06%20OpenCode%20running%20process.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: "`ps` showed one process on the pane's tty, with `opencode` as both its arguments and its `comm`."
contributions:
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: created
    date: 2026-12-06T06:10:00Z
harness: "[OpenCode](../../harnesses/OpenCode.md)"
subject: "[Running process](../../subjects/cli/Running%20process.md)"
scope:
  since: null
  until: null
  platform: []
  model: null
status: current
open:
  - Seen on macOS only. On Windows the name may carry an extension.
---
