# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.12.0] - 2026-12-30

Nothing to change in a caller. The minor version is level with the TypeScript
package's, which moved to 0.12 for `scaffold`.

### Changed

- `select` is `markdown_link::select`, re-exported, with the same functions. A
  program that uses nothing else from this crate can depend on `markdown-link`
  0.12.5 alone.

## [0.11.0] - 2026-12-25

### Added

- The read helpers the TypeScript package has, as methods:
  `SectionNode::find_section` (with `FindSectionOpts`), `sections_at`,
  `section_for_line`, `section_spans` (with `SectionSpan`), `blocks_of_kind`
  and `table_row_lines`; `DocTree::code_block_lines`; and
  `BlockNode::raw_table_row` and `raw_table_rows` (with `TablePad` and
  `RawTableRows`), which split a table's rows from the source again by the
  GFM escape rule.
- Views over findings: `Finding::location` (with `LocationOpts`),
  `Finding::format` (with `FindingStyle`) and `Display` for `Finding`;
  `filter_findings` (with `FindingFilter`), `has_errors` and `count_by_level`
  (with `LevelCounts`).
- `ContractError`, a `std::error::Error` that carries a document's error
  findings, the crate's form of the TypeScript `ContractError`.
- The presets `LENIENT`, `STRICT`, `lenient_body`, `strict_body`,
  `optional_section` and `optional_section_with`.
- `scaffold` writes a document to start from: the frontmatter keys, required
  sections and content blocks a contract asks for, with `TODO` where it knows
  no value that passes. The conformance suite holds it to the text the
  TypeScript package's `Contract.scaffold` writes.
- The conformance suite checks the read helpers, the finding views and
  `select` against the TypeScript package, which gains `select` as `selectFragment`,
  `selectHeading`, `selectHeadingPath`, `selectBlock` and `atxHeading`.

### Changed

- **Breaking:** `compile_contract_object` takes a
  `serde_json::Map<String, Value>`. It took a `serde_yaml::Mapping`.
- YAML is read with `serde-saphyr`, not the deprecated `serde_yaml`, through
  `yaml-splice`. These are now as in the TypeScript package: `007` is the
  number 7, an integer over 64 bits and a tab after a list's `-` are read, and
  `1: a` beside `01: b` is a repeated key. `1e400` reads as null, as `.inf`
  does.
- A contract in YAML with `.inf` or `.nan` as a `const` or a minimum is an
  error, since both read as null. A contract built in code can still hold them.
- These are now errors: a `!!timestamp` tag, a core tag on a node or a
  value it does not fit (`!!map [1]`, `!!int a`), a list or a mapping as a key, and YAML nested more than
  64 levels deep (about 127 were read). Parse error messages have new wording.
- A number or a null under a tag of your own loses its spelling: `!x 1.0` is
  `"1"` and `!x ~` is `""`.
- In a contract, a key such as `1`, `true` or `~` under `properties:`, `cells:`
  or a named leaf is its text, as in the TypeScript package. It was an error.
- `Frontmatter`'s data and a rendered mapping keep the document's key order.
  They were sorted. For this the crate turns on `serde_json`'s
  `preserve_order` feature, which holds for your whole build.

### Fixed

- `select` no longer selects a heading with no text (`##  `). An empty
  selector, or a path of one empty segment, selected it, against the
  documented rule.

## [0.10.4](https://github.com/osdlc/osdlc/compare/markdown-contract/v0.10.3...markdown-contract/v0.10.4) - 2026-12-25

### Other

- updated the following local packages: markdown-link

### Fixed

- A `text/forbids` finding is on the line its phrase is on. It was one or more
  lines off when the text above the phrase in the same paragraph or list item
  has fewer line breaks than its source, as after a hard break, an image, a
  second paragraph in an item or a link with a line break in its parentheses.
  It has no column any more, as in the TypeScript package: the one it had
  counted from the start of the text without its list marker, indentation or
  inline markup.
- A `^id` at the end of inline code or a link's text, as in `` `git log ^main` ``,
  stays in the text and is not an anchor.
- A paragraph right after link reference definitions starts on its own line,
  not on the first definition's.
- A line break in inline code stays a line break in the flattened text.
- A list that ends in indented code whose last character is not ASCII, followed
  by a blank line, no longer makes `parse_document` panic.
- An item that is only `[ ]` or `[x]`, or has text right after the box with no
  space, is a plain list item with the box in its text, and
  `ListItem::raw` leaves out a checkbox on the line after the marker.
- Frontmatter that is empty, or only comments, is checked as an empty mapping,
  so its required keys are reported instead of a wrong type.
- A frontmatter finding has a line when the key above it is followed by a
  comment, an anchor and a tag, inside a list in a list (`- - k: 1`), and for a
  key that YAML writes otherwise than its name, such as `'it''s'` or `1.0`. The
  line of a list element is the one its value starts on.
- A null frontmatter key is `""`, and a block scalar (`|`) on the last line of the
  frontmatter keeps its line break, as in the TypeScript package.
- Frontmatter strings: `minLength` and `maxLength` count code points, not
  UTF-16 units; `format: datetime` needs seconds; `format: emoji` rejects a
  bare digit, `#` or `*`; `format: ulid` rejects a first character above `7`.
- An array above its `maxItems` gives that one finding, not one more for each
  bad item, and a `type: integer` field that holds no number names the expected
  type as a number.
- A number in a finding's message or a frontmatter key has the last digit
  JavaScript writes, also where two are as short (`2.9802322387695312e-8`).
- A corpus glob may start with `./`, which matched nothing, and may have an
  empty choice (`a{,b}.md`).
- `select`: a `^id` under fenced code selects all of the code, also past a blank
  line or a `# comment` in it; a `^id` inside fenced code is not a marker; and
  one on or right under a heading does not take in the text above the heading.

## [0.10.3](https://github.com/osdlc/osdlc/compare/markdown-contract/v0.10.2...markdown-contract/v0.10.3) - 2026-12-24

### Other

- updated the following local packages: markdown-link

## [0.10.2](https://github.com/osdlc/osdlc/compare/markdown-contract/v0.10.1...markdown-contract/v0.10.2) - 2026-12-24

### Other

- update Cargo.toml dependencies

## [0.10.1](https://github.com/osdlc/osdlc/compare/markdown-contract/v0.10.0...markdown-contract/v0.10.1) - 2026-12-13

### Other

- update Cargo.toml dependencies

## [0.10.0](https://github.com/osdlc/osdlc/compare/markdown-contract/v0.5.0...markdown-contract/v0.10.0) - 2026-12-13

### Added

- `any_order` and `any_order_with` build an `anyOrder` group: sections that fill
  one position of a level in any order among themselves, each at most once. New
  types `AnyOrderSpec`, `AnyOrderMember` and `AnyOrderOpts`, and the YAML
  `anyOrder:` body node. A repeatable member, an empty group or a `one_of`,
  `gap` or group as a member panics with `contract/any-order-member`.
- `SectionOpts::extra_blocks` (`ExtraBlocks::Ignore`, the default, or
  `ExtraBlocks::Error`; YAML `extraBlocks:` on a `section` or `oneOf` node)
  reports each block no content leaf reads as `structure/extra-block`, a new
  finding id. HTML, thematic breaks and footnote definitions are never extra.
- `LeafSpec::label` and the builder `LeafSpec::labelled` select the block after
  a label paragraph; `labelled` panics with `contract/leaf-label` on a label
  that is empty once read. YAML `label:` on `table:`, `list:` and `code:` leaves.
- `LeafSpec::or_none` (field and builder) accepts a paragraph such as `None.`
  in place of a list or table; the builder panics with `contract/leaf-or-none`
  on an empty list or a word that is empty once read. YAML `orNone:` on `list:`
  and `table:` leaves.
- `BlockNode::leaf_kind`, `BlockNode::kind_name` and `BlockKind::as_str`.
- `ListMarker` and `ListMarker::as_char`.
- `DocTree::source`: the whole text the tree was parsed from, frontmatter
  included, which every `pos.line` counts.

### Changed

- **Breaking:** `BlockNode` gains the variants `Quote`, `Html`, `ThematicBreak`
  and `FootnoteDefinition`: a section's `blocks` hold every top-level node under
  its heading. An exhaustive `match` on `BlockNode` needs arms for them.
- **Breaking:** `BlockNode::List` gains a `marker` field (`ListMarker`). A
  `BlockNode::List { .. }` built by hand, or a pattern that names every field
  without `..`, must add it.
- **Breaking:** `ListItem` gains the fields `raw` (the item's source after its
  marker and checkbox) and `items` (its nested items). A `ListItem` struct
  literal must set them.
- **Breaking:** `LeafSpec` gains the fields `label` and `or_none`. A `LeafSpec`
  struct literal must set them; `LeafSpec::new` and the kind builders
  (`LeafSpec::list`, `table_with` and the others) set them to `None`.
- **Breaking:** `SectionOpts` gains the field `extra_blocks`. A struct literal
  that does not end in `..Default::default()` must set it.
- **Breaking:** `DocTree` gains the field `source`. A `DocTree` struct literal
  must set it.
- **Breaking:** `Spec` gains the variant `AnyOrder`. An exhaustive `match` on
  `Spec` needs an arm for it.
- **Breaking:** `requires` and `forbids` (and the YAML `requires:` and
  `forbids:`) read the text of block quotes, each paragraph on its own line, so
  a forbidden phrase in a quote now gives `text/forbids`. `text_rule` (the YAML
  `requires:` and `forbids:` on `body:`) also reads footnote definitions; a
  section's rules do not.
- A leaf without an anchor reads the section's first block of a leaf kind, so a
  quote or an HTML comment before it does not hide it.

### Removed

- **Breaking:** `BlockNode::kind()`. Use `BlockNode::leaf_kind()`, which
  returns `None` for the kinds no leaf can name, or `BlockNode::kind_name()` for
  the name of any block.

## [0.5.0](https://github.com/osdlc/osdlc/compare/markdown-contract/v0.4.5...markdown-contract/v0.5.0) - 2026-12-07

### Other

- strict-order fix, section-unknown, finding sections, DocTree.source, file-free compile ([#1230](https://github.com/osdlc/osdlc/pull/1230))
- release

## [0.4.6](https://github.com/osdlc/osdlc/compare/markdown-contract/v0.4.5...markdown-contract/v0.4.6) - 2026-12-06

### Other

- update Cargo.toml dependencies

## [0.4.5](https://github.com/osdlc/osdlc/compare/markdown-contract/v0.4.4...markdown-contract/v0.4.5) - 2026-11-22

### Other

- updated the following local packages: markdown-link

## [0.4.4](https://github.com/osdlc/osdlc/compare/markdown-contract/v0.4.3...markdown-contract/v0.4.4) - 2026-11-20

### Other

- migrate the markdown-contract family ([#892](https://github.com/osdlc/osdlc/pull/892))

## [0.4.3](https://github.com/osdlc/osdlc/compare/markdown-contract/v0.4.2...markdown-contract/v0.4.3) - 2026-11-10

### Other

- update Cargo.toml dependencies

## [0.4.2](https://github.com/osdlc/osdlc/compare/markdown-contract/v0.4.1...markdown-contract/v0.4.2) - 2026-11-08

### Other

- updated the following local packages: markdown-link

## [0.4.1] - 2026-11-05

### Changed

- Uses markdown-link 0.8 (was 0.7). markdown-contract uses markdown-link only
  inside, so its API is unchanged. A crate that also uses markdown-link 0.8
  now builds one copy instead of two.

## [0.4.0] - 2026-11-04

The first release on crates.io. 0.3.2 below was never published.

### Added

- `select`: pick part of a note the way an Obsidian link fragment does.
  `heading` and `heading_range` read a selector (`Heading`, `Parent#Child`,
  or a heading whose text holds `#`), `heading_path` and `heading_path_range`
  a path already split, `block` and `block_range` a `^block-id`, and
  `fragment` and `fragment_range` any of these or none. `atx_heading` reads
  one heading line. Every heading counts, the first H1 included, and a
  heading inside fenced code does not.
- `DocTree::section_by_heading_path`, `DocTree::section_by_selector` and
  `DocTree::block_range_by_id`, the same selection on a parsed document, as a
  byte range in `DocTree::body`.
- `DocTree::block_by_id` and `SectionNode::block_by_id`: the projected block
  bound to a `^block-id`.
- `BlockNode::range()`: a block's bytes in `DocTree::body`.
- A dependency on `markdown-link`, whose fence lexer `select` uses.

### Changed

- Breaking: `SectionNode` has a new public field, `range`, and each
  `BlockNode` variant a new field, `range`, so code that builds them with a
  struct literal must set it. `range` is the bytes of the section (its
  heading line to the next heading that closes it) or block in
  `DocTree::body`; the root section's range is the whole body.

### Fixed

- Under strict order, an unknown section no longer makes a later optional
  section, or a repeat of a filled repeatable section, `structure/section-order`,
  with or without a `gap()` ahead. A declared section for a slot that unknown
  sections skipped sends the check back to where they started, unless a declared
  section has filled a slot since. Under `allow_unknown: true` a gap no longer
  counts those unknown sections. Under `allow_unknown: false` the walk goes back
  only when no gap took them. This matches the `@osdlc/markdown-contract` fix,
  and corpus fixtures v39 and v39a cover it in both engines.

## [0.3.2] - Unreleased

The first release as `markdown-contract`, in step with
`@osdlc/markdown-contract` 0.3.2. The shared corpus in
`packages/ts/markdown-contract/corpus/` checks the crate against the package:
for every fixture YAML can express, the same number of findings, the same ids
in order, and the same level, line and hint where a fixture records them. The
README lists what the crate does not share with the package.

### Added

- The Rust engine: YAML contracts (`mcVersion: 2`), the programmatic contract
  builders, `validate`, and the folder runner (`run_corpus`, and
  `run_corpus_dir` with the `native` feature).
- The `native` feature, on by default. Build with `default-features = false`
  for `wasm32-unknown-unknown`.
- `extract_vault_refs`, which lists the wikilinks and embeds in a text.
- An example, `examples/validate.rs`.
