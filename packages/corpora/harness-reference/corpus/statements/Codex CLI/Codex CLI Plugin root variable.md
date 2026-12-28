---
proposition:
  subject: "[Codex CLI](../../harnesses/Codex%20CLI.md)"
  predicate: skills/plugin-root-variable
  object:
    variable: PLUGIN_ROOT
    resolves_to: installed plugin root
    also_set: CLAUDE_PLUGIN_ROOT and CLAUDE_PLUGIN_DATA for compatibility
    substituted_in:
      - hook command
      - MCP stdio args, env values and cwd, in Agent Plugins format plugins
    not_in: SKILL.md body, and MCP settings of plugins in Codex's own format
    skills_substitution_note: skill text reaches the model as written, with the absolute path of SKILL.md beside it
    documented_use: lifecycle hook commands, for example ${PLUGIN_ROOT}/hooks/session_start.py
direction: supports
strength: strong
hasEvidenceLines:
  - hasEvidenceItems:
      - "[2026-11-04 Codex CLI Plugin root variable](../../study-results/Codex%20CLI/2026-11-04%20Codex%20CLI%20Plugin%20root%20variable.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: moderate
    description: docs observed 2026-11-04.
  - hasEvidenceItems:
      - "[2026-12-25 Codex plugin root variable in skill text](../../study-results/Codex%20CLI/2026-12-25%20Codex%20plugin%20root%20variable%20in%20skill%20text.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: run on 0.180.0. Skill text unchanged in both plugin formats; MCP args replaced only in the Agent Plugins format.
  - hasEvidenceItems:
      - "[2026-12-25 Codex skill text sent as read](../../study-results/Codex%20CLI/2026-12-25%20Codex%20skill%20text%20sent%20as%20read.md)"
      - "[2026-12-25 Codex skill file read for the prompt](../../study-results/Codex%20CLI/2026-12-25%20Codex%20skill%20file%20read%20for%20the%20prompt.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: source at rust-v0.180.0. The file's contents go into the message with no replacement step.
  - hasEvidenceItems:
      - "[2026-12-25 Codex hook command substitution](../../study-results/Codex%20CLI/2026-12-25%20Codex%20hook%20command%20substitution.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: source at rust-v0.180.0. The variables are replaced in the hook command.
  - hasEvidenceItems:
      - "[2026-12-25 Codex Agent Plugins MCP substitution](../../study-results/Codex%20CLI/2026-12-25%20Codex%20Agent%20Plugins%20MCP%20substitution.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: source at rust-v0.180.0. The variables are replaced in the MCP settings of an Agent Plugins plugin.
reportedIn:
  - "[Codex docs build plugins](../../documents/developers.openai.com/Codex%20docs%20build%20plugins.md)"
  - "[Codex source ext skills fragments.rs at rust-v0.180.0](../../documents/github.com/Codex%20source%20ext%20skills%20fragments.rs%20at%20rust-v0.180.0.md)"
  - "[Codex source hooks discovery.rs at rust-v0.180.0](../../documents/github.com/Codex%20source%20hooks%20discovery.rs%20at%20rust-v0.180.0.md)"
  - "[Codex source agent_plugin_config.rs at rust-v0.180.0](../../documents/github.com/Codex%20source%20agent_plugin_config.rs%20at%20rust-v0.180.0.md)"
  - "[Codex source ext skills host_prompt.rs at rust-v0.180.0](../../documents/github.com/Codex%20source%20ext%20skills%20host_prompt.rs%20at%20rust-v0.180.0.md)"
contributions:
  - contributor:
      name: harness-reference import
      agentType: software
    activityType: created
    date: 2026-11-04T00:00:00Z
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: verified
    date: 2026-12-25T00:00:00Z
harness: "[Codex CLI](../../harnesses/Codex%20CLI.md)"
subject: "[Plugin root variable](../../subjects/skills/Plugin%20root%20variable.md)"
scope:
  since: null
  until: null
  platform: []
  model: null
status: current
imported_from: fact:skills/plugin-root-variable@codex#scope-[null,null,null]
---

Imported from `facts/codex/skills/plugin-root-variable.md`.

Codex 0.180.0 does not replace `${PLUGIN_ROOT}` in a SKILL.md body. The run shows the text arriving at
the model unchanged in both plugin formats, and the source puts the file's contents straight into the
message. Hook commands are different: Codex replaces the variable there and also sets it in the
environment. In MCP settings it depends on the format: replaced for an Agent Plugins plugin, left as
written for a plugin with `.codex-plugin/plugin.json`. The run covers a skill called by name. A skill
that the model picks by itself is read from its file, which Codex does not rewrite.

A skill for Codex should name its files by paths relative to its SKILL.md.
