---
"@osdlc/repo-cleaner": minor
---

A clean worktree with a detached HEAD on the default branch, or on a branch of a fetched remote, is now `delete` once its HEAD has not moved for 7 days ("clean; detached at a commit on origin/main, and HEAD has not moved for 12 days"), not `review`. A younger one stays `review`, since `git worktree add ../x origin/main` makes one for work about to start. `evidence.headMovedAt` gives the time of the newest entry in its HEAD reflog. One whose HEAD no ref holds stays `review` with `abandon-unmerged`.
