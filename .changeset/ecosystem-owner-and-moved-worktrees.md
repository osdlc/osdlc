---
"@osdlc/ecosystem": patch
---

Fixed: `defaultRoots` reads the owner in the caller's own repository. For a caller in a worktree of a bare store whose folder has no `.git` file, it used to read the `origin` of a repository around that folder, such as a dotfiles repository at the home directory, and could give the wrong root. It also counts a bare store as its folder when `core.bare` sits in the store's `config.worktree`, where `git sparse-checkout` moves it, and takes a `caller` that is a file, which threw.

Fixed: `CheckoutLocator` finds a bare store's worktree that was moved without `git worktree move`, when git lists no other on disk; the repository was left out. Under `safe.bareRepository=explicit` it picks the worktree on the store's HEAD branch, as documented, not the first by path.

Fixed: `writeRoots` throws `WriteConflictError` when the file changed since it was read into something that is not a YAML mapping. It threw the parse error.
