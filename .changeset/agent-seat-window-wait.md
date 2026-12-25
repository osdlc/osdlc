---
"@osdlc/agent-seat": minor
---

The `window` host can wait: with `wait` on the request, the launch holds until the command in the new window ends and returns its exit code, also when the person closes the window. At `timeoutMs` the command and what it started are stopped, `onDeadline` is called, and the launch returns `WAIT_TIMEOUT_EXIT`. When the process table cannot be read then, the launch throws and the command runs on. It works with any opener whose window runs a POSIX shell on this machine. `hostCanWait('window')` is now true. Before this the host ignored `wait` and returned at once, so a caller that passes one now blocks.
