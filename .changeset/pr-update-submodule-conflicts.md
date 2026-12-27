---
'@osdlc/pr-update': patch
---

Fixed: a `repair` on a PR that touches a submodule no longer ends the run with `EISDIR`.

- A conflict in a submodule is never given to `repair`, even beside other conflicts. The PR is reported as a `conflict` that names the two commits and says it has to be settled by hand. Its branch stays as it was, and the run goes on with the next PR.
- A PR whose base moved a submodule with no conflict can be repaired, and keeps the commit the base picked.
- A repair that changes the commit a submodule is at, or adds a repository to the worktree, is rejected, and nothing is pushed. The prompt of the built-in agents says so.
