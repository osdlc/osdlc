---
"@osdlc/repo-cleaner": minor
---

A worktree whose branch has an open PR is `keep` even when it has dirty files or commits ahead, where before one stray file made it `review`. Its reason says what it holds (`open PR #7; holds 1 dirty file`), and `status` shows such a row without `--all-rows`. Its risks are unchanged, so `clean` still removes it only when it is picked and `confirm-open-pr`, `discard-changes` and `abandon-unmerged` are allowed as they apply. A blocker still makes it `blocked`. A worktree that holds work, kept or under review, now has notes that name its dirty files and the commits not yet landed. A renamed file is named by its new path, and a path git quotes is unquoted.
