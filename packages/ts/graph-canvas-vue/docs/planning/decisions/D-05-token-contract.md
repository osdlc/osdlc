---
id: D-05
type: decision
state: accepted
created: 2026-12-19
---

# D-05: The `--d-viz-*` token contract

## Decision

- The palette reads `--d-viz-*` custom properties from `<html>` and falls back to checked literals.
  The README lists every token, its meaning and its fallback, so the contract stands without the
  design system that first defined the names.
- A test fails when the palette reads a token the README does not list.
- A group (categorical or ramp) is read whole: one missing token sends the whole group to its
  fallback, so colours never mix sources.

## Why

- A package that names custom properties without saying what they mean cannot be used outside the
  app it came from.
