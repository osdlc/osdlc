---
'@osdlc/workstation-cleaner': minor
---

Broken worktrees of one repository ticked together are pruned together: the first runs `git worktree prune`, and each other one it dropped is recorded as already gone. When the prune would drop a worktree that is not in the clean, it is still refused, and the explanation now says to tick all of them together.
