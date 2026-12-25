# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.4](https://github.com/osdlc/osdlc/compare/finding-formats/v0.1.3...finding-formats/v0.1.4) - 2026-12-25

### Other

- read lcov, SARIF and JUnit output that was refused or misread

### Fixed

- lcov: a tracefile is no longer refused over a branch expression that holds a
  comma, or over a count above 9223372036854775807, and very large `LF` or `LH`
  summaries no longer overflow.
- SARIF: a result whose `kind` is not `fail`, such as `pass`, is a note when it
  has no `level`, not a warning or an error.
- SARIF: a rule that `rule.toolComponent` places in a tool extension is read
  from that extension. It took its level or id from the driver's rule at the
  same index, or no level.
- SARIF: `kind`, `tool.extensions`, `guid` and `rule.toolComponent` are now read,
  so one of another type than the schema gives is an error, as for the other
  fields read.
- SARIF: `file:///C:/a.rs` is `C:/a.rs`, `file:/a.rs` and
  `file://localhost/a.rs` are `/a.rs`, and the scheme may be in capitals.
- JUnit: a `time` of `NaN` or infinity is skipped, so that it does not make the
  total one, and `1,234.5` counts as 1234.5.
- JUnit: a class with no test name gives the rule `Class`, not `Class.`, and a
  blank `type` is not used as the message.
- JUnit: an error names the line where the broken markup starts, not where the
  tag or the document ends.
- Every format: a leading byte order mark is skipped. It made SARIF and lcov
  fail and got into the first path of `lines`, and with one a malformed JUnit
  document could panic.
- A path that leads back to the folder it starts from is `.`, not empty.
- SARIF errors count columns in characters from 1, and give the position once.

## [0.1.3](https://github.com/osdlc/osdlc/compare/finding-formats/v0.1.2...finding-formats/v0.1.3) - 2026-12-21

### Other

- update Cargo.toml dependencies

## [0.1.2](https://github.com/osdlc/osdlc/compare/finding-formats/v0.1.1...finding-formats/v0.1.2) - 2026-12-13

### Other

- update Cargo.toml dependencies

## [0.1.1](https://github.com/osdlc/osdlc/compare/finding-formats/v0.1.0...finding-formats/v0.1.1) - 2026-12-06

### Other

- update Cargo.toml dependencies

## [0.1.0] - 2026-11-27

First release on crates.io.

### Added

- `read`, which turns the text a tool printed into a `Report` of `Finding`s (a
  SARIF subset) and `Facts` (named values).
- Four input formats: line-oriented text (a configurable regular expression
  with named groups), SARIF 2.1.0, JUnit XML and lcov.
- Tolerant readers: unknown fields and elements are ignored, and a malformed
  document is its format's `Error` variant saying where.
- Paths are normalised to `/` separators, including Windows drive paths, and
  joined onto an optional base folder.
