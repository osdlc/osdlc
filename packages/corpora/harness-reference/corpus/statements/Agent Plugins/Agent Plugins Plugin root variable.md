---
proposition:
  subject: "[Agent Plugins](../../harnesses/Agent%20Plugins.md)"
  predicate: skills/plugin-root-variable
  object:
    variables:
      - PLUGIN_ROOT
      - PLUGIN_DATA
    plugin_root: absolute path of the filesystem-resolved plugin root
    substituted_in: MCP stdio args, env values and cwd; from 1.1.0 also hook handler args
    not_in: SKILL.md body, env keys, command, fixed component locations, http url
    skills_substitution_note: skill text is not a supported field, and clients MUST NOT perform any other placeholder expansion
    requirement: clients MUST expand in supported configuration fields
direction: supports
strength: strong
hasEvidenceLines:
  - hasEvidenceItems:
      - "[2026-11-04 Agent Plugins Plugin root variable](../../study-results/Agent%20Plugins/2026-11-04%20Agent%20Plugins%20Plugin%20root%20variable.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: moderate
    description: docs observed 2026-11-04.
  - hasEvidenceItems:
      - "[2026-11-09 spec plugin root expansion](../../study-results/Agent%20Plugins/2026-11-09%20spec%20plugin%20root%20expansion.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: source observed 2026-11-09.
  - hasEvidenceItems:
      - "[2026-12-25 spec 1.0.0 no other expansion](../../study-results/Agent%20Plugins/2026-12-25%20spec%201.0.0%20no%20other%20expansion.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: source at 1.0.0. No expansion outside the listed fields.
  - hasEvidenceItems:
      - "[2026-12-25 spec 1.1.0 no other expansion](../../study-results/Agent%20Plugins/2026-12-25%20spec%201.1.0%20no%20other%20expansion.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: source at 1.1.0. The same rule holds.
  - hasEvidenceItems:
      - "[2026-12-25 spec 1.1.0 expansion fields](../../study-results/Agent%20Plugins/2026-12-25%20spec%201.1.0%20expansion%20fields.md)"
    directionOfEvidenceProvided: supports
    strengthOfEvidenceProvided: strong
    description: source at 1.1.0. The list of fields, with hook handler args added.
  - hasEvidenceItems:
      - "[2026-12-25 spec 1.1.0 skills scope](../../study-results/Agent%20Plugins/2026-12-25%20spec%201.1.0%20skills%20scope.md)"
    directionOfEvidenceProvided: neutral
    description: source at 1.1.0. How clients show skills to the model is outside the standard.
reportedIn:
  - "[Agent Plugins Specification](../../documents/agent-plugins.org/Agent%20Plugins%20Specification.md)"
  - "[Agent Plugins Specification 1.0.0](../../documents/github.com/Agent%20Plugins%20Specification%201.0.0.md)"
  - "[Agent Plugins Specification 1.0.0 at 3d00b03](../../documents/github.com/Agent%20Plugins%20Specification%201.0.0%20at%203d00b03.md)"
  - "[Agent Plugins Specification 1.1.0](../../documents/github.com/Agent%20Plugins%20Specification%201.1.0.md)"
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
    date: 2026-11-09T12:00:00Z
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: verified
    date: 2026-12-25T00:00:00Z
harness: "[Agent Plugins](../../harnesses/Agent%20Plugins.md)"
subject: "[Plugin root variable](../../subjects/skills/Plugin%20root%20variable.md)"
scope:
  since: null
  until: null
  platform: []
  model: null
status: current
imported_from: fact:skills/plugin-root-variable@agent-plugins#scope-[null,null,null]
---

Imported from `facts/agent-plugins/skills/plugin-root-variable.md`.

The standard does not have `${PLUGIN_ROOT}` replaced in a SKILL.md body. Section 9.2 lists the fields
where it is replaced, and then forbids any other placeholder expansion, in 1.0.0 and in 1.1.0. Skill
text is not in the list. The section never names skills, and section 7.1 leaves how skills are shown
to the model to the client, so this is a reading of the general rule, not a sentence about SKILL.md.

Hooks came in 1.1.0. The variable is replaced in a hook handler's `args`, not in its `command`.
