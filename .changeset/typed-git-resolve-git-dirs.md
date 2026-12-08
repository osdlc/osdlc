---
"@osdlc/typed-git": minor
---

`resolveGitDirs(dir, { fs, invalid })` finds a checkout's git directory and common directory by reading files, with no git process: `<dir>/.git` as a folder, or a `.git` file's `gitdir:` line resolved against the file's folder, then the git directory's `commondir` and `gitdir` files. The answer says whether the checkout is a linked worktree, whether the record's back-pointer names this `.git`, and where the main checkout is; it is `null` when `dir` has no `.git`. A pruned record still gets its common directory, inferred from its path. `fs` takes the four reads it makes, for a caller with its own file access; `nodeGitDirsFs` is the default. Exported with the types `GitDirs`, `GitDirsFs` and `ResolveGitDirsOptions`, from the package entry and from `./client`.
