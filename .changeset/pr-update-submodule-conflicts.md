---
'@osdlc/pr-update': patch
---

Fixed: a `repair` on a PR that touches a submodule no longer ends the run with `EISDIR`.

- A conflict in a submodule is never given to `repair`, even beside other conflicts, nor to a resolver, `lockfile_install` or generator whose paths cover it. Such a rule used to push the PR's own commit without a word. The PR is reported as a `conflict` that names the two commits and says it has to be settled by hand. Its branch stays as it was, and the run goes on with the next PR. With `on_rebase_conflict: handoff`, the session is told to leave the rebase at a later stop that has one.
- A PR whose base moved a submodule with no conflict can be repaired, and keeps the commit the base picked.
- A repair that changes the commit a submodule is at, or adds a repository to the worktree, is rejected, and nothing is pushed. It may check a submodule out at its pinned commit. The prompt of the built-in agents says so.
- A submodule that the base removed, or replaced with a folder, is no longer committed to the PR again when a conflict beside it is resolved.
- A submodule that will not check out ends the PR before `repair` is called, not after it.
- With `submodules: off`, a submodule checkout that a repair or a `verify` verb left behind no longer moves the pointer the update commits.
