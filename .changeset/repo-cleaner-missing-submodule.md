---
"@osdlc/repo-cleaner": minor
---

A worktree's submodule whose directory is missing (` D <path>` in `git status`, with the index still at HEAD's commit) is no longer a dirty file. `evidence.missingSubmodules` lists it, a note says it is not checked out, and the remove is forced. Any other change to a gitlink is dirty as before.
