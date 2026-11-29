---
id: T-06
type: task
state: open
created: 2026-11-28
---

# T-06: Add SECURITY.md

## Goal

A reader knows how to report a vulnerability.

## Today

The crate has no `SECURITY.md`; `markdown-link`, `markdown-relink`, `markdown-tags` and `web-access`
each have one, and this crate guards a consent decision.

## Approach

Copy one of those, adjusted to this crate, and add it to the `include` list.

## Acceptance criteria

- [ ] `SECURITY.md` is in the crate and its package.
