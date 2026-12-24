---
"@osdlc/cli-tool": patch
---

Fixed: `config get` of a key more than one level above the listed settings nests them, `{"b":{"c":1}}`. It used to give `{"b.c":1}`.
