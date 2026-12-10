---
"@osdlc/detect-harness": minor
---

The Claude Code provider finds a linked worktree's main checkout with `@osdlc/typed-git`'s `resolveGitDirs`, a new dependency, still through the detection context's reads (so project mode's limits hold) and still without running git. The answer is the same: the main checkout when the `.git` file and its `commondir` name one, else none. `engines.node` narrows to typed-git's `^22.22.2 || ^24.15.0 || >=26.0.0`.
