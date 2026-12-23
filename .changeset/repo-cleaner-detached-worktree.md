---
"@osdlc/repo-cleaner": minor
"@osdlc/workstation-cleaner": patch
---

A clean worktree with a detached HEAD on the default branch, or on a branch of a fetched remote, is now `delete` once its HEAD has not moved for 7 days ("clean; detached at a commit on origin/main, and HEAD has not moved for 12 days"), not `review`. A younger one stays `review`, since `git worktree add ../x origin/main` makes one for work about to start; a detached one whose commits landed by a patch match, or all match by subject, now waits the 7 days too. `evidence.headMovedAt` gives the later of the newest time in its HEAD reflog and the time its `HEAD` file was written, and a note on the `delete` row names the ignored files that go with it. One whose HEAD no ref holds stays `review` with `abandon-unmerged`.

A worktree with a rebase, `git am`, bisect, merge, cherry-pick or revert in progress is no longer `delete`, on a branch or detached: it is `review` with `abandon-unmerged`, and `evidence.operations` names the operation. So is a detached worktree whose HEAD reflog alone holds commits (`evidence.reflogOnlyCommits`). Both hold for a worktree whose directory is gone too. A local branch that an unfinished rebase or bisect will come back to is `keep`; it could be `delete`, since git lists it as checked out nowhere.

A row planned as `review` no longer runs without a pick when it has become `delete` by the time the plan runs. A remove stops when a git operation was begun in the worktree since it was judged, or its detached HEAD moved; `RemovalReason` has the new codes `operation-in-progress` and `head-moved`, and workstation-cleaner explains both.
