---
"@osdlc/ecosystem": minor
---

`CheckoutLocator` finds a repository kept as a bare store with its worktrees beside it: `proj/.git` a file pointing at `proj/.bare` (or a bare `proj/.git` folder), and each branch a worktree inside `proj`. The walk stops at `proj` as before; when git says its `.git` is a bare repository, the locator reads the repository's worktrees from `git worktree list`. The store has no main checkout, so its row is the worktree on the store's own HEAD branch, else its first worktree by path, either still on disk, with `origin` read and matched as for any checkout. A worktree of the store that the walk reaches itself gives the same row, so each store appears once. A `.git` file pointing at a missing or empty folder is still skipped.
