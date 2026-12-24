---
"@osdlc/system-model": patch
---

Fixed in `walkManifests`, `buildDependencyGraph`, `applyContainment` and `buildSystemGraph`, in the Rust crate too. Detection reads the manifests, so its `PackageJsonFact` and `CargoFact` change as well:

- A `package.json` that starts with a byte-order mark is read. It was reported as malformed.
- A crate with `publish = { workspace = true }` is private when `[workspace.package]` says so. `CargoFact` has two new optional fields for it, `inheritsPublish` and `workspacePrivate`.
- A pnpm alias, `"bar": "workspace:foo@*"`, goes by the package it points at, `foo`, so its edge is no longer missing.
- `"foo": "npm:^1.2.3"`, a version range as Yarn allows it, goes by `foo`. It went by `^1.2.3`.
- A crate that still has `[project]`, the old name of `[package]`, has its name, version, description and `publish`.
- `main` or `types` ending in `.mts` or `.cts` marks a package as TypeScript.
- A package or a directory named `repo:root`, `external:node` or `external:rust` no longer shares an id with the node the containment tree adds.
