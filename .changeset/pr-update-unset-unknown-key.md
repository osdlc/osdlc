---
"@osdlc/pr-update": patch
---

Fixed: `pr-update config unset` removes a key that the schema does not know when the layer's file has it under `pr_update` or `code_host`. Such a key makes the whole config invalid, and it could only be removed by hand. When the config is invalid already, `unset` now writes the file and warns about what is still wrong, so a file with two unknown keys is repaired one key at a time. It used to refuse a change that left anything wrong.
