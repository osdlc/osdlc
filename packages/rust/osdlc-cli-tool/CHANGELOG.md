# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.27.3](https://github.com/osdlc/osdlc/compare/osdlc-cli-tool/v0.27.2...osdlc-cli-tool/v0.27.3) - 2026-12-29

### Other

- Merge main, with the command-seam additions under Unreleased
- number flags in defineCli

## [0.27.2](https://github.com/osdlc/osdlc/compare/osdlc-cli-tool/v0.27.1...osdlc-cli-tool/v0.27.2) - 2026-12-28

### Added

- *(osdlc-cli-tool)* keep variables that are not UTF-8 in Context, for vars_os and env_os

### Other

- Merge #1651: Pin every tool in mise.toml, and check stability markers in one place
- *(osdlc-cli-tool)* show why the child failed in the parent's message
- *(osdlc-cli-tool)* the child says it checked, so one that skips fails the parent
- Answer the review: a child test that is inert by hand, and what a ProgramRunner failure says

### Added

- `Context::vars_os` and `Context::env_os` read every environment variable,
  including those whose name or value is not UTF-8, and `Context::with_env_os`
  sets them. `Context::from_process` now keeps such variables for these two;
  `vars` and `env` still leave them out.

## [0.27.1](https://github.com/osdlc/osdlc/compare/osdlc-cli-tool/v0.27.0...osdlc-cli-tool/v0.27.1) - 2026-12-25

### Other

- clean clap's usage errors
- *(osdlc-cli-tool)* take clap 4.5.0's capital in a usage message
- publish schemas that accept the documents, and help that spells flags as clap takes them

### Fixed

- `payload_schema` describes what serde writes, not what it reads. A payload
  with a `skip_serializing_if`, `skip_serializing` or `rename(serialize = ...)`
  field no longer gets a schema that refuses its own documents. A field that is
  always written, an `Option` that is written as `null` included, is now listed
  as required.
- `document_schema` accepts the documents of more payloads: a type that holds
  itself (a tree), a map, an enum inside an enum, an untagged enum that is one
  of its own variants, a unit variant, and a unit or `None`. A type with
  `deny_unknown_fields` that two of a command's payloads use is no longer
  reported as defined differently, and a value inside the payload no longer
  takes the envelope's two keys.
- `help` spells a flag as clap takes it: `--color=<when>` when the `=` is
  needed, `--color[=<when>]` or `--log [<file>]` when the value is optional,
  and each value of a flag that takes several. Words that clap reads only
  after `--` are shown after it, as `[-- <args>...]`, and marked `rest` in
  `x-cli` in place of `positional`.
- A flag that takes several values at once, or splits its value on a
  delimiter, is a `list`, with all its defaults. A list's default is split on
  that delimiter, as clap splits it.
- A list flag that accepts only a fixed set of values has `choices`, and it
  and such a positional have an `enum` in the input schema. A positional with
  a delimiter has none, since one word may then hold several of the values. A
  flag whose values are all hidden has no empty `choices`.
- The input schema gives the default that clap has for a count flag, where it
  used to give 0, and for a boolean flag set to `true` or `false`.
- `help` for a group whose commands are all hidden no longer asks for one, and
  a command with no summary has no dash after its name.
- `help` text closes a fenced block only with a fence of the same character, at
  least as long and with nothing after it, so a block that shows another fence
  stays as written. Backticks with another backtick later on the line are
  inline code, as in CommonMark, and open no block. The TypeScript twin has the
  same fix.
- Under `--json`, a command line that lacks a subcommand says so in the error
  document's `message`, where it used to give what the command is for. A
  message that quotes a value with a blank line in it is no longer cut there.
- A command line clap rejects is reported on stderr with terminal controls
  removed, as every other error line is. A carriage return, C1 controls and
  bidirectional controls in an argument used to reach the terminal.
- `--help` and `--version` exit 1 when stdout fails other than by closing, as
  a report does.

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
