---
"@osdlc/repo-cleaner": minor
---

`removeCandidate` takes `inRun`, the repository's other worktrees in the caller's run. A `git worktree prune` for the candidate keeps their records: each one the prune would drop is locked for it and unlocked after, so each goes only by its own removal. What the prune would drop is read from git itself (`git worktree prune --dry-run --verbose`, with `LC_ALL=C`, both streams), after the locks are taken, so a record `git worktree list` does not show, one whose `gitdir` file is missing, counts too. A prune that would drop any record outside `inRun` is refused with `prune-drops-others`; this also fixes a prune of a single worktree that could drop such a record. If that dry run does not list the candidate itself, or prints a line that cannot be read, the prune is refused with the new code `prune-unreadable`. A worktree no longer registered completes as gone.

The lock's reason names this process with a token, its pid and the time: only a lock that is still exactly as taken is taken off, a lock this process could not take off reads as stale to its next clean, and one a crashed process left reads as stale to a later process. `prunableWorktrees` is exported; it throws `PruneListUnreadable`, also exported, on a line it cannot read. A candidate an archive left out keeps its own reason code (such as `needs-allow`) rather than `not-archived`.
