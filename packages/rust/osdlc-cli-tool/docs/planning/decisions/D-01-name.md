---
id: D-01
type: decision
state: accepted
created: 2026-12-08
---

# D-01: Name

## Decision

- The package is `osdlc-cli-tool`, published to crates.io from this
  repository, `packages/rust/osdlc-cli-tool`.
- Its library is `cli_tool`, so code says `use cli_tool::...`, set with
  `[lib] name = "cli_tool"` in `Cargo.toml`.
- It is the Rust twin of the TypeScript package `@osdlc/cli-tool`.

## Why

- The crates.io name `cli-tool` belongs to another project, so the package
  takes the `osdlc-` prefix.
- The library name stays `cli_tool`, the twin's name, so Rust code and the
  TypeScript package's docs name the same thing.
- The directory is the package name, as
  [S-package-shape-rs](../../../../../../docs/planning/standards/S-package-shape-rs.md)
  requires.

## Consequences

- `cargo add osdlc-cli-tool` adds a dependency that code imports as
  `cli_tool`. The README's Install section says so.
- A crate that renames the dependency in its own `Cargo.toml` still gets
  `cli_tool` unless it renames the library too.
