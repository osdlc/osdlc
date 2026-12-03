---
"@osdlc/pr-update": patch
---

Fixed: a run's cleanup of a killed run's scratch worktree judged the killed run by its pid alone,
so when another process had since taken that pid, the worktree stayed until a prune removed it.
It now judges by prune's rule: the run is over when no process has the pid, or when the process
with it started more than 10 minutes after the time in the worktree's `<pid>.<time>` name. A
scratch worktree not named `<pid>.<time>` now stays, as prune leaves it.
