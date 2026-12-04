---
"@osdlc/repo-cleaner": minor
---

`removeCandidate` takes `inRun`, the repository's other worktrees in the caller's run. A `git worktree prune` for the candidate keeps their records: each one the prune would drop is locked for it (`git worktree lock`, with a reason naming this process) and unlocked after, so each goes only by its own removal. A prune that would drop a worktree not listed is still refused with `prune-drops-others`. A worktree no longer registered completes as gone. A lock left by a crash names a dead process, so a later run clears it as stale.
