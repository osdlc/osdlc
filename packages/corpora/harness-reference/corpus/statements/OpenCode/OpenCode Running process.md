---
proposition:
  subject: "[OpenCode](../../harnesses/OpenCode.md)"
  predicate: cli/process
  object:
    names:
      - opencode
    helper_args:
      - completion
      - acp
      - mcp
      - debug
      - providers
      - auth
      - agent
      - upgrade
      - uninstall
      - serve
      - web
      - models
      - stats
      - export
      - import
      - github
      - session
      - plugin
      - plug
      - db
direction: supports
strength: strong
hasEvidenceLines:
  - hasEvidenceItems:
      - "[2026-12-06 OpenCode running process](../../study-results/OpenCode/2026-12-06%20OpenCode%20running%20process.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: "`ps` showed one process on the pane's tty, with `opencode` as both its arguments and its `comm`."
  - hasEvidenceItems:
      - "[2026-12-06 OpenCode subcommands help](../../study-results/OpenCode/2026-12-06%20OpenCode%20subcommands%20help.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: moderate
    description: "`opencode --help` lists them as subcommands that manage, inspect or serve. The default, `attach`, `run` and `pr` open a session, so they are left out."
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
  - The subcommands were read from the help text of one version. None was run to see how its process shows.
  - Seen on macOS only. On Windows the name may carry an extension.
---
