---
"@osdlc/workstation-cleaner": minor
---

The `git`, `cargo` and `node` plugins now say what deleting their candidates costs. A `cargo` `target/` or `incremental` folder is `rebuild`, and a `node_modules` is `re-download`. A git worktree with `abandon-unmerged` or `discard-changes`, and a local or remote branch with `abandon-unmerged` whose tip no other local or remote-tracking branch holds, is `lost`, so the core holds it. No cost on a git row means no risk the sweep checks applies; it does not cover ignored files, which a worktree's remove also deletes.

An objection may say `coversLoss: true`: its plugin protests by name what deleting a `lost` candidate loses, and the core then adds no `discard-user-data` protest. Git's `abandon-unmerged` and `discard-changes` protests say so, so picking such a row takes only that allow, as before. `clean --plan` words a protest the plan did not allow as `needs --allow <code> when the plan is made`, since `--plan` takes no `--allow`.

A git worktree's reason in `status` and `plan` reads as repo-cleaner now words it, such as `1 commit ahead of origin/main`.
