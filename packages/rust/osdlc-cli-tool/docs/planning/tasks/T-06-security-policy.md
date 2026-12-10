---
id: T-06
type: task
state: done
created: 2026-11-28
---

# T-06: Add SECURITY.md

## Goal

A reader knows how to report a vulnerability.

## Today

The crate has no `SECURITY.md`; `markdown-link`, `markdown-relink`, `markdown-tags` and `web-access`
each have one.

## Approach

Copy one of those, adjusted to this crate, and add it to the `include` list.

## Acceptance criteria

- [x] `SECURITY.md` is in the crate and its package.

## Done

- `SECURITY.md` is adapted from `web-access` and `markdown-link`. It names
  what to report for this crate: text that gets a terminal control past
  `safe`, a `--json` document that is not valid JSON, and a panic.
- `Cargo.toml` lists it in `include`, so `cargo package` ships it.
