---
'@osdlc/pr-update': minor
---

`update` over a whole repository now updates each stack in one run, parent first, without `--restack`. A run that names PRs with `--pr` or `--branch` still updates only those; `--restack` or `pr_update.restack: true` adds their stack ancestors, as before. `--no-restack` or `pr_update.restack: false` keeps one level per run. `pr_update.restack` has no default value any more: a host that reads it gets `undefined` when it is not set.
