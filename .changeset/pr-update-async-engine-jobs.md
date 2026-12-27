---
"@osdlc/pr-update": minor
---

Added: `update --jobs <n>` and `pr_update.jobs` update several repositories at once, and a host's event loop stays free while PRs are updated. `UpdateEnv.gitAsync` runs each PR's git steps asynchronously, and `runVerb`, a generator's `run` and, for `runUpdate`, `locate` may return a promise.

**Breaking:** `RunVerb` and `Generator.run` now return a result or a promise of one, and `standalonePorts().runVerb` returns a promise. Code that calls them itself must await the result; code that supplies them needs no change. `UpdateEnv` no longer extends `SurveyEnv`, because its `locate` may return a promise: type an environment passed to both `runSurvey` and `runUpdate` as `UpdateEnv & SurveyEnv`. `PrUpdateConfig` has a new required key, `jobs`: build the config with the schema, which defaults it to 1. After a signal kills a repair agent, `update` now exits once it has cleaned up, or after 5 seconds, not always after half a second.
