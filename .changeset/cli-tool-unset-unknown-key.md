---
"@osdlc/cli-tool": patch
---

Changed: `ConfigStore.unset` also receives a key that the store's `resolveKey` does not know. Remove it when the file has it, answer `removed: false` when it does not, or throw `ConfigUsageError` for one the store cannot remove. For a store with `resolveKey`, the MCP and HTTP adapters refuse an `unset` of such a key.
