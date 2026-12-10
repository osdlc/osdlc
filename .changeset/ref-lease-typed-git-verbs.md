---
"@osdlc/ref-lease": patch
---

`buildLeaseCommit` writes its blobs and tree with typed-git's `hashObject` and `mktree`, and the local mirror of a ref moves with `updateRef`, so ref-lease runs no git argv of its own. The commits are the same. A file name that git would read as `.git` (`.GIT`, `git~1`) is now refused with a `TypeError` before anything is written, as other names that are not one path segment already were.
