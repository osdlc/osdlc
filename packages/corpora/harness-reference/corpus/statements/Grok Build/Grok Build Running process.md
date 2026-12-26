---
proposition:
  subject: "[Grok Build](../../harnesses/Grok%20Build.md)"
  predicate: cli/process
  object:
    names:
      - grok
    helper_args:
      - agent
      - clone
      - completions
      - doctor
      - du
      - disk-usage
      - export
      - help
      - inspect
      - leader
      - login
      - logout
      - mcp
      - memory
      - models
      - plugin
      - sessions
      - setup
      - trace
      - update
      - usage
      - version
      - v
      - worker
      - worktree
      - wrap
    note: A copy started under another name shows under that name, with nothing on the command line that says Grok.
direction: supports
strength: strong
hasEvidenceLines:
  - hasEvidenceItems:
      - "[2026-12-25 Grok Build running process](../../study-results/Grok%20Build/2026-12-25%20Grok%20Build%20running%20process.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: "`ps` showed one process on the pane's tty, with `grok` as both its arguments and its `comm`."
  - hasEvidenceItems:
      - "[2026-12-25 Grok Build running process as agent](../../study-results/Grok%20Build/2026-12-25%20Grok%20Build%20running%20process%20as%20agent.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: "The same binary called `agent` showed as `agent` alone."
  - hasEvidenceItems:
      - "[2026-12-25 Grok Build subcommands help](../../study-results/Grok%20Build/2026-12-25%20Grok%20Build%20subcommands%20help.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: moderate
    description: "`grok help` lists them as subcommands that manage, inspect, serve or wrap another command. `dashboard` opens the interactive screen, so it is left out."
contributions:
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: created
    date: 2026-12-25T15:55:00Z
harness: "[Grok Build](../../harnesses/Grok%20Build.md)"
subject: "[Running process](../../subjects/cli/Running%20process.md)"
scope:
  since: null
  until: null
  platform: []
  model: null
status: current
open:
  - The subcommands were read from the help text of one version. None was run to see how its process shows.
  - Seen on Linux only, with the binary from the npm package. The other installers were not run.
---
