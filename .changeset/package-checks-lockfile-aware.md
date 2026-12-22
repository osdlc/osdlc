---
"@osdlc/package-checks": minor
---

Changed: on a pull request, `package-checks affected` no longer picks every package for any `pnpm-lock.yaml` change. It compares the lockfile at the two revisions and picks the packages whose resolved dependencies changed, plus their dependents. It still picks every package when the change reaches the root project or a workspace-wide setting, or when either lockfile cannot be read. To keep the old behaviour, add `^pnpm-lock\\.yaml$` to `shared`.

Added: `changedImporters` and `lockfileChange`, the comparison as functions, and the `importers` option of `pick`. Without that option `pick` treats a changed lockfile as before.
