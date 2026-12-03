---
"@osdlc/ref-lease": minor
---

Every option object takes `runner`, a command-seam `CommandRunner` that starts each git call the operation makes, as typed-git's `Git` client takes one. A caller run from a git hook can pass `withoutRepositoryVars()` so an inherited `GIT_DIR` does not send git to the hook's repository. Without it, git runs as before. `gitOptionsOf` picks `cwd`, `env` and `runner` out of an options object, for a wrapper that passes them on, and an `undefined` option now means the same as a missing one.
