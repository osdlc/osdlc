---
"@osdlc/typed-git": minor
---

`log` and `logLines` take `notRefSets`, which excludes whole sets of refs with git's selectors after the same `--not` as `notRefs`: `{ remotes: true }` is `git log <rev> --not --remotes`, the commits no remote-tracking ref has. `remotes`, `branches` and `tags` take `true` or a pattern (`--remotes=origin`), and `glob` takes a list of `--glob=` patterns. An empty pattern throws a `TypeError`. The `RefSets` type is exported.
