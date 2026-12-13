---
"@osdlc/repo-cleaner": patch
---

A local branch's `uniqueCommits` is counted against the ref the row is judged against (`landedAgainst`, such as `origin/main`), not the local default branch. A clone with `origin/main` and no local `main` is swept instead of failing as a whole repository, and a stale local `main` no longer inflates the count. When that ref is missing (a remote never fetched), the count is made against the local default branch, as before, and the row says so: `evidence.uniqueCommitsAgainst` names that branch, and a note says the count may be off. With neither ref, `uniqueCommits` is null, as on remote branch rows, and the row is still judged.
