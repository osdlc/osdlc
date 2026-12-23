---
"@osdlc/repo-cleaner": patch
"@osdlc/workstation-cleaner": patch
---

Three kinds of work that git does not show, or shows as something else, no longer go with a worktree without a grant for them.

- A repository in a directory that also holds tracked files (`git init` run in a tracked folder), or in the place of a tracked file, makes the row `blocked` as `nested-repository`.
- Files in the directory of a submodule that is not checked out make it `review` with `discard-changes`, and a repository there makes it `blocked`.
- A worktree whose directory was missing when it was judged is refused when the directory is there again.
- Every remove of a worktree's directory, forced or not, looks for nested repositories, hidden index flags and submodule work once more just before it runs.
