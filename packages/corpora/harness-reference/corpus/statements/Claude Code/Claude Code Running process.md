---
proposition:
  subject: "[Claude Code](../../harnesses/Claude%20Code.md)"
  predicate: cli/process
  object:
    names:
      - claude
direction: supports
strength: strong
hasEvidenceLines:
  - hasEvidenceItems:
      - "[2026-12-06 Claude Code running process](../../study-results/Claude%20Code/2026-12-06%20Claude%20Code%20running%20process.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: "`ps` showed one process on the pane's tty, with `claude` as both its arguments and its `comm`."
  - hasEvidenceItems:
      - "[2026-12-06 Claude Code process session records](../../study-results/Claude%20Code/2026-12-06%20Claude%20Code%20process%20session%20records.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: 27 running processes were found by that name.
contributions:
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: created
    date: 2026-12-06T06:10:00Z
harness: "[Claude Code](../../harnesses/Claude%20Code.md)"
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
