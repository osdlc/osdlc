---
"@osdlc/typed-git": patch
---

`forceWithLeaseArg` (and so `push` with a lease) throws a `TypeError` for an empty `ref` or `expect`, as every other argument check does; it threw a plain `Error`. The `other` push rejection's hint no longer names the field by its TypeScript spelling: "Read the ref's raw reason and detail, and the remote lines on stderr."

The package's tests now run the typed-git conformance suite, `packages/conformance/typed-git/`, which the Rust crate runs too. `pnpm --filter @osdlc/typed-git conformance:write` writes its expected values.
