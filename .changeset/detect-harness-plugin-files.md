---
"@osdlc/detect-harness": patch
---

Fixed: a plugin's hooks and MCP servers follow Claude Code's rules for the files that `plugin.json` names.

- A `plugin.json` that names its own `hooks/hooks.json` or `.mcp.json` no longer lists them twice.
- A hook or server from a file that `plugin.json` names has that file as its `source`, not `plugin.json`, and the file is in `sources`. A malformed one is a warning.
- Of one plugin's same-named servers, only the one declared last is `active`. `readPlugin` and `readPluginControlPlane` keep the same one: a server in `plugin.json` now wins over one in `.mcp.json`.
- `readPlugin` and `readPluginControlPlane` read a plugin's `.mcp.json` that leaves out the `mcpServers` wrapper, as `detect()` did. In both, a `.mcp.json` that is a link out of the plugin needs the wrapper, so the top-level keys of an unrelated JSON file are not listed as servers.

Also fixed:

- In project mode, a rules file whose link leads out of the project is no longer in `instructions`.
- An `argument-hint` that continues on the indented lines right below no longer makes the block's other keys disappear, and one that is only a comment gives `null`.
- In front matter that is not valid YAML, a quoted value followed by a comment loses its quotes.
