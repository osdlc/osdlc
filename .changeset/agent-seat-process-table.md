---
'@osdlc/agent-seat': patch
---

`listHarnessProcesses` reads the process table through `@osdlc/process-table`.

The reader that was inside this package is now that package, a new dependency, and `ListHarnessProcessesOptions` extends its `ProcessTableOptions`, which adds `timeoutMs`. What `listHarnessProcesses` returns is the same, with two changes on Linux, both matching macOS:

- A harness process that exits between the read of the table and the read of its details has `tty: null`. It used to keep the terminal the table showed.
- A pid that went to another program between the two reads is not read as the harness: its arguments, environment and start time are left out.

A test that fakes `/proc` through `readText` must serve `/proc/<pid>/stat` for each process that is still there; without it the process reads as gone.
