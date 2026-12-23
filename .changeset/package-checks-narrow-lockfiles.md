---
"@osdlc/package-checks": minor
---

Added: `package-checks affected-crates` picks the Rust crates a pull request changed and the crates that depend on them, and prints `any`, `all`, `crates` and cargo's `packages` flags. The new settings `rustShared`, `rustTooling` and `rustReads` say which files check every crate and which files outside a crate its tests read. From code: `pickCrates`, `readCrates`, `crateOutputs`, `changedLockedCrates` and `changedWorkspaceDependencies`.

Changed: `affected` no longer checks every package when `pnpm-lock.yaml` changes. It compares the two lockfiles and picks the packages whose installed dependencies differ, and every package only when those of the root or of a package a `shared` pattern covers differ, or when the lockfiles cannot be compared, as when an entry is missing. `pick` takes them as `lockfileImporters`; `changedImporters` and `readLockfileImporters` compute them. `yaml` is a new dependency.
