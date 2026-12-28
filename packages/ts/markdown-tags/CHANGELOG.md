# @osdlc/markdown-tags

## [Unreleased]

## [0.4.7] - 2026-12-27

### Changed

- Updated dependencies:
  - @osdlc/markdown-link@0.13.0

## [0.4.6] - 2026-12-25

### Changed

- 0fada56: The `obsidian` dialect finds the tags it lost and drops the ones it made up around some links and reference definitions:

  - a backslash right before a blank line no longer hides the end of the paragraph, so `[a](#x\`, a blank line, then `#y)` gives `x` and `y`
  - a definition whose label is only an escaped character or code, such as `` [`run`]: #run ``, or that follows a setext heading or a thematic break, gives no tag
  - a line that holds only a code span, or only white space other than spaces and tabs, no longer counts as a blank line
  - code at the start of a line no longer counts as its indentation, so `` `c`[x]: #tag `` gives `tag`
- Updated dependencies:
  - @osdlc/markdown-link@0.12.2

## [0.4.5] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/markdown-link@0.12.1

### Fixed

- cd08514: `inlineTags` and `tagAt` throw the documented `RangeError` for every unknown dialect. A `BigInt`, an object that refers to itself or an object whose `toJSON` throws gave another error, and the message for a symbol, a function, `NaN` or `Infinity` named the wrong value.

## 0.4.4

### Patch Changes

- Updated dependencies [78c3f81]
  - @osdlc/markdown-link@0.12.0

## 0.4.3

### Patch Changes

- Updated dependencies [c2c14f1]
  - @osdlc/markdown-link@0.11.0

## 0.4.2

### Patch Changes

- Updated dependencies [8694223]
  - @osdlc/markdown-link@0.10.0

## 0.4.1

### Patch Changes

- Updated dependencies [e7a4300]
  - @osdlc/markdown-link@0.9.0

## 0.4.0

### Minor Changes

- 5f7bebf: First release. The TypeScript twin of the Rust `markdown-tags` crate (0.4.0): `inlineTags` and `extractBoth` in three dialects, `obsidian` (the default), `unicode` and `ascii`; `tagAt` for one tag at a UTF-16 offset; and `TagDialect`, `TAG_DIALECTS`, `DEFAULT_TAG_DIALECT` and `isTagDialect`. The `obsidian` dialect stops reading a tag inside a link or image destination or after a reference definition.

## History before the first release

The package was developed inside another repository before its first release
here. Its first published version is 0.4.0, shared with the Rust crate
`markdown-tags` 0.4.0. What changed on the way, oldest first:

- `inlineTags` and `extractBoth` in three dialects: `obsidian` (the default),
  `unicode` and `ascii`. `TagDialect`, `TAG_DIALECTS`, `DEFAULT_TAG_DIALECT`
  and `isTagDialect`.
- `tagAt(text, index, dialect)`, one tag by the dialect's character rule, for a
  renderer's text node and an editor's inline parser.
- **Breaking:** `obsidian` stops reading a tag inside a link or image
  destination or after a reference definition's `]:`, as the crate does, so
  `[see](#section)` gives no tag. Output for the default dialect changes for
  existing input.
- A suite shared with the Rust crate, `packages/conformance/markdown-tags`.
