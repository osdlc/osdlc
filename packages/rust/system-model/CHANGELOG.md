# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.10.2](https://github.com/osdlc/osdlc/compare/system-model/v0.10.1...system-model/v0.10.2) - 2026-12-24

### Other

- read aliases, inherited publish and BOMs right, and skip named pipes

### Fixed

- A `package.json` that starts with a byte-order mark is read. It was reported
  as malformed; npm accepts it.
- A crate with `publish = { workspace = true }` is `private` when the
  `[workspace.package]` of its nearest `[workspace]` has `publish = false` or
  `publish = []`.
- A pnpm alias, `"bar": "workspace:foo@*"`, goes by the package it points at,
  `foo`. It went by `bar`, so its edge was missing.
- `"foo": "npm:^1.2.3"`, a version range as Yarn allows it, goes by `foo`. It
  went by `^1.2.3`. A tag, `npm:next`, still reads as a package name, as npm
  reads it.
- An `npm:` alias to a name that starts with a letter of more than one byte
  loses its range, as every other alias does.
- A crate that still has `[project]`, the old name of `[package]`, has its
  name, version, description and `publish`.
- `[target.*]` tables are read in sorted order when another crate in the build
  turns on toml's `preserve_order` too.
- `main` or `types` ending in `.mts` or `.cts` gives the `typescript` aspect.
- `walk_manifests` skips a `package.json` or `Cargo.toml` that is not a regular
  file. It waited forever on a named pipe.
- `ManifestInfo.path` is absolute when the walk's `root` is relative.
- A manifest or a directory named `repo:root`, `external:node` or
  `external:rust` no longer shares an id with the node `apply_containment`
  adds.

## [0.10.1](https://github.com/osdlc/osdlc/compare/system-model/v0.10.0...system-model/v0.10.1) - 2026-12-13

### Other

- update Cargo.toml dependencies

## [0.10.0] - 2026-11-27

First release on crates.io.

### Added

- The model types and `build_dependency_graph`, moved from the `manifest-graph` crate.
- `walk_manifests` and `scan_aspects`, moved from the same crate.
- `apply_containment`, moved from the same crate.
- The wire schema (`schema::SystemGraph` and friends), moved here from the desktop application that defined it, so this crate is the authority on the shape, and `build_system_graph`, which fills it in.
