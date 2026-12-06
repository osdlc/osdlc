---
proposition:
  subject: "[Cursor](../../harnesses/Cursor.md)"
  predicate: cli/process
  object:
    names:
      - agent
      - cursor-agent
    marker: /cursor-agent/versions/
    note: A node process. Its first argument is the launcher path it was started by; the last is the index.js of the installed version.
direction: supports
strength: strong
hasEvidenceLines:
  - hasEvidenceItems:
      - "[2026-12-06 Cursor running process as agent](../../study-results/Cursor/2026-12-06%20Cursor%20running%20process%20as%20agent.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: "Started as `agent`: the first argument ends in `/agent` and the last is under `cursor-agent/versions/`."
  - hasEvidenceItems:
      - "[2026-12-06 Cursor running process as cursor-agent](../../study-results/Cursor/2026-12-06%20Cursor%20running%20process%20as%20cursor-agent.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: "Started as `cursor-agent`: the first argument ends in `/cursor-agent` and the last is under `cursor-agent/versions/`."
contributions:
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: created
    date: 2026-12-06T06:10:00Z
harness: "[Cursor](../../harnesses/Cursor.md)"
subject: "[Running process](../../subjects/cli/Running%20process.md)"
scope:
  since: null
  until: null
  platform: []
  model: null
status: current
open:
  - Cursor's subcommands (`agent ls`, `agent mcp`, `agent login` and others) were not looked at. They follow the launcher's own arguments, so they are not the first argument.
  - Seen on macOS only. On Windows the name may carry an extension.
---
