---
"@osdlc/code-host": patch
---

The Forgejo adapter reads each commit status's state from `status`, the field
Forgejo's `CommitStatus` sends. It read `state` before, which only the combined
answer around the list has, so every check on a real Forgejo read as pending:
a caller waiting for checks waited for ever, and a failing check never read as
failing. `getPr` now reads every page of the combined status, so a failing
status past the first 30 is no longer missed. The mapping fails closed:
`success`, `warning` and `skipped` pass, `failure` and `error` fail, and
anything else, an empty or unknown value included, is pending.
