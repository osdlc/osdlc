---
"@osdlc/typed-git": patch
---

`statusPorcelain()`, and so `isDirty()`, pass `--untracked-files=normal`, so a `status.showUntrackedFiles=no` in the user's config no longer hides untracked files. A check that found a worktree clean under that setting let `git worktree remove` delete files it never saw.
