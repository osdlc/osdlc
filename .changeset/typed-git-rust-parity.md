---
"@osdlc/typed-git": minor
---

What the Rust `typed-git` crate does, the TypeScript clients now do too.

- New verbs on `Git` and `AsyncGit`: `revert(rev, { noCommit, mainline })`, `revertAbort()`, `revertQuit()`, `restore(paths, { source, staged, worktree })`, `commitPaths(rev)` (every path a commit changed, built on `diff-tree -z` so a name that starts or ends with a space is kept whole), `shortSha(rev, { length })`, `logOneline(opts)` and `fileBytesAt(rev, path)` (a file's stored bytes at a revision, or `null`).
- `commit` takes `author` (`--author=<author>`). `lsFiles` takes `withTree` (`--with-tree=<rev>`).
- Composed operations on both clients: `revertOnly(rev, message, { author })` reverts one commit and commits it, refusing when anything is staged; `upstreamOfHead()` and `pushUpstream()` push HEAD to its upstream with `GIT_TERMINAL_PROMPT=0`; `cloneAtRef`, `refreshToRef` and `cachedCheckout` keep a cache clone at a branch, tag or sha; `worktreeCreate(base, branch, id)`, `worktreeIsHealthy(path)` and `worktreeDiscard(path)` manage worktrees under a base folder.
- `gitInstall()` gives the path and version of the `git` the default runner spawns, or `null` when there is none.
- New exported types: `CachedCheckout`, `GitInstall`, `GitInstallOptions`, `LogOnelineOptions`, `RestoreOptions`, `RevertOptions`, `ShortShaOptions`, `Upstream`.
