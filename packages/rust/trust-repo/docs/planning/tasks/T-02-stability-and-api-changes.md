---
id: T-02
type: task
state: open
created: 2026-11-28
---

# T-02: Declare stability tiers and make growable types non_exhaustive

## Goal

Every public item says whether it is stable, and callers' `match` on the result types can survive a
new variant.

## Today

`TrustError`, `GateReason`, `TrustResult` and `ExecGate` in `src/lib.rs` are not
`#[non_exhaustive]`. No item states a tier. `TrustError::Resolve` exposes `path_guard::PathError`
without saying so.

## Approach

Add `#[non_exhaustive]` to the four types, state each item's tier with a README list of any that is
not stable, say in the docs that `Resolve` carries a `path_guard` error.

## Acceptance criteria

- [ ] The four types are `#[non_exhaustive]`; tiers are declared.
