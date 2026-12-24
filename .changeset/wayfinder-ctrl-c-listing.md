---
"@osdlc/wayfinder": patch
---

Fixed: Ctrl-C during `way list` or `way query` no longer saves the partial listing it leaves. `--cached` then served that listing as the last one. An earlier listing stays.
