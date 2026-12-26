---
methodType: probe
harnesses:
  - "[Codex CLI](../../harnesses/Codex%20CLI.md)"
subjects:
  - "[Plugin root variable](../../subjects/skills/Plugin%20root%20variable.md)"
commands:
  codex:
    - sh fixture/codex.sh codex
record:
  - The harness version.
  - The args of each plugin's MCP server after the harness loaded it.
  - The skill text in the request to the model, with each `${...}` variable as it was sent.
safety:
  - "`codex.sh` sets `CODEX_HOME` to an empty temp folder and removes it. It does not read or change the user's Codex config, sign-in or plugins."
  - "The model is a stand-in on 127.0.0.1 that answers `ok`. No account is used and no prompt leaves the machine. Codex may still try to reach its own telemetry host."
---

# Plugin root variable in skill text

Shows whether a harness replaces a plugin variable such as `${PLUGIN_ROOT}` in the body of a
plugin's `SKILL.md` before the model sees it. It reads the request the harness sends, so the answer
does not depend on what a model does with the text.

`fixture/market/` is a local marketplace with two plugins that hold the same skill:

- `rootvar-native` uses Codex's own format, `.codex-plugin/plugin.json` and `.mcp.json`.
- `rootvar-standard` uses the Agent Plugins format, `plugin.json` and `mcp.json`.

The skill's body names `${PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_ROOT}` and `${PLUGIN_DATA}`, one per line.
Each plugin also has one MCP server with `${PLUGIN_ROOT}` in its args. In the Agent Plugins format
the standard requires that one to be replaced, so it is the control: it shows that the harness knows
the variable.

`fixture/codex.sh <binary>` installs both plugins in a temp `CODEX_HOME`, prints the MCP args, asks
for each skill by name, and prints the skill text from the saved requests. `fixture/model.mjs` is the
stand-in for the model, and `fixture/report.mjs` prints the skill blocks.

It needs `node`, and the harness on `PATH` or named as the argument.
