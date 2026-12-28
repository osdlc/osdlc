---
kind: source
reportedIn:
  - "[Codex source ext skills host_prompt.rs at rust-v0.180.0](../../documents/github.com/Codex%20source%20ext%20skills%20host_prompt.rs%20at%20rust-v0.180.0.md)"
harness: "[Codex CLI](../../harnesses/Codex%20CLI.md)"
version: 0.180.0
version_basis: exact
observed: 2026-12-25
locator: "#L82-L100"
excerpt:
  exact: Ok(contents) => { let (contents, truncated) = if self.outcome().is_agent_plugin_skill(skill) { truncate_main_prompt_contents(&contents) } else { (contents, false) };
  prefix: "_text(skill, accessors).await { "
  suffix: " if truncated { prompts.warnings"
contributions:
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: created
    date: 2026-12-25T00:00:00Z
---

> Ok(contents) => { let (contents, truncated) = if self.outcome().is_agent_plugin_skill(skill) { truncate_main_prompt_contents(&contents) } else { (contents, false) };
