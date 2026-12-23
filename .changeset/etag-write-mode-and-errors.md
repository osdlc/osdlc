---
"@osdlc/etag-write": patch
---

Fixed: `mode` with the setuid bit, or the setgid bit on a group-executable file, now takes effect on a file with content; the write used to clear the bit unless it ran as root. Linux still drops setgid when the caller is neither root nor in the file's group. The temp file gets setuid, setgid and sticky only once its content is written, so a process that dies mid-write as root no longer leaves part of a file with setuid set. When a write fails and closing or removing its temp file then fails too, `atomicWrite` and `atomicWriteAsync` now throw the error that failed the write. A directory that fails to close after the rename no longer fails the write.
