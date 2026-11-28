---
"@osdlc/repo-cleaner": minor
---

A worktree whose commits ahead could not be counted, because the base does not resolve (a remote never fetched, say) or its HEAD does not (its branch deleted), is no longer read as having none. `evidence.aheadUnknown` is set, the row carries `abandon-unmerged` and is held for review, and its reason names what did not resolve, such as `commits ahead of origin/main not known: origin/main does not resolve`.
