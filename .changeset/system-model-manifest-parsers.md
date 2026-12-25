---
"@osdlc/system-model": minor
---

Added: `parseCargo` from `@osdlc/system-model/rust` and `parsePackageJson` from `@osdlc/system-model/node`, for a tool that has a manifest's text and no checkout. `CargoFact` has `workspaceDeps`, every entry of `[workspace.dependencies]` with the key members inherit it by. `deps` is unchanged. All three are experimental.
