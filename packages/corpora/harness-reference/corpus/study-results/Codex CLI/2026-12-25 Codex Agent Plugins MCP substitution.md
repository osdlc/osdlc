---
kind: source
reportedIn:
  - "[Codex source agent_plugin_config.rs at rust-v0.180.0](../../documents/github.com/Codex%20source%20agent_plugin_config.rs%20at%20rust-v0.180.0.md)"
harness: "[Codex CLI](../../harnesses/Codex%20CLI.md)"
version: 0.180.0
version_basis: exact
observed: 2026-12-25
locator: "#L210-L224"
excerpt:
  exact: "*arg = expand_agent_plugin_placeholders(arg, &root, &data_root);"
  prefix: ", )?); } for arg in &mut args { "
  suffix: " } for value in env.values_mut()"
contributions:
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: created
    date: 2026-12-25T00:00:00Z
---

> *arg = expand_agent_plugin_placeholders(arg, &root, &data_root);
