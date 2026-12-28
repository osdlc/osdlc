# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.4.7](https://github.com/osdlc/osdlc/compare/markdown-tags/v0.4.6...markdown-tags/v0.4.7) - 2026-12-28

### Other

- updated the following local packages: markdown-link

## [0.4.6](https://github.com/osdlc/osdlc/compare/markdown-tags/v0.4.5...markdown-tags/v0.4.6) - 2026-12-25

### Fixed

- give each Rust example its own name

### Fixed

- The `Obsidian` dialect loses no tag around a backslash that ends a paragraph: `[a](#x\`, a blank line, then `#y)` gives `x` and `y`.
- It reads no tag in a definition whose label is only an escaped character or code, such as `` [`run`]: #run ``, or in one that follows a setext heading or a thematic break.
- A line that holds only a code span, or only white space other than spaces and tabs, no longer counts as a blank line. A link text that runs over such a line keeps its destination, and a `[label]: #tag` line right after one is text.
- Code at the start of a line no longer counts as its indentation, so `` `c`[x]: #tag `` gives `tag`.

## [0.4.5](https://github.com/osdlc/osdlc/compare/markdown-tags/v0.4.4...markdown-tags/v0.4.5) - 2026-12-24

### Other

- updated the following local packages: markdown-link

## [0.4.4](https://github.com/osdlc/osdlc/compare/markdown-tags/v0.4.3...markdown-tags/v0.4.4) - 2026-12-13

### Other

- update Cargo.toml dependencies

## [0.4.3](https://github.com/osdlc/osdlc/compare/markdown-tags/v0.4.2...markdown-tags/v0.4.3) - 2026-12-07

### Other

- release against markdown-link 0.12 (0.4.3) ([#1242](https://github.com/osdlc/osdlc/pull/1242))

### Changed

- Depend on `markdown-link` 0.12, the version `markdown-contract` 0.4.6, `markdown-corpus` 0.7 and `markdown-relink` 0.6 publish against, so one build of the set has one copy of `markdown-link`, and of `yaml-splice`. The public API is unchanged.

## [0.4.2](https://github.com/osdlc/osdlc/compare/markdown-tags/v0.4.1...markdown-tags/v0.4.2) - 2026-11-21

### Other

- release against markdown-link 0.11 (0.4.2) ([#980](https://github.com/osdlc/osdlc/pull/980))

### Changed

- Depend on `markdown-link` 0.11, the version `markdown-contract`, `markdown-corpus` and `markdown-relink` already publish against, so one build of the set has one copy of `markdown-link`. The public API is unchanged.

## [0.4.1](https://github.com/osdlc/osdlc/compare/markdown-tags/v0.4.0...markdown-tags/v0.4.1) - 2026-11-10

### Other

- updated the following local packages: markdown-link

## History before the first release

The crate was developed inside another repository before its first release
here. Its first published version is 0.4.0, shared with the TypeScript twin
`@osdlc/markdown-tags` 0.4.0. What changed on the way, oldest first:

### Added

- Inline `#tag` lexer for Markdown note bodies in two dialects,
  `TagDialect::Unicode` and `TagDialect::Ascii`, and `extract_both`.
- `TagDialect::Obsidian`, the default: a Unicode alphabet, at least one
  character that is not a number, code blanked first, and `(` also opens a tag.
  It also blanks link and image destinations and reference definitions after
  code, because a renderer does not read them as text, so `[see](#section)`
  gives no tag.
- `TagDialect` implements `Default` (`Obsidian`), `Display` and `FromStr` over
  the names `obsidian`, `unicode` and `ascii`, and has `ALL` and `as_str`. It
  derives `Hash`, so it can key a cache. A wrong name parses to
  `ParseTagDialectError`.
- `tag_at(text, index, dialect)`, the tag whose `#` is at a byte offset by the
  dialect's character rule alone, as the TypeScript twin's `tagAt`.
- A conformance suite shared with the TypeScript twin,
  `packages/conformance/markdown-tags/suite.json`, with every case's tags in
  all three dialects.

### Changed

- **Breaking:** the two original dialects are named `Unicode` and `Ascii`.
- **Breaking:** the `Obsidian` dialect stops reading a tag inside a link or
  image destination or after a reference definition's `]:`. Output for the
  default dialect changes for existing input.
- `TagDialect` is `#[non_exhaustive]`, so a later dialect is not a breaking
  change.
