---
id: T-04
type: task
state: open
created: 2026-11-28
---

# T-04: Add SECURITY.md

## Goal

A reader knows how to report a vulnerability.

## Today

The crate parses untrusted tool output and has no `SECURITY.md`; `markdown-link`, `markdown-relink`,
`markdown-tags` and `web-access` each have one.

## Approach

Copy one of those, adjusted to this crate, and add it to the `include` list.

## Acceptance criteria

- [ ] `SECURITY.md` is in the crate and its package.
