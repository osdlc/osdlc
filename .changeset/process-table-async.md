---
"@osdlc/process-table": minor
---

`readProcessTableAsync`: the process table, and each process's details, working folder and arguments, read without blocking the event loop while `ps` or `lsof` runs. It gives the same results as `readProcessTable`, takes `AsyncCommandRunner`s for `ps` and `lsof`, and an optional `signal` that stops the reads. New types: `AsyncProcessTable` and `AsyncProcessTableOptions`.
