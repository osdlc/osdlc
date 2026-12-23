---
"@osdlc/ref-lease": patch
---

Fixed: when git fails to read a lease's payload, `fetchRef` now throws `GitFailed`, not `PayloadUnreadable` or `RefNotFound`, so `claim` and `updateWithRetry` no longer replace or delete a live lease after a failed read, and `refStore` no longer leaves such a record out.

- A ref or namespace with a character git allows in no ref name throws a `TypeError`. `fetchRef(authority, 'refs/*')` used to overwrite local branches.
- An all-zero sha is refused: as the new sha it throws a `TypeError` (`casReplace` used to delete the ref), and as the expected sha it is a `CasFailed` on an absent ref too.
- The fetches bring no tags with them, so a tag on a lease commit is not copied, and a local tag that differs no longer fails a fetch from a remote set to fetch all tags.
- `checkNamespaceConflict` ignores a trailing `/` on the namespace; it used to find no conflict then.
- `canonicalJson` throws a `TypeError` for an array with a hole, which it wrote as invalid JSON, and no longer recurses without end on an object whose `toJSON` returns the object itself.
- `onMirrorSkip` is not called when the local mirror is already where the write would have put it.
- `GitFailed.exitCode` is `null` when git never exited, as documented; it was `1`.
