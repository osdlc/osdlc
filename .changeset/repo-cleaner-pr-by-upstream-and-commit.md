---
"@osdlc/repo-cleaner": minor
---

A local branch or worktree finds its pull request by its own name, then by its upstream's name (`origin/feature/x` → `feature/x`, also when the remote branch is gone), then by its tip commit (`gh api repos/<owner>/<name>/commits/<sha>/pulls`, or GitLab's `projects/<path>/repository/commits/<sha>/merge_requests`). `evidence.pr.foundBy` says which (`name`, `upstream`, `commit`), and a row found by upstream or commit has a note saying so. Fork PRs are never used. The commit lookup is made only for a row that would otherwise be `review`, for at most 50 commits per repository; the repository has a note for the rows past that cap, and for lookups that failed. `PrProvider` has an optional `prsForCommit`.
