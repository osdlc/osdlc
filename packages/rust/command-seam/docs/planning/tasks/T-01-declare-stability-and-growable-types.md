---
id: T-01
type: task
state: open
created: 2026-11-28
---

# T-01: Declare stability tiers and make growable types non_exhaustive

## Goal

Every public item says whether it is stable, and the types a release may grow can grow without a
breaking change.

## Today

No item is marked stable or experimental, and the README lists none. None of `SpawnProblem`,
`StopReason`, `Outcome`, `EnvMode`, `CommandFailureKind`, `Stop`, `CommandFailure`, `RunOptions`,
`CommandResult`, `ClassifyContext` or `FakeCall` in `packages/rust/command-seam/src` is
`#[non_exhaustive]`. `which` in `src/which.rs` takes three positional arguments where the TypeScript
twin takes `{ cwd, path }`. `SIGBUS` is a re-export of `signal_hook::consts::SIGBUS` (`src/lib.rs`),
so a `signal-hook` major release is a breaking change here. Other crates in this workspace state
their tiers in a README `## Stability` section and test it (see `config-layers`).

## Approach

Mark each item's tier in its docs and list the experimental ones (the process-group and
signal-forwarding items) in the README, with a test that the list and the markers agree. Add
`#[non_exhaustive]` to the types above, keeping them constructible through their builders and
`Default`. Give `which` an options struct. Replace the `SIGBUS` re-export with a crate-owned
constant per platform (7 on Linux, 10 on the BSDs and macOS) and a test.

## Acceptance criteria

- [ ] Each public item names its tier; the README list matches the markers, checked by a test.
- [ ] The types above are `#[non_exhaustive]` and still buildable by callers.
- [ ] `which` takes an options struct; `SIGBUS` no longer comes from `signal-hook`.
