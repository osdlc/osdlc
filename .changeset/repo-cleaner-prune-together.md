---
"@osdlc/repo-cleaner": minor
---

`removeCandidate` takes `removingAlso`, the other worktrees of the repository the caller removes in the same run. A `git worktree prune` that would drop only those goes ahead, as `run` already allows; one that would drop any other worktree is still refused with `prune-drops-others`. A worktree such a prune already dropped completes as gone.
