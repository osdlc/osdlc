---
"@osdlc/typed-git": minor
---

A revision that is also a path name now works. Every verb that hands a revision to a git command that also takes paths ends the revisions with `--`, so a branch `next` beside a folder `next/` no longer fails with `ambiguous argument 'next': both revision and filename`. This covers `log`, `logLines`, `logSubject`, `diffNameOnly` and `diffStat` (after `rangeArgs`), `diffTree`, `diffTreeNumstat`, `aheadBehind` and `resetHard`, joining `diffNameStatus` and `diffText`, which already did. A token in `rangeArgs`, `rev` or `range` that names a path but no revision now throws (git's `bad revision`) instead of being read as a path; pass paths in `paths`.

`grep` takes `rev`: search the tree at that revision instead of the working tree (`git grep -e <pattern> <rev> -- [paths]`). Each hit is prefixed `<rev>:`, as git prints it.
