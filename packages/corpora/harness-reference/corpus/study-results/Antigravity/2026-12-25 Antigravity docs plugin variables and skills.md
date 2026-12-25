---
kind: docs
reportedIn:
  - "[Antigravity docs Build plugins antigravity.google](../../documents/antigravity.google/Antigravity%20docs%20Build%20plugins%20antigravity.google.md)"
harness: "[Antigravity](../../harnesses/Antigravity.md)"
observed: 2026-12-25
locator: Plugin variables; Skills; Portable hooks
contributions:
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: created
    date: 2026-12-25T00:00:00Z
---

- `${PLUGIN_ROOT}` is expanded in the `args`, `cwd` and custom `env` values of MCP server
  definitions, and exported to every plugin MCP server.
- Portable hooks (Agent Plugins 1.1.0) expand it in `args`, not in `command`.
- Hook commands run with the plugin root as their working directory, and are told to use relative paths
  such as `./scripts/policy.mjs`, not `${PLUGIN_ROOT}`.
- Skills are told to name their bundled scripts and docs by paths relative to the skill's folder.
- The page does not say whether the variable is expanded in SKILL.md.

Read through a fetch tool that summarises, so the wording may be paraphrased.
