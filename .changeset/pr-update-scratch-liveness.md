---
"@osdlc/pr-update": patch
---

Fixed: a run's cleanup of a killed run's scratch worktree judged the killed run by its pid alone,
so when another process had since taken that pid, the worktree stayed until a prune removed it.
It now reads when the process with that pid started, as prune does, and removes the worktree when
that process started after the killed run began.
