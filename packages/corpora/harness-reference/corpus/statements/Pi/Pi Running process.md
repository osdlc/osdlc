---
proposition:
  subject: "[Pi](../../harnesses/Pi.md)"
  predicate: cli/process
  object:
    names:
      - pi
    helper_args:
      - install
      - remove
      - uninstall
      - update
      - list
      - config
      - auth
      - mcp
direction: supports
strength: strong
hasEvidenceLines:
  - hasEvidenceItems:
      - "[2026-12-06 Pi running process](../../study-results/Pi/2026-12-06%20Pi%20running%20process.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: "`ps` showed one process on the pane's tty, with `pi` as both its arguments and its `comm`."
  - hasEvidenceItems:
      - "[2026-12-06 Pi subcommands help](../../study-results/Pi/2026-12-06%20Pi%20subcommands%20help.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: moderate
    description: "`pi --help` lists them as subcommands that manage the installation."
contributions:
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: created
    date: 2026-12-06T06:10:00Z
harness: "[Pi](../../harnesses/Pi.md)"
subject: "[Running process](../../subjects/cli/Running%20process.md)"
scope:
  since: null
  until: null
  platform: []
  model: null
status: current
open:
  - "`pi` is a short name. Nothing on the command line tells this harness from another program called `pi`."
  - The subcommands were read from the help text of one version. None was run to see how its process shows.
  - Seen on macOS only. On Windows the name may carry an extension.
---
