---
id: T-07
type: task
state: done
created: 2026-11-28
---

# T-07: Share a conformance fixture with the TypeScript twin

## Goal

The Rust crate and `@osdlc/cli-tool` agree on the cases that define the format.

## Today

`packages/conformance/families.json` has no `cli-tool` family. The failure table, `safe` and the
error document are checked only by each twin's own tests, and the TypeScript package has features
this crate has not caught up with.

## Approach

Add a family with the TypeScript package as reference covering the failure table, `safe` and the
error document, read by a test in `tests/`. List the TypeScript-only features in the README as
catching up.

## Acceptance criteria

- [x] `pnpm run check:conformance` covers the family; the README lists the gaps.

## Done

The suite is in [`packages/conformance/cli-tool/`](../../../../../conformance/cli-tool/README.md).
What it found and fixed is in the [CHANGELOG](../../../CHANGELOG.md)'s 0.25.0 entry.
