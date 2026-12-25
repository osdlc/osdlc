---
"@osdlc/agent-seat": minor
---

`listHarnessProcesses` takes `envKeys`, the names of environment variables to return for each process. Each `HarnessProcess` then has `env`, holding the ones it has, so a program that tags its sessions with variables of its own can find them again without a second `ps -E` scan. A variable the process does not have is absent, and `env` is empty when its environment could not be read. Without `envKeys` nothing changes.
