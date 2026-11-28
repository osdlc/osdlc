---
"@osdlc/repo-cleaner": patch
---

The reason of a worktree that holds work leaves out counts of zero and says one and many properly: `1 commit ahead of origin/main` instead of `0 dirty file(s), 1 commit(s) ahead of origin/main`. Submodules with unpushed work read the same way: `submodule sub (1 stash) holds work no remote has`, `unpushed work in submodules a (…), b (…)`.
