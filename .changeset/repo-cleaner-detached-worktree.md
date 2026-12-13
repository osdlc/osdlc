---
"@osdlc/repo-cleaner": minor
---

A clean worktree with a detached HEAD on the default branch is now `delete` ("clean; detached at a commit on origin/main"), not `review`. One whose HEAD only another remote branch holds is `delete` once the sweep fetched that remote, and `evidence.recoverableFrom` names the branch. A detached HEAD needs no sign of branch use: it has no branch to start work on. One no ref holds stays `review` with `abandon-unmerged`.
