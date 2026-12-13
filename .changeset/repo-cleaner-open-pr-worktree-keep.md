---
"@osdlc/repo-cleaner": minor
---

A worktree whose branch has an open PR is `keep` (`open PR #N`) even when it has dirty files or commits ahead, where before one stray file made it `review`. Its risks are unchanged, so `clean` still removes it only when it is picked and `confirm-open-pr`, `discard-changes` and `abandon-unmerged` are allowed as they apply. Its notes name the dirty files and the commits ahead. A blocker still makes it `blocked`.
