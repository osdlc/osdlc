---
'@osdlc/agent-call': patch
---

Fixed: how MCP servers reach codex, and the usage text.

- A server whose name has anything but ASCII letters, digits, `-` and `_`, such as `my.docs`, is skipped and named in the `mcp.servers` note, which is `dropped` when no server is left. codex splits the name at each `.` and starts no server with such a name, so the call used to pass it a broken setting.
- A key of a table in a server's entry, such as an `env` name, is quoted when it has a dot, a space or another character that a bare TOML key cannot have. codex used to read the table as something else.
- `agent-call --help` says that SIGHUP, such as a closed terminal, also exits 130.
