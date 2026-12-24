---
"@osdlc/repo-cleaner": patch
"@osdlc/workstation-cleaner": patch
---

Fixed: One worktree that cannot be read no longer stops the sweep of its whole repository. It is `blocked`, and the other worktrees and branches are judged as usual.

- A worktree with a broken submodule is `blocked` with `submodule-unreadable`. Before, the repository failed with "This is not a git repository", and when the submodule's `.git` was an empty directory, the sweep hung.
- One with a damaged index, or a `.git` file that names a git dir that is gone, is `blocked` with the new blocker `worktree-unreadable`. `evidence.readError` says why, and `evidence.dirtyFiles` and `evidence.unpushedCommits` are absent.
- So is one whose directory you may not enter. Before, it was taken for a worktree that is gone, and its record was offered for a prune.
- So is one inside the main checkout whose `.git` is no repository. git reads the main checkout there, so it was judged by that one's files.
- `workstation-cleaner` explains the new blocker.
