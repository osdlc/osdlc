---
"@osdlc/detect-harness": minor
"@osdlc/harness-knowledge": minor
"@osdlc/agent-seat": minor
---

Grok Build is a known harness, with the id `grok`. `detect()` returns a report for it, so a catalogue has seven, `harnessId` takes `grok-build`, and `listHarnessProcesses` lists its sessions. An exhaustive `switch` over `BuiltinHarnessId` needs a case for it.

Cursor's CLI and Grok Build can both be installed as `agent`. `harnessOfProgram` and `harnessOfProgramAsync` say which one the program at a path is, and `isSharedCommand` says that a name is shared like that. They run the program, as `<path> --help`. The process listings do that only with the new `allowExec` option, and otherwise leave out a process called `agent` that does not name Cursor's folder.
