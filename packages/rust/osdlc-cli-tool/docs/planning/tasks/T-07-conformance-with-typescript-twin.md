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

- `packages/conformance/cli-tool/` holds the suite, with sections for the
  failure table, `safe`, `safe_line`, `render_error`, `Failure::render` and
  the error document. `@osdlc/cli-tool` writes its expected values, and
  `tests/conformance.rs` runs every case.
- The suite found disagreements, fixed on the side that was wrong. In this
  crate, `safe` now removes the bidirectional controls, the DCS, SOS, PM and
  APC strings, and a string's escape that is not `ESC \` no longer goes with
  the string; a CSI ends at a character that cannot be in one; an escape
  before a character above `U+007E` goes alone; and the error document trims
  `U+FEFF` from a hint. In the TypeScript package, `safeLine` cleans before
  it escapes, an error line makes each part safe by itself, and an unfinished
  string stops at a line feed.
- The README lists the TypeScript features this crate has not caught up with.
