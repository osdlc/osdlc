---
"@osdlc/detect-harness": patch
---

Fixed: the error of a malformed JSON or TOML file no longer quotes the file. The quoted text could hold an MCP secret, and it went into `sources` and `diagnostics` even without `includeValues`.

Also fixed:

- Skills, commands, hooks and other names are listed in the same order whatever the machine's locale. The order also decides which of two plugin skills with one name is kept.
- `readPlugin` reads a resource or document whose file name holds a backslash. It threw `ENOENT`.
- A field that a custom provider returns as `undefined` takes the empty value, as one it leaves out does.
- One integer past 2^53 in Codex's `config.toml` no longer makes the whole file an error.
- Front matter with an unknown YAML tag no longer prints a warning to stderr.
