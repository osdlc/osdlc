---
id: T-08
type: task
state: done
created: 2026-11-28
---

# T-08: Record the name and API decisions as notes

## Goal

The crate's public decisions are written down.

## Today

There is no `docs/planning/decisions/`. Nothing records why the package is `osdlc-cli-tool` with
library name `cli_tool` (the name `cli-tool` belongs to another crate on crates.io), why it numbers
with its TypeScript twin, or the 0.22 API shape.

## Approach

Write three short notes in the shape of the notes under
`packages/rust/web-access/docs/planning/decisions/`.

## Acceptance criteria

- [x] The three notes exist.

## Done

- [D-01](../decisions/D-01-name.md): the package and library names.
- [D-02](../decisions/D-02-version-line-and-stability.md): numbering with the
  TypeScript twin, the stability tiers, and which types are
  `#[non_exhaustive]`.
- [D-03](../decisions/D-03-api-shape.md): the 0.24 API shape.
- `docs/planning/README.md` indexes the notes and tasks, as in `web-access`.
