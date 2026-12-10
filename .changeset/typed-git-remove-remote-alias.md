---
"@osdlc/typed-git": minor
---

**Breaking:** `remote()` is removed from `Git` and `AsyncGit`, and from `git.soft`. It was a deprecated alias that returned every remote name. Use `remotes()`, which returns the same list. The backend request kind `remote` is renamed `remotes`, and so is its `GitResults` key; a `partialBackend` handler keyed `remote` must be keyed `remotes`.
