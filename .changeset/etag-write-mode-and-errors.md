---
"@osdlc/etag-write": patch
---

Fixed: `mode` with the setuid or setgid bit now takes effect on a file with content; the write used to clear the bit unless it ran as root. When a write fails and its temp file cannot be removed either, `atomicWrite` and `atomicWriteAsync` now throw the error that failed the write, not the one from the removal.
