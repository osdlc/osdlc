# @osdlc/ref-lease

## [Unreleased]

## [0.4.5] - 2026-12-28

### Changed

- b03fd22: `fetchRef` and `fetchNamespace` retry a fetch that fails because another process has the file of the same object open. On Windows two fetches of one commit into one repository could collide there, and one failed with `unable to write file .git/objects/…: Permission denied`.

## [0.4.4] - 2026-12-25

### Changed

- 4c0f5f2: `fetchRef` and `fetchNamespace` retry when another process deletes a local ref during the fetch, as a pruning fetch does. They also read how git 2.51 and later word a lost race for a local ref (`fetching ref <ref> failed: …`), a held lock file included. Before, each of these was a `GitFailed` on the first attempt.
- Updated dependencies:
  - @osdlc/command-seam@0.16.3
  - @osdlc/typed-git@0.25.3

## [0.4.3] - 2026-12-23

### Fixed

- e8a7e28: when git fails to read a lease's payload, `fetchRef` now throws `GitFailed`, not `PayloadUnreadable` or `RefNotFound`, so `claim` and `updateWithRetry` no longer replace or delete a live lease after a failed read, and `refStore` no longer leaves such a record out.

  - A ref or namespace with a character git allows in no ref name throws a `TypeError`. `fetchRef(authority, 'refs/*')` used to overwrite local branches.
  - An all-zero sha is refused: as the new sha it throws a `TypeError` (`casReplace` used to delete the ref), and as the expected sha it is a `CasFailed` on an absent ref too.
  - The fetches bring no tags with them, so a tag on a lease commit is not copied, and a local tag that differs no longer fails a fetch from a remote set to fetch all tags.
  - `checkNamespaceConflict` ignores a trailing `/` on the namespace; it used to find no conflict then.
  - `canonicalJson` throws a `TypeError` for an array with a hole, which it wrote as invalid JSON, and no longer recurses without end on an object whose `toJSON` returns the object itself.
  - `onMirrorSkip` is not called when the local mirror is already where the write would have put it.
  - `GitFailed.exitCode` is `null` when git never exited, as documented; it was `1`.

## 0.4.2

### Patch Changes

- 0e9386e: `buildLeaseCommit` writes its blobs and tree with typed-git's `hashObject` and `mktree`, and the local mirror of a ref moves with `updateRef`, so ref-lease runs no git argv of its own. The commits are the same. A file name that git would read as `.git` (`.GIT`, `git~1`) is now refused with a `TypeError` before anything is written, as other names that are not one path segment already were.
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
  - @osdlc/typed-git@0.25.0

## 0.4.1

### Patch Changes

- Updated dependencies [fba8690]
  - @osdlc/typed-git@0.24.0

## 0.4.0

### Minor Changes

- 6bf2bfa: Every option object takes `runner`, a command-seam `CommandRunner` that starts each git call the operation makes, as typed-git's `Git` client takes one. A caller run from a git hook can pass `withoutRepositoryVars()` so an inherited `GIT_DIR` does not send git to the hook's repository. Without it, git runs as before. `gitOptionsOf` picks `cwd`, `env` and `runner` out of an options object, for a wrapper that passes them on, and an `undefined` option now means the same as a missing one.

## 0.3.9

### Patch Changes

- Updated dependencies [9c11a22]
- Updated dependencies [e4fd2d8]
- Updated dependencies [7d512a5]
- Updated dependencies [5561c33]
- Updated dependencies [bfb3e24]
- Updated dependencies [d232f10]
  - @osdlc/command-seam@0.16.0
  - @osdlc/typed-git@0.23.0

## 0.3.8

### Patch Changes

- Updated dependencies [ebdb5ad]
  - @osdlc/typed-git@0.22.0

## 0.3.7

### Patch Changes

- 611c792: The protocol's conformance cases move from `tests/conformance/*.json` to the shared suite `packages/conformance/ref-lease/suite.json`, and the new `ref-lease` Rust crate runs them too. No change to the package's behaviour or API.

## 0.3.6

### Patch Changes

- Updated dependencies [3f84b08]
  - @osdlc/typed-git@0.21.0

## 0.3.5

### Patch Changes

- a1651e3: README: the platform note says the tests run on Windows in the tier-2 workflow, which reports and never blocks.
- Updated dependencies [1ba6088]
  - @osdlc/typed-git@0.20.0

## 0.3.4

### Patch Changes

- Updated dependencies [6d37030]
- Updated dependencies [c8470d6]
- Updated dependencies [0ce8abc]
- Updated dependencies [9c0f5ae]
  - @osdlc/command-seam@0.15.1
  - @osdlc/typed-git@0.19.0

## 0.3.3

### Patch Changes

- Updated dependencies [b0ff1b3]
- Updated dependencies [cb56f16]
  - @osdlc/typed-git@0.18.0

## 0.3.2

### Patch Changes

- Updated dependencies [6236a97]
  - @osdlc/typed-git@0.17.0

## 0.3.1

### Patch Changes

- Updated dependencies [cde222c]
  - @osdlc/typed-git@0.16.0

## 0.3.0

### Minor Changes

- d015046: New helpers `claim`, `updateWithRetry` and `release`, the guide's recipes as tested functions. `claim` creates a lease, or takes over one that is not live (or is the caller's own); `updateWithRetry` does a read-modify-write that re-reads after a lost swap, up to a bound, and can create or delete; `release` deletes only if the ref still holds the caller's sha and reports whether it did. Also `refKey(prefix, key)`, a safe readable ref name for any string key, and `refStore`, a keyed JSON store with one ref per key (`load`, `get`, `entries`, `update`, `prune`). Every payload rule is a callback, so the payload stays the caller's.

## 0.2.6

### Patch Changes

- Updated dependencies [912296d]
  - @osdlc/typed-git@0.15.0

## 0.2.5

### Patch Changes

- Updated dependencies [e1a5941]
- Updated dependencies [cb8eafc]
  - @osdlc/command-seam@0.15.0
  - @osdlc/typed-git@0.14.0

## 0.2.4

### Patch Changes

- b8069c5: First public release. Compare-and-swap leases on git refs: create, replace and delete a ref at any
  git remote only if it still holds the sha you read, with the payload as canonical JSON in the ref's
  commit.
  
  **Added**
  
  - `casCreate`, `casReplace`, `casDelete`: the three compare-and-swap writes, through
    `git push --force-with-lease`.
  - `fetchRef` and `fetchNamespace`: read one lease, or every lease under a prefix.
  - `buildLeaseCommit`, with `DEFAULT_PAYLOAD_FILE`, `DEFAULT_IDENTITY` and `DETERMINISTIC_EPOCH`.
  - `checkNamespaceConflict`: fail early when a literal ref blocks the namespace.
  - `canonicalJson`: the payload encoding.
  - `RefLeaseError` and its subclasses `CasFailed`, `RefNotFound`, `NamespaceConflict`, `GitFailed`
    and `PayloadUnreadable`, each with a stable `kind`. A `GitFailed` keeps the underlying git failure
    as its `cause`.
  - `fetchRef` takes a `decode` function and returns the payload as its type; without one the
    payload is `unknown`. It takes `payloadFile` to read another blob.
  - `buildLeaseCommit` takes `payloadFile`, `files`, `identity` and `message`. The default identity
    is `ref-lease <ref-lease@local>`.
  - Every operation takes `cwd` and `env`; the writes take `onMirrorSkip`.
  - Works with `@osdlc/typed-git` 0.12 or 0.13.
  
  **Changed from the unpublished 0.2.3**
  
  - The payload is the caller's: it was typed for one application.
  - Every error takes one init object (`new CasFailed({ ref, expectedSha })`). A git failure that is
    not a lost race or a missing ref is a `GitFailed`, an unreadable payload a `PayloadUnreadable`;
    both were the base class.
  - `checkNamespaceConflict` takes the namespace as an argument and asks the authority on every call;
    it kept a per-process cache.
  - A write reports a local mirror it left alone through `onMirrorSkip`; it printed to stderr.
  - Pushes go through `@osdlc/typed-git`'s `push`, which reports each ref's rejection as a value, and
    pushes and fetches run git in the C locale. A lost race is recognised whatever language the
    user's git speaks; a translated git used to turn it into a git failure.
  - A replace whose new sha the ref already holds, from an expected sha it does not hold, is a lost
    race (`CasFailed`). git answers such a push "up to date" before it checks the lease, and it read
    as a success.
  - A fetch that collides with another process updating the same local ref (a held lock file, or the
    ref moved between read and write) retries; other local `cannot lock ref` failures fail at once.
  - Refs and namespaces under `refs/heads`, `refs/tags` or `refs/remotes`, or outside `refs/`, and
    abbreviated shas throw a `TypeError` before git runs. A fetch there would overwrite or prune the
    caller's own refs.
  - `canonicalJson` encodes a value with `toJSON` (a `Date`) as `JSON.stringify` does, and throws a
    `TypeError` for a `Map`, a `Set`, a class instance or a value that contains itself, which it
    wrote as `{}`.
  - `fetchNamespace` ignores a trailing `/` on the prefix and lists only refs under it, never a ref at
    the prefix itself.
  - `buildLeaseCommit` throws `TypeError` for a file name that is not one path segment, and
    `GitFailed` when git cannot write the objects.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.2.3] - 2026-10-26 (unpublished)

#### Changed

- Failure details follow the git client's new failure shape. No behaviour change.

### [0.2.2] - 2026-10-18 (unpublished)

#### Fixed

- A declined hook, a bad URL or another push failure that is not a lost race no longer raises a
  lost compare-and-swap.
- A race lost at the authority after the client-side check passed (the ref moved, was deleted or
  was created first) is recognised as a lost compare-and-swap.

### [0.2.1] - 2026-10-17 (unpublished)

#### Changed

- git runs through a new typed git client. No behaviour change.

### [0.2.0] - 2026-10-16 (unpublished)

#### Added

- `buildLeaseCommit` takes `extraParentShas`, for a commit that joins two histories.

#### Changed

- Breaking: a successful write also moves the local mirror of the ref, guarded so it never rewinds
  a newer local value, and reports to stderr when it leaves the mirror alone.
- Breaking: `canonicalJson` moved to its own module.
- A fetch that collides with another local process on a ref lock retries with a short backoff.

### [0.1.6] - 2026-10-14 (unpublished)

#### Fixed

- An error message falls back to the spawn error when git printed nothing to stderr.

### [0.1.5] - 2026-09-28 (unpublished)

#### Changed

- The guard's options type is no longer exported.

### [0.1.4] - 2026-09-01 (unpublished)

#### Changed

- git runs through a typed git client. The error for a commit with no payload file is reworded.

### [0.1.3] - 2026-08-26 (unpublished)

#### Fixed

- The fetches no longer write `FETCH_HEAD`.

### [0.1.2] - 2026-07-19 (unpublished)

#### Changed

- Internal changes only.

### [0.1.1] - 2026-07-19 (unpublished)

#### Changed

- git runs through an injectable command runner. No behaviour change.

### [0.1.0] - 2026-05-31 (unpublished)

#### Added

- The five ref operations, the lease commit builder, `canonicalJson`, the namespace guard and the
  error classes.
