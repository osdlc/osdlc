---
"@osdlc/pr-update": minor
---

Added: `update --jobs <n>` and `pr_update.jobs` update several repositories at once, and a host's event loop stays free while PRs are updated. `UpdateEnv.gitAsync` runs each PR's git steps asynchronously, and `runVerb`, a generator's `run` and, for `runUpdate`, `locate` may return a promise.

Changed: `RunVerb` and `Generator.run` now return a result or a promise of one, and `standalonePorts().runVerb` returns a promise. Code that calls them itself must await the result; code that supplies them needs no change.
