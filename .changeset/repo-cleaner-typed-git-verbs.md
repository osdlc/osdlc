---
"@osdlc/repo-cleaner": patch
---

More of repo-cleaner's git commands go through typed `@osdlc/typed-git` calls: the mirror cache's `clone --no-checkout`, the lock a prune step takes on the worktrees it must keep, the common directory a prune dry run is read against, and the reflog reads that count a submodule's stashes and tell a worked-on branch from a fresh one. So do the prune dry run, through `worktreePrune({ dryRun: true, strict: true })`, and the count of unpushed commits, through `revListCount` with `--branches` as a ref set. What they report is unchanged, with one exception: a `Removing worktrees/…` line on stdout, where git 2.34 and later never print one, now refuses the prune as a line not understood (`prune-unreadable`), as any other unexpected line does.
