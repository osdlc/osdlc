---
"@osdlc/command-seam": patch
---

An async run whose `signal` is already aborted reports `reason: 'abort'` when the spawn is refused too, such as for a missing working directory, a binary that `absolutePathOnly` does not find or, on Windows, one that does not exist. It reported `reason: 'spawn'`.
