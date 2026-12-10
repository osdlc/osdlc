---
"@osdlc/typed-git": minor
---

New verbs on `Git` and `AsyncGit`, each with its options:

- `hashObjectFile(path, { write, type, noFilters })` hashes a file from disk (`hash-object -- <path>`); `hashObject` takes `type` too. `objectFormat()` reads `sha1` or `sha256`, and `emptyTreeId(format)`, `EMPTY_TREE_SHA1` and `EMPTY_TREE_SHA256` give the empty tree's id with no git call.
- `configAdd(key, value, { scope })` (`--add`), `configGetRegexp(pattern, { scope })` (`--get-regexp -z`, as `{ key, value }` rows, `[]` when nothing matches) and `configUnsetAll(key, { scope })` (`--unset-all`, `false` when the key was not set).
- `worktreeLock(path, { reason })`.
- `worktreePrune({ dryRun, expire })` now returns the records it removed, or would remove with `dryRun`, as `{ name, reason }` rows. It used to return nothing.
- `revListCount({ rev, range, notRefs, notRefSets, paths })` and `reflog(ref, { maxCount })`, both ending their revisions with `--`.
- `log` takes `patch` and `context`: each commit's diff, with the flags `diffText` pins (`--src-prefix=a/`, `--dst-prefix=b/` and the rest) and no `GIT_DIFF_OPTS`.
- `checkoutIndex(paths, { all, prefix, force })`, `rmCached(paths, { recursive, ignoreUnmatch, quiet })`.
- `pull(remote, refspec, { ffOnly, noFf, rebase, autostash, quiet })`, always with `--no-edit`.
- `clone` takes `noCheckout`.
- `maintenanceRun({ tasks, auto, quiet })` and `submoduleSync({ recursive, quiet, paths })`.
- `mergeBaseIndependent(revs)` and `mergeBaseOctopus(revs)` (`null` when the revs share no ancestor).
- `remotesWithUrls()` reads `git remote -v` into `{ name, fetchUrls, pushUrls }` per remote.
- `diffNameOnly` takes `noRenames`.
- New exported types: `CheckoutIndexOptions`, `ConfigEntry`, `HashObjectFileOptions`, `MaintenanceRunOptions`, `ObjectFormat`, `ObjectType`, `PrunedWorktree`, `PullOptions`, `ReflogEntry`, `ReflogOptions`, `RemoteUrls`, `RmCachedOptions`, `SubmoduleSyncOptions`, `WorktreeLockOptions`, `WorktreePruneOptions`.
