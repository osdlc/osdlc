---
"@osdlc/repo-cleaner": patch
---

A local branch's `uniqueCommits` is counted against the ref the row is judged against (`landedAgainst`, such as `origin/main`), not the local default branch. A clone with `origin/main` and no local `main` is swept instead of failing as a whole repository, and a stale local `main` no longer inflates the count. A count that cannot be made leaves `uniqueCommits` null, as on remote branch rows, and the row is still judged.
