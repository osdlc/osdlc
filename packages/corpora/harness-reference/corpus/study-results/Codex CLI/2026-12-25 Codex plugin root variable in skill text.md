---
kind: run
specifiedBy: "[Plugin root variable in skill text](../../methods/Plugin%20root%20variable%20in%20skill%20text/Plugin%20root%20variable%20in%20skill%20text.md)"
harness: "[Codex CLI](../../harnesses/Codex%20CLI.md)"
version: 0.180.0
version_basis: exact
observed: 2026-12-25
locator: sh fixture/codex.sh codex
excerpt:
  exact: "ROOTVAR-1 ${PLUGIN_ROOT}/a.txt"
  prefix: ""
  suffix: ""
contributions:
  - contributor:
      name: harness-reference research
      agentType: software
    activityType: created
    date: 2026-12-25T00:00:00Z
---

Run on Linux with the npm package `@openai/codex` 0.180.0. In both plugin formats the skill text
reached the model with every variable as written. In the MCP args, `${PLUGIN_ROOT}` was replaced for
the Agent Plugins plugin and left as written for the plugin in Codex's own format.

```text
## version
codex-cli 0.180.0
## MCP args after loading
rootvar-native ["${PLUGIN_ROOT}/a.txt"]
rootvar-standard ["<tmp>/codex/plugins/cache/rootvar-market/rootvar-standard/0.1.0/a.txt"]
## skill text in the model request
<skill>
<name>rootvar-native:rootvar</name>
<path><tmp>/codex/plugins/cache/rootvar-market/rootvar-native/0.1.0/skills/rootvar/SKILL.md</path>
---
name: rootvar
description: Probe skill that names plugin variables. Use only when asked for by name.
---

ROOTVAR-1 ${PLUGIN_ROOT}/a.txt
ROOTVAR-2 ${CLAUDE_PLUGIN_ROOT}/b.txt
ROOTVAR-3 ${PLUGIN_DATA}/c.txt

</skill>
<skill>
<name>rootvar-standard:rootvar</name>
<path><tmp>/codex/plugins/cache/rootvar-market/rootvar-standard/0.1.0/skills/rootvar/SKILL.md</path>
---
name: rootvar
description: Probe skill that names plugin variables. Use only when asked for by name.
---

ROOTVAR-1 ${PLUGIN_ROOT}/a.txt
ROOTVAR-2 ${CLAUDE_PLUGIN_ROOT}/b.txt
ROOTVAR-3 ${PLUGIN_DATA}/c.txt

</skill>
```
