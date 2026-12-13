---
"@osdlc/repo-cleaner": minor
---

A worktree's submodule whose directory is missing (` D <path>` in `git status`, with the index still at HEAD's commit) is no longer a dirty file, at any depth. `evidence.missingSubmodules` lists it, a note says it is not checked out, the remove is forced, and an archive snapshot keeps the submodule as HEAD has it. Any other change to a gitlink is dirty as before.
