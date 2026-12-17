---
"@osdlc/code-host": patch
---

The Forgejo adapter reads each commit status's state from `status`, the field
Forgejo's `CommitStatus` sends. It read `state` before, which only the combined
answer around the list has, so every check on a real Forgejo read as pending:
a caller waiting for checks waited for ever, and a failing check never read as
failing. A status that has only `state` still reads, and one with neither reads
as pending.
