# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.27.0](https://github.com/osdlc/osdlc/compare/osdlc-cli-tool/v0.24.0...osdlc-cli-tool/v0.27.0) - 2026-12-23

The version keeps the major.minor of the TypeScript twin, `@osdlc/cli-tool`,
which goes to 0.27.0 for `reveal` and `revealLine`. There is no 0.25 or 0.26
of this crate.

### Added

- `reveal` and `reveal_line`, experimental: untrusted text with each hidden
  character shown as `\u{XXXX}` instead of removed. They cover the C0, DEL
  and C1 controls, the bidirectional controls, the zero-width characters, the
  invisible format and filler characters, the line and paragraph separators
  and the tag characters. `reveal` keeps line feeds and tabs; `reveal_line`
  shows them, and carriage returns, as `\n`, `\t` and `\r`.

### Fixed

- `safe` and `safe_line` remove what the TypeScript twin removes: the
  bidirectional controls, and the DCS, SOS, PM and APC strings in their 7-bit
  and 8-bit forms. A CSI ends at a character that cannot be in one, which is
  then read by itself, so a tab after `ESC [31` stays. An escape inside a
  string ends the string and starts its own sequence. An escape before a
  character above `U+007E` goes alone, and that character stays.
- `ErrorDocument::new` trims `U+FEFF` from a hint, as the TypeScript twin does.
- `render_error` and `Failure::render` leave out the `<name>: ` prefix when
  the name is empty once its controls are removed, as for a name that is only
  an escape sequence. Before, the line started with `: `. `Failure::render`
  likewise leaves out a hint that is empty once safe, where it used to leave
  a trailing space. The TypeScript twin has the same fixes.

### Other

- The crate runs the `cli-tool` conformance suite shared with
  `@osdlc/cli-tool`. The README lists the TypeScript features not caught up
  with yet.

## [0.24.0](https://github.com/osdlc/osdlc/compare/osdlc-cli-tool/v0.23.0...osdlc-cli-tool/v0.24.0) - 2026-12-08

The version keeps the major.minor of the TypeScript twin, `@osdlc/cli-tool`,
which is at 0.24.0. This release has breaking changes.

### Changed

- `CommandError` and `FailureClass` are `#[non_exhaustive]`. A `match` on
  either needs a wildcard arm (`_ => ...`). Code outside the crate still builds
  each `CommandError` variant, `CommandError::Coded { .. }` included.
- `Failure`, `RunOptions`, `HelpDepth` and `testing::AppRun` are
  `#[non_exhaustive]`, so a struct literal no longer compiles outside the crate.
  Build a `Failure` with `Failure::new`, `with_hint`, `with_detail` or
  `Failure::io`; a `RunOptions` with `RunOptions::default().cwd(..).env(..).terminal(..)`;
  a `HelpDepth` with `HelpDepth::default().depth(..).full(..)`; and an `AppRun`
  with `AppRun::new(exit, out, err)`. Reading their fields is unchanged.
- The crate moves from `schemars` 0.8 to 1.x. A payload type passed to
  `payload_schema` derives `JsonSchema` from schemars 1.x: change the
  dependency to `schemars = "1"`, and move any `#[schemars(...)]` attributes to
  their 1.x form. The schemas stay in the draft 2020-12 dialect.
- The `help` and `schema` group (`HelpArgs`, `help_report`, `CommandDocs`,
  `payload_schema` and the rest the README lists) is experimental and may
  change in a patch release. Every other item is stable within the 0.24 line.

### Added

- `RunOptions::terminal`, `HelpDepth::depth`, `HelpDepth::full` and
  `AppRun::new`.
- A `## Stability` section in the README, and `tests/stability.rs`, which
  checks that it and the `**Experimental.**` markers name the same items.
- `SECURITY.md`, which says how to report a vulnerability.
- `examples/help_and_schema.rs` and `examples/testing.rs`. The README shows
  excerpts of them, and `examples/greeter.rs` whole.
- The README says who the crate is for, when not to use it and which
  platforms it runs on, and compares it with `ctl-core` and `agcli`.

## [0.23.0](https://github.com/osdlc/osdlc/compare/osdlc-cli-tool/v0.22.0...osdlc-cli-tool/v0.23.0) - 2026-11-30

### Other

- No code change. The version moves to 0.23.0 so it keeps the major.minor of its TypeScript twin, `@osdlc/cli-tool`, which went to 0.23.0 in the release of [#1016](https://github.com/osdlc/osdlc/pull/1016).

## [0.22.0] - 2026-11-27

First release on crates.io, published as `osdlc-cli-tool` because the name
`cli-tool` belongs to another crate; the library is still `cli_tool`. The Rust
twin of `@osdlc/cli-tool`, numbered with it: 0.22.0 matches the TypeScript
package's 0.22 line.

### Added

- The groundwork a standalone CLI needs over `clap` 4 (derive): an output seam so
  tests run in process, an injectable `Context`, one table of exit codes, and
  `run` and `run_main` entry points that return exit codes instead of calling
  `std::process::exit`.
- Classified failures (`Failure`, `FailureClass`) with a shared exit code each,
  printed on stderr and, under `--json`, as an error document.
- Versioned `--json` documents (`Report`, `DynReport`, `Outcome`) with
  `schemaVersion` and `kind`, and a JSON Schema derived from each payload type.
- The `help` and `schema` commands a tool adds to its own subcommands, and a
  `testing` module that runs a command in process.
