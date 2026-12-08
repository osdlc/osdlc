---
"@osdlc/repo-cleaner": patch
---

More of repo-cleaner's git commands go through typed `@osdlc/typed-git` calls: the mirror cache's `clone --no-checkout`, the lock a prune step takes on the worktrees it must keep, the common directory a prune dry run is read against, and the reflog reads that count a submodule's stashes and tell a worked-on branch from a fresh one. So do the prune dry run, through `worktreePrune({ dryRun: true, strict: true })`, and the count of unpushed commits, through `revListCount` with `--branches` as a ref set. What they report is unchanged. The dry run reads git's `Removing worktrees/…` lines from stdout as well as stderr, since git 2.34 prints them on stdout and 2.35 and later on stderr; any other non-blank line on either stream refuses the prune as a line not understood (`prune-unreadable`), and `PruneListUnreadable` names the first such line as typed-git's failure reports it.
