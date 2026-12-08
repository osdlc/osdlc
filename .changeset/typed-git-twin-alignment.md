---
"@osdlc/typed-git": minor
---

The TypeScript clients and the Rust `typed-git` crate now behave the same.

- `commitOnly(paths, message, { author })` is new on `Git` and `AsyncGit`: it commits only `paths`, read literally (`GIT_LITERAL_PATHSPECS=1`), and returns the new sha. A HEAD that names no commit afterwards throws the classified git failure. `revertOnly` commits through it.
- `showAtRev` and `showAtRevChecked` run `show <rev>:<path> --`, so a work-tree path spelled like the object name (a folder `HEAD:docs`) no longer reads as absent. git then reports a missing path as `bad revision`.
- `checkout` ends the ref with `--`. A name that is no ref but matches a file now throws, where git restored that file from the index and exited 0. `cloneAtRef` and `refreshToRef` check out the same way.
- `mergeBase` runs under `LC_ALL=C` and throws on exit 1 with an `error:` or `fatal:` line, rather than answering `null`.
- Output a verb cannot read throws the git failure: a `diffTreeNumstat` count that is neither digits nor `-` (it was `NaN`), a `checkIgnoreVerbose` line that is not a number, `gitPaths` output with more or fewer paths than names, and a `statusReport` record with too few fields, an unknown `XY` code or a rename without its score or source (it was skipped). `parseStatusV2` now returns `null` for such output.
- `cloneAtRef` throws a `TypeError` for a ref that starts with `-` before anything is cloned. `cachedCheckout` throws the classified git failure, not a plain `Error`, for a checkout with no HEAD commit.
- `worktreeIsHealthy` answers `false` for a worktree whose HEAD cannot be read, rather than throwing.
- `worktreePrune` reads git's `Removing worktrees/<name>: <reason>` lines from stdout as well as stderr, stdout first: git 2.34 prints them on stdout, 2.35 and later on stderr. It used to read stderr only, so on git 2.34 it answered `[]`.
- `worktreePrune` takes `strict: true`: any non-blank line on either stream that is not git's `Removing worktrees/<name>: <reason>` throws the classified failure instead of being skipped, with the first such line in the failure's new `unreadable` field (`GitFailure::unreadable()` in Rust). The argv is unchanged. The Rust crate has the same option as `WorktreePruneOptions::strict(true)`.
- `RevSelection` takes `refSets`, starting points after `rev` and `range` and before the one `--not`, so `revListCount({ rev: 'HEAD', refSets: { branches: true }, notRefSets: { remotes: true } })` is `rev-list --count HEAD --branches --not --remotes --`. `log` takes it too. `revListCount` now needs `rev`, `range` or a `refSets` selector, and reads its count as digits only: output such as `1e3` used to be read as a number and now throws. The Rust crate matches with `RevSelection::ref_sets` / `LogOptions::ref_sets`.
- `diffNoIndex(a, b, { context, binary, findRenames, stat, numstat })` is new on `Git` and `AsyncGit`. It runs `git diff --no-index -- <a> <b>` between two files or directories, with the same pinned flags as `diffText`, and works with no repository at all. It returns `''` when the two are the same and the diff text when they differ (git's exit 1). A path git cannot read throws. The Rust crate has `Git::diff_no_index(a, b, &DiffNoIndexOptions)`.
