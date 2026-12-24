---
"@osdlc/cli-tool": patch
---

Added: `ConfigStore.unset` may answer with `key`, the key it removed as the store names it, for a store that adds a section to a key that `resolveKey` does not know. `config unset` prints it.
