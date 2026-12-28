---
id: D-02
type: decision
state: accepted
created: 2026-12-08
---

# D-02: Version line and stability

## Decision

- The crate numbers with its TypeScript twin, `@osdlc/cli-tool`: the two share
  a major.minor. The twin went to 0.23.0, and the crate followed with no code
  change in [#1159](https://github.com/osdlc/osdlc/pull/1159). The twin is at
  0.24.0, and this crate's breaking release is 0.24.0.
- The version is set by hand when the twin's minor moves. release-plz
  publishes a version that is not on crates.io yet.
- The crate stays on 0.x. A breaking change bumps the minor version, which
  also moves the twin's.
- Every public item is stable within the 0.24 line except the `help` and
  `schema` group: everything public from `src/builtins.rs`, `src/help.rs` and
  `src/schema.rs`. Those are experimental and may change in a patch release.
  An experimental item says `**Experimental.**` in its docs, and
  `pnpm run check:crates` checks that the README list and those markers name
  the same items. A type that derives `JsonSchema` carries the marker in
  `#[cfg_attr(doc, doc = ...)]`, so schemars does not copy it into a
  published schema.
- `CommandError`, `FailureClass`, `Failure`, `RunOptions`, `HelpDepth` and
  `AppRun` are `#[non_exhaustive]`. The `Coded` variant of `CommandError` is
  not, so code outside the crate can build it.
- `Exit` is not `#[non_exhaustive]`.
- `ErrorDocument` and the other `--json` document types are not
  `#[non_exhaustive]`.
- `settle` stays public and stable.

## Why

- One major.minor for both twins tells a reader which versions agree on the
  exit table, the failure kinds and the document format.
- The `help` and `schema` group is the newest part of the crate. It follows
  the twin's `help` and `schema` commands, which may still change.
- `#[non_exhaustive]` lets a variant or a field be added without a breaking
  release. Each type it covers is one a new failure class, error kind or run
  option would change.
- `Exit` names the universal codes 0, 1 and 2. They are the same in every
  tool and never grow, so a `match` over them should stay exhaustive.
- The `--json` documents are a versioned wire format. Their shape changes only
  with a new `SCHEMA_VERSION`, which is a breaking release anyway, and crates
  outside this one build `ErrorDocument`.
- A tool that owns its own streams, rather than calling `run_main`, ends a run
  by the same flush rule with `settle`.

## Consequences

- A `match` on `CommandError` or `FailureClass` needs a wildcard arm.
- Code outside the crate builds `Failure`, `RunOptions`, `HelpDepth` and
  `AppRun` with constructors and builders: `Failure::new`,
  `RunOptions::default().cwd(..).env(..).terminal(..)`,
  `HelpDepth::default().depth(..).full(..)` and `AppRun::new`.
- A change to a document's fields waits for a new `SCHEMA_VERSION`.
- 0.24.0 is a breaking release, so `cargo semver-checks` reports it as one.
- 1.0 needs the twin at 1.0 too.
