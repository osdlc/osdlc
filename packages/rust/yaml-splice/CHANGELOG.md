# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.5.4] - 2026-12-27

### Added

- The optional feature `read`, with `read::to_json`: it reads a YAML document
  as the `serde_json::Value` the `yaml` npm package gives, apart from the
  differences its docs list. `ReadError` has the
  message, line and column. It uses `serde-saphyr`, which is not in the API.

## [0.5.3](https://github.com/osdlc/osdlc/compare/yaml-splice/v0.5.2...yaml-splice/v0.5.3) - 2026-12-25

### Fixed

- give each Rust example its own name

### Fixed

- A document nested more than 255 levels deep is refused as malformed YAML.
  One of about 50,000 levels used to overflow the stack and end the process.

## [0.5.2](https://github.com/osdlc/osdlc/compare/yaml-splice/v0.5.1...yaml-splice/v0.5.2) - 2026-12-24

### Fixed

- *(yaml-splice)* skip leading byte-order marks in one step, and read an anchor redefined inside its own node
- *(yaml-splice)* keep comments an edit lost, and read and write what was refused or misread

## [0.5.1](https://github.com/osdlc/osdlc/compare/yaml-splice/v0.5.0...yaml-splice/v0.5.1) - 2026-12-13

### Other

- update Cargo.toml dependencies

## [0.5.0](https://github.com/osdlc/osdlc/compare/yaml-splice/v0.4.1...yaml-splice/v0.5.0) - 2026-12-06

### Other

- fixes from the reviews of both implementations
- the edit cases join the conformance family
- yaml-splice 0.5: read YAML as the spec says
- import the YAML test suite as a conformance family

The reader now follows YAML 1.2.2 and its core schema, as the `yaml-splice`
conformance family's SPEC.md states, checked against the YAML test suite.

### Changed (breaking)

- A mapping that repeats a key is refused by every entry point:
  `parse`, `parse_mapping` and `parse_with_spans` return
  `ParseError::DuplicateKey`, and an edit returns `EditError::MalformedYaml`.
  Two keys are the same when they are equal scalars of the same type:
  `a`/`'a'`, `~`/`null`, `1`/`0x1`, `.nan`/`.NaN`, an alias of a key.
- A mapping with a sequence or a mapping as a key is refused,
  `ParseError::CollectionKey`. It used to be read with the key `[…]`.
- A mapping with two different keys that read as the same text (`1`/`'1'`,
  `1`/`1.0`) is refused, `ParseError::KeyCollision`. The last one used to win.
- A scalar key reads as the npm `yaml` package's `toJS` writes it: a null key
  is `""` (was `"null"`), and `.nan`, `.inf` and `-0.0` are `NaN`,
  `Infinity` and `0`.
- An integer too wide for `i64` is the new `Value::BigInt`, exact, instead of
  the nearest `Value::Float`. `Value` gains the variant, so a `match` over it
  needs an arm. The `serde_json` bridge gives one for a `u64` above
  `i64::MAX`.
- `EditError::AmbiguousKey` is now only for keys equal ignoring case; a
  literal duplicate is `MalformedYaml`.

### Added

- `Value::BigInt` and `BigInt` (`is_negative`, `digits`, `to_f64`, `Display`).
- `Value::integer(text)`: a decimal integer as `Int` or `BigInt`.
- `Value::key_text()`: the text a scalar reads as when it is a key.
- `ParseError::CollectionKey` and `ParseError::KeyCollision`.

### Fixed

- Removing the only element of a flow collection followed by a comment
  (`a: {b: 1} # note`) removed it; it was refused, or panicked when the
  comment held a character wider than one byte.

### Removed

- `parse_strict`, `parse_mapping_strict` and `parse_with_spans_strict`: the
  plain functions are strict now. Call `parse`, `parse_mapping` and
  `parse_with_spans`.
- `Parsed::duplicate_keys`: a document with a duplicate key no longer parses.

## [0.4.1](https://github.com/osdlc/osdlc/compare/yaml-splice/v0.4.0...yaml-splice/v0.4.1) - 2026-11-22

### Other

- release ([#986](https://github.com/osdlc/osdlc/pull/986))
- nested edits inside flow collections (stacked on #974) ([#975](https://github.com/osdlc/osdlc/pull/975))
- nested edits through block sequences (stacked on #972) ([#974](https://github.com/osdlc/osdlc/pull/974))

## [0.4.0](https://github.com/osdlc/osdlc/compare/yaml-splice/v0.3.4...yaml-splice/v0.4.0) - 2026-11-21

### Other

- nested edits inside flow collections (stacked on #974) ([#975](https://github.com/osdlc/osdlc/pull/975))
- nested edits through block sequences (stacked on #972) ([#974](https://github.com/osdlc/osdlc/pull/974))
- nested edits through block mappings (SetPath, RemovePath, RenamePath) ([#972](https://github.com/osdlc/osdlc/pull/972))

### Added

- Nested edits by path: `FieldEdit::SetPath`, `RemovePath` and `RenamePath`,
  over a `PathSegment` list (`Key` or `Index`). A one-segment path is exactly
  the top-level edit of the same name. Keys are edited through block mappings
  and block sequences, `- key:` items included: an index sets an item, one
  past the end appends, and `RemovePath` deletes an item. Flow collections
  (`{a: 1}`, `[x, y]`) are edited too: an element is replaced, appended after
  the last one or removed with one comma, and a new value is written in flow
  style on one line.
- `EditError::PathNotFound`, `PathTypeMismatch` and `UnsupportedPath`.

### Fixed

- A multi-line scalar written under an indented key (a block scalar, say) is
  indented under that key. Before, `render` placed its lines for a key at
  column zero.

## [0.3.4](https://github.com/osdlc/osdlc/compare/yaml-splice/v0.3.3...yaml-splice/v0.3.4) - 2026-11-10

### Other

- update Cargo.toml dependencies

## [0.3.3](https://github.com/osdlc/osdlc/compare/yaml-splice/v0.3.2...yaml-splice/v0.3.3) - 2026-10-28

### Other

- nested-edit tests, character fuzzing, and two fixes it found ([#517](https://github.com/osdlc/osdlc/pull/517))

### Changed

- A signed `0x` / `0o` scalar (`-0x1F`, `+0o7`) now reads as a string, as
  yaml@2's core schema reads it. Before, it read as an integer.
- A `0x` / `0o` scalar too wide for `i64` (`0xFFFFFFFFFFFFFFFF`) now reads as
  a number (`Value::Float`, the nearest `f64`), as yaml@2 reads it. Before, it
  read as a string, so such a top-level key is no longer addressable as a
  string key. The emitter already quoted such a string, and now decides what
  to quote with the parser's own resolver, so what it leaves plain is exactly
  what `parse` reads as a string.

### Fixed

- `splice_keys` with a key named more than once writes it once, at the key's
  first position, with the last edit winning. Before, the output was corrupted.
- A collection that `splice_keys` writes into a CRLF block is written with
  CRLF line endings, instead of adding lone LF lines.

## [0.3.2](https://github.com/osdlc/osdlc/compare/yaml-splice/v0.3.1...yaml-splice/v0.3.2) - 2026-10-24

### Other

- plain-language pass over docs and comments ([#444](https://github.com/osdlc/osdlc/pull/444))

## [0.3.1](https://github.com/osdlc/osdlc/compare/yaml-splice/v0.3.0...yaml-splice/v0.3.1) - 2026-10-22

### Other

- *(changelog)* correct the MSRV notes for path-guard and its siblings ([#398](https://github.com/osdlc/osdlc/pull/398))

### Changed

- The minimum supported Rust version is 1.89, up from 1.85. The whole workspace
  moved together; slug-collate and config-layers (through `serde-saphyr`) need
  1.89.

## [0.3.0] - 2026-10-18

### Changed

- `serde_json` is now an optional dependency, behind the `serde_json` feature.
  The feature is on by default and gates `impl From<&serde_json::Value> for
  Value`, the only code that uses it. A build with `default-features = false`
  no longer has that impl. This is why the version is 0.3.0.

### Fixed

- The `EditError::UnrenderableValue` docs no longer give a folded block scalar
  as an example cause. The edit functions render at `line_width` 0, where the
  emitter cannot fail, so this release never returns the variant. The docs now
  say so.

## [0.2.3](https://github.com/osdlc/osdlc/compare/yaml-splice/v0.2.2...yaml-splice/v0.2.3) - 2026-10-19

### Added

- *(slug-collate)* add slug-collate 0.1.1 for its first crates.io release ([#294](https://github.com/osdlc/osdlc/pull/294))

## [0.2.2](https://github.com/osdlc/osdlc/compare/yaml-splice/v0.2.1...yaml-splice/v0.2.2) - 2026-10-17

### Other

- restore the CHANGELOG history from before the packages moved here

## [0.2.1](https://github.com/osdlc/osdlc/releases/tag/yaml-splice/v0.2.1) - 2026-10-17

First release on crates.io. Versions 0.1.0 and 0.2.0, and an earlier 0.2.1
(2026-10-06, packaging changes only, no API change), were developed in a private
repository before the package moved here, and were not published. This 0.2.1
includes the changes made since then.

### Added

- `edit_yaml` and `edit_yaml_with`: apply an ordered batch of `FieldEdit`s
  (`Set`, `Remove`, `Rename`) to the top-level keys of a YAML document,
  changing only the edited field's bytes. An edit that changes nothing returns
  the input bytes. Keys match case-insensitively unless
  `EditOptions::case_sensitive` is set.
- `edit_frontmatter` and `edit_frontmatter_with`: the same for a Markdown
  frontmatter block in split form (no final line ending).
- `EditError`: every refusal as a value, with byte spans where known. An edit
  whose result would not parse, would change a key it does not address, or
  would not read back as asked, is refused as `InvalidResult`.
- `Value` and `Mapping`: an insertion-ordered value model, with a conversion
  from `serde_json::Value`.
- `parse`, `render` and `splice` modules (unstable): the span-keeping parser,
  the value emitter that matches the npm `yaml` package (version 2), and the
  older single-key splice functions.
- `FieldEdit`, `EditError`, `EditOptions`, `EditOutcome` and the other error
  and option types are `#[non_exhaustive]`.
- Minimum supported Rust version 1.85.

## [0.2.0] - 2026-08-08

Developed in a private repository before the package moved here. Not published.

### Changed

- **BREAKING:** `splice_key` returns the split form on every path; previously it
  returned the file-line form (trailing newline) when appending a key and the
  split form when replacing one.

## [0.1.0] - 2026-07-21

Developed in a private repository before the package moved here. Not published.

### Added

- Initial release: the pure YAML frontmatter field-editing crate.
