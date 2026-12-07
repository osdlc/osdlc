---
proposition:
  subject: "[Claude Code](../../harnesses/Claude%20Code.md)"
  predicate: cli/process-record
  object:
    supported: true
    path: ~/.claude/sessions/{pid}.json
    id_field: sessionId
    fields:
      - pid
      - cwd
      - kind
      - status
      - version
      - startedAt
    removed_on_exit: true
    note: Not there while the folder-trust question is on screen. A process with no tty has one too. After /clear the same process's file names the new session, so the id can differ from one given on the command line.
direction: supports
strength: strong
hasEvidenceLines:
  - hasEvidenceItems:
      - "[2026-12-06 Claude Code process session records](../../study-results/Claude%20Code/2026-12-06%20Claude%20Code%20process%20session%20records.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: "All 27 running processes had the file. Its `pid` and `cwd` matched the process table for all 27, and its `sessionId` matched the id on the command line for the 11 started with one. No file was left for a process that had ended."
  - hasEvidenceItems:
      - "[2026-12-06 Claude Code running process](../../study-results/Claude%20Code/2026-12-06%20Claude%20Code%20running%20process.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: At the folder-trust question the file was absent.
  - hasEvidenceItems:
      - "[2026-12-06 Claude Code process session record after clear](../../study-results/Claude%20Code/2026-12-06%20Claude%20Code%20process%20session%20record%20after%20clear.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: "Started with an id on the command line, the file named that id. After `/clear` in the same process it named another, and it was gone once the process ended."
contributions:
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: created
    date: 2026-12-06T06:10:00Z
harness: "[Claude Code](../../harnesses/Claude%20Code.md)"
subject: "[Process session record](../../subjects/cli/Process%20session%20record.md)"
scope:
  since: null
  until: null
  platform: []
  model: null
status: current
open:
  - Whether the id also follows /resume inside the process was not checked.
  - Whether the file is documented, and whether its keys stay the same across versions, was not checked. It was read on 2.1.314 only.
  - Seen on macOS only.
---
