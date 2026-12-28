---
proposition:
  subject: "[Antigravity](../../harnesses/Antigravity.md)"
  predicate: skills/plugin-root-variable
  object:
    variable: ${PLUGIN_ROOT}
    substituted_in:
      - MCP server args
      - MCP server cwd
      - MCP server env values
      - args of portable hooks (Agent Plugins 1.1.0)
    also_env_var: PLUGIN_ROOT for plugin MCP servers, and for plugin hook commands since CLI 1.5.3
    hooks: hooks run with the plugin root as working directory, and the docs advise relative paths
    skills_substitution_note: the docs name no substitution in SKILL.md and tell skills to use paths relative to the skill folder
direction: supports
strength: moderate
hasEvidenceLines:
  - hasEvidenceItems:
      - "[2026-11-04 Antigravity Plugin root variable](../../study-results/Antigravity/2026-11-04%20Antigravity%20Plugin%20root%20variable.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: moderate
    description: docs observed 2026-11-04.
  - hasEvidenceItems:
      - "[2026-12-25 Antigravity docs plugin variables and skills](../../study-results/Antigravity/2026-12-25%20Antigravity%20docs%20plugin%20variables%20and%20skills.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: moderate
    description: docs observed 2026-12-25. The fields where the variable is replaced, and the advice to skills.
  - hasEvidenceItems:
      - "[2026-12-25 Antigravity hook environment variables](../../study-results/Antigravity/2026-12-25%20Antigravity%20hook%20environment%20variables.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: moderate
    description: changelog for CLI 1.5.3. Plugin hook commands get the variables in their environment.
reportedIn:
  - "[Antigravity docs Build plugins](../../documents/antigravity.google/Antigravity%20docs%20Build%20plugins.md)"
  - "[Antigravity docs Build plugins antigravity.google](../../documents/antigravity.google/Antigravity%20docs%20Build%20plugins%20antigravity.google.md)"
  - "[Antigravity CLI CHANGELOG at d7c413c](../../documents/Google/Antigravity%20CLI%20CHANGELOG%20at%20d7c413c.md)"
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
harness: "[Antigravity](../../harnesses/Antigravity.md)"
subject: "[Plugin root variable](../../subjects/skills/Plugin%20root%20variable.md)"
scope:
  since: null
  until: null
  platform: []
  model: null
status: current
open:
  - Does a run confirm that ${PLUGIN_ROOT} stays as written in a SKILL.md body? The docs list only MCP and hook fields, and there is no public source.
imported_from: fact:skills/plugin-root-variable@antigravity#scope-[null,null,null]
---

Imported from `facts/antigravity/skills/plugin-root-variable.md`.

Open questions:
- Does a run confirm that ${PLUGIN_ROOT} stays as written in a SKILL.md body? The docs list only MCP and
  hook fields, and there is no public source.

The docs point to no: they list where the variable is replaced, leave skill text out, and tell skill
authors to use paths relative to the skill's folder. That is silence, not a denial, so the question
stays open until a signed-in run of `agy` settles it.
