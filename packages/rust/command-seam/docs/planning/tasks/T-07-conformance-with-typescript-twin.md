---
id: T-07
type: task
state: open
created: 2026-11-28
---

# T-07: Share a conformance fixture with the TypeScript twin

## Goal

The Rust crate and `@osdlc/command-seam` are checked against the same cases.

## Today

`packages/conformance/families.json` has no `command-seam` family, so quoting, failure kinds and
messages can differ between the twins unnoticed.

## Approach

Add a family with the TypeScript package as reference. Cover `shell_quote`, `shell_join`, failure
kinds and messages, `failure_text`, `first_line` and `signal_name`, and read it from a Rust test.

## Acceptance criteria

- [ ] `pnpm run check:conformance` covers the family and the Rust crate fails when a case changes.
