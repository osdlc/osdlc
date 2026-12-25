---
kind: run
specifiedBy: "[Running process](../../methods/Running%20process/Running%20process.md)"
harness: "[Grok Build](../../harnesses/Grok%20Build.md)"
version: 1.0.116
version_basis: exact
observed: 2026-12-25
locator: grok help
excerpt:
  exact: "agent        Run Grok without the interactive UI"
  prefix: ""
  suffix: ""
contributions:
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: created
    date: 2026-12-25T15:55:00Z
---

Run on Linux (x64) in a container. `grok agent --help` lists `stdio`, `headless`, `serve` and
`leader`: each runs a server for another client.

```text
Commands:
  agent        Run Grok without the interactive UI
  clone        Lazy-clone a git repository via grove (NFS on macOS, FUSE on Linux)
  completions  Generate shell completion scripts (bash, zsh, fish, powershell, ...)
  dashboard    Open the Agent Dashboard view at startup
  doctor       Check terminal, clipboard, color, and input support without starting Grok
  du           Show what the grok home (~/.grok) uses on disk [aliases: disk-usage]
  export       Export a session transcript as Markdown
  help         Print this message or the help of the given subcommand(s)
  inspect      Show the configuration Grok discovers for this directory
  leader       Manage running leader processes
  login        Sign in to Grok
  logout       Sign out and clear cached credentials
  mcp          Manage MCP server configurations
  memory       Manage cross-session memory
  models       List available models and exit
  plugin       Manage plugins and marketplace sources
  sessions     List, search, or restore sessions
  setup        Fetch and install managed configuration
  trace        Export or upload session trace data
  update       Check for updates or install a specific version
  usage        Print your plan's usage limit, or a session's persisted token and cost usage
  version      Print version information [aliases: v]
  worker       Run this machine as a Cursor private worker
  worktree     Manage git worktrees
  wrap         Run any command with local clipboard support
```
