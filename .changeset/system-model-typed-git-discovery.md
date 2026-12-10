---
"@osdlc/system-model": minor
---

File discovery in git mode asks git through `@osdlc/typed-git`, a new dependency of the Node detection side (the browser-safe entries still import none). It runs the same `rev-parse --is-inside-work-tree` and `ls-files`, with `core.fsmonitor` still off. A failed `ls-files` now rejects with typed-git's `FailureError` (`git ls-files: <git's message>`, the failure on `.failure`) in place of a bare `CommandFailed`. `engines.node` narrows to typed-git's `^22.22.2 || ^24.15.0 || >=26.0.0`.
