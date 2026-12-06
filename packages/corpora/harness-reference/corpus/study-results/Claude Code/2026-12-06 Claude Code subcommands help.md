---
kind: help-text
version: 2.1.314
version_basis: exact
locator: claude --help
harness: "[Claude Code](../../harnesses/Claude%20Code.md)"
observed: 2026-12-06
excerpt:
  exact: mcp Configure and manage MCP servers
  prefix: "terminal output "
  suffix: " plugin|plugins"
contributions:
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: created
    date: 2026-12-06T09:30:00Z
---

> mcp Configure and manage MCP servers

The `Commands:` section of `claude --help` lists these subcommands: `agents`, `attach`, `auth`, `auto-mode`, `doctor`, `gateway`, `import`, `install`, `logs`, `mcp`, `plugin|plugins`, `purge`, `respawn`, `rm`, `setup-token`, `stop|kill`, `ultrareview`, `update|upgrade`. None of them opens a session of its own: `attach` shows a background session that has its own process, and the rest manage, inspect or serve. A session is started by `claude` with flags or a prompt.
