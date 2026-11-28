---
"@osdlc/workstation-cleaner": patch
---

The `git`, `cargo` and `node` plugins now say what deleting their candidates costs. A `cargo` `target/` or `incremental` folder is `rebuild`, and a `node_modules` is `re-download`. A git worktree or branch with `abandon-unmerged` or `discard-changes` (work no remote holds) is `lost`, so the core holds it and protests it `discard-user-data`: picking one now takes `--allow discard-user-data` beside its own risk. Merged branches, clean worktrees whose work landed, and stale-record prunes lose nothing that is not in the repository or on the remote, and say no cost.

A git worktree's reason in `status` and `plan` reads as repo-cleaner now words it, such as `1 commit ahead of origin/main`.
