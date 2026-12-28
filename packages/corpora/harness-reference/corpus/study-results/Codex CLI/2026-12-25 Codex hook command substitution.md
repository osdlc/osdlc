---
kind: source
reportedIn:
  - "[Codex source hooks discovery.rs at rust-v0.180.0](../../documents/github.com/Codex%20source%20hooks%20discovery.rs%20at%20rust-v0.180.0.md)"
harness: "[Codex CLI](../../harnesses/Codex%20CLI.md)"
version: 0.180.0
version_basis: exact
observed: 2026-12-25
locator: "#L779-L781"
excerpt:
  exact: let command = source.env.iter().fold(command, |command, (key, value)| { command.replace(&format!("${{{key}}}"), value) });
  prefix: "LT_HOOK_OUTPUT_TOKEN_LIMIT), }; "
  suffix: " NormalizedHandler { config, kin"
contributions:
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: created
    date: 2026-12-25T00:00:00Z
---

> let command = source.env.iter().fold(command, |command, (key, value)| { command.replace(&format!("${{{key}}}"), value) });
