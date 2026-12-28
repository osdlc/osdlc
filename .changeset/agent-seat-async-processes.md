---
"@osdlc/agent-seat": minor
---

`listHarnessProcessesAsync` gives the listing of `listHarnessProcesses` without blocking the event loop while `ps` or `lsof` runs, for a program that lists on a timer. It takes a `signal` that stops the reads. The call then resolves to no processes with `complete: false`, and never rejects. Asking the `hosts` still blocks, since a host's `list` is synchronous.
