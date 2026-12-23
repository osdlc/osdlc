---
"@osdlc/repo-cleaner": patch
---

`clean --archive` with `discard-archived` no longer deletes files, staged changes or submodule work that came into a worktree after it was archived.

- A file saved while the size of the worktree is measured, right before the remove, stops the remove. The size is measured first now, and every check comes after it.
- So does a change that was staged and then undone in the file, and a new file that the archive leaves out, such as `.env`.
- So does a file, a stash, or a commit on HEAD or a local branch in a submodule, unless its risk was allowed by name. The archive holds nothing of submodules.
