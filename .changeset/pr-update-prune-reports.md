---
"@osdlc/pr-update": minor
---

The JSON output of `update --apply`, and its `--report` file, now say what the pruning at the end of the run removed, left and could not remove, under `pruned`; it was only in the notes. `mirror prune --dry-run` now lists a locked worktree as one it cannot remove, as the real prune does. A locked run worktree whose folder is gone is reported by itself, not as a failure of its clone.
