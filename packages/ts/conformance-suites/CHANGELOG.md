# @osdlc/conformance-suites

## [Unreleased]

## [0.4.0] - 2026-12-25

### Changed

- 6102d0b: The generator of a family whose reference is a Rust crate is now `cargo run -p <crate> --example <crate>-conformance-write`; it was `--example conformance-write`. Cargo builds every example of a workspace to one directory, so two crates with the same example name wrote the same file, and on Windows the link could fail with `LNK1104`. To upgrade, rename each Rust generator's `[[example]]` and its command in `families.json`.

## [0.3.1] - 2026-12-23

### Fixed

- ddd6aa6: wrong and unclear results of the check.

  - A folder in a path is matched whole. A crate that reads its own `tests/<name>/fixtures/` was reported as reading a TypeScript library's fixtures, because `tests/` ends in `ts/`.
  - A test may name a section file with a dash, a dot or a capital in its name, and tests in `.js`, `.cjs`, `.jsx`, `.tsx` and `.cts` files count. Before, the check said that no test named the suite. A fixture read from a library folder with an underscore or a capital in its name is now found.
  - A JSON file or a manifest that does not parse is a problem that names the file. A manifest without a version is one clear problem.
  - `referenceVersion` must be a whole version. `0.2.0 or so` passed.
  - A symlink that leads nowhere, or round in a circle, no longer stops the check.
  - The files that Changesets skips in `.changeset/` (`readme.md` in any case, dotfiles, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) are skipped here too.
  - `versionProblems` accepts a `released` that holds only the versions that change, as its documentation says. A family named `constructor` no longer counts as listed in `catchingUp`.
  - With `families.json` at the repository root, `./fixtures/x.json` in a test is no longer taken for a suite.

  SECURITY.md described another package. It now says what this one runs and reads.

## 0.3.0

### Minor Changes

- a24415a: Check for same-name pairs: a name in both the Rust and TypeScript library roots must be a registered family, in `unmigrated`, or exempt through the new `notFamilies` (a binding) or `noSuiteYet` (a pair with no shared cases yet) config.json keys. An exemption for a registered family is stale and fails. Exports `unlistedPairs`.

## 0.2.1

### Patch Changes

- Updated dependencies [9c11a22]
  - @osdlc/command-seam@0.16.0

## 0.2.0

### Minor Changes

- 258384e: A family in `families.json` may list `readers`: libraries whose tests read the suite but that are not twins of the reference. They are checked for language, folder and a test that names the suite, but not for a matching version, and a library that reads a suite may be listed as an implementation or as a reader.

### Patch Changes

- 258384e: `registryProblems` now reports a reader listed twice in a family (by `dir` or by `name`) and a reader that is also an implementation of the same family. Before, a copy-pasted entry passed and the library was checked twice.

## 0.1.1

### Patch Changes

- Updated dependencies [e1a5941]
  - @osdlc/command-seam@0.15.0

## 0.1.0

### Minor Changes

- 767cfe3: The first release of `@osdlc/conformance-suites`: the conformance check that `scripts/conformance.ts` ran in osdlc/osdlc, as a package any repository with the same layout can use.
  
  - The `conformance-suites` command: `conformance-suites check`, `conformance-suites check --regenerate [--reference ts|rust]` and `conformance-suites write [--reference ts|rust]`, with `--families <path>` and `--root <dir>`.
  - `packages/conformance/config.json` holds what was code before: `catchingUp` and `unmigrated`, plus `libraries` (where each language's libraries live) and `skipScan` (libraries whose tests are not scanned, with the reason).
  - The checks as functions over data: `registryProblems`, `suiteProblems`, `versionProblems`, `pendingBumps`, `bumpVersion`, `configProblems`, `suiteReaders`, `readsAcross`, `generatorBuildFilters`, and `checkRepo` and `regenerate` over a repository on disk. `regenerate` takes a `run` function, so a test can stand in for the build and the generators.
  - A Rust crate's version is read with `smol-toml`.
  - ESM only, compiled JavaScript with `.d.ts`, Node 22 or newer. Licence `MIT OR Apache-2.0`.
