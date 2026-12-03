---
"@osdlc/pr-update": patch
---

Fixed: one repository whose run worktree cannot be made no longer ends the whole `update`
run. When the cleanup of a dead run's scratch worktree or `git worktree add` fails for a
repository (its base branch is not on the remote, say), each of that repository's PRs now
ends `failed` with `the run worktree could not be set up: <why>`, and the run goes on to the
next repository. Before, the error stopped the run, and every later repository was left
without a result. The failure says nothing about the PRs, so it is not recorded as a failed
attempt and does not hold them back on the next run. A managed clone's lock is let go at once. For a library host, `updateAll` returns
those results instead of throwing.
