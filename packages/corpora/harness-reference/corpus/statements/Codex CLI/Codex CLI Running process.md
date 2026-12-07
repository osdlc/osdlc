---
proposition:
  subject: "[Codex CLI](../../harnesses/Codex%20CLI.md)"
  predicate: cli/process
  object:
    names:
      - codex
    helper_args:
      - app-server
      - login
      - logout
      - mcp
      - plugin
      - remote-control
      - app
      - completion
      - update
      - doctor
      - sandbox
      - debug
      - apply
      - a
      - queue
      - archive
      - delete
      - migrate-rollouts
      - migrate-nfs-db
      - unarchive
      - cloud
      - exec-server
      - features
      - help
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
  - hasEvidenceItems:
      - "[2026-12-06 Codex CLI subcommands help](../../study-results/Codex%20CLI/2026-12-06%20Codex%20CLI%20subcommands%20help.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: moderate
    description: "`codex --help` lists them as subcommands that manage, inspect or serve. `exec`, `review`, `resume` and `fork` run a session, and `agents` opens a screen over sessions, so they are left out."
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
  - The subcommands were read from the help text of one version. None was run to see how its process shows.
  - Seen on macOS only. On Windows the name may carry an extension.
  - Whether an interactive session also starts an app-server child on its own tty is open. An earlier run that was not recorded showed one; the recorded run did not.
---
