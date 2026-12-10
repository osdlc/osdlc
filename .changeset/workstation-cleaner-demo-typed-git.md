---
"@osdlc/workstation-cleaner": patch
---

`pnpm run demo:home` builds its demo repositories through `@osdlc/typed-git` instead of running git by hand. The demo home it makes is the same: the same branches, worktrees, upstream settings and reflogs, and git still sees none of the caller's environment.
