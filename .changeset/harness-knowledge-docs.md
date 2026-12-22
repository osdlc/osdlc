---
'@osdlc/harness-knowledge': patch
---

Corrections to the README, CONTRIBUTING and TSDoc; the data and the behaviour are unchanged.

- The README says that `lookup` throws on a `version` the harness's versioning refuses, and accepts any version for a harness whose versioning is `unknown`. The README and the TSDoc of `lookup` no longer say that a value for one platform or model fits only a query that names it: a query that leaves it out can get that value too.
- The TSDoc of `slugFor` and `idFor` says that a slug with no short id, such as `gemini-cli`, gives `undefined`, that of `fact` says that it returns only objects and when it throws, and that of `configDirEnv` that `supported: false` gives `undefined` too.
- CONTRIBUTING's build command works in a fresh checkout.
