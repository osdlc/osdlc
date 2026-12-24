# @osdlc/frontmatter-edit

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0] - 2026-12-23

### Fixed

- d1835fe: edits that changed another key, wrote YAML that does not parse, or left wrong line breaks. The README and TSDoc are corrected too.

  - An edit whose result would not parse, or would change the value of another key, is refused with the new `FrontmatterEditError` code `InvalidResult`. Changing `a` in `{a: 1, b: 2}` deleted `b`, changing a key whose anchor another key uses left an alias to nothing, and removing a key could move an indented comment or a blank line into the block scalar above it.
  - Changing or removing both keys of `{a: 1, b: 2}` in one call works, and no longer cuts text from the lines below.
  - When an indented comment or a blank line would become part of a new value with line breaks, the new texts with line breaks in that call are printed in quotes.
  - A comment below a value whose last item is empty (`a:`, then `  k:`, then `# about b`) stays when that value changes or goes. It was cut.
  - A text of line breaks and spaces or tabs, and nothing else, is printed in quotes. Some lost a space, such as `' \n'`. A text in double quotes is printed on one line, because a line of one space in a long one turned into a backslash.
  - A key added after a last value in `|+` that ends in blank lines no longer takes one of them.
  - In a note with mixed line endings, a changed line keeps its own.
  - A block whose keys are all indented can be edited. The new lines were written with no indent, which broke the block.
  - Removing the last key together with a change to the key before it, or its removal, no longer leaves a blank line at the end of the block.
  - A new key added while the last key is removed no longer takes the blank line above that key.
  - A block added to a CRLF note, or filled in from an empty CRLF block, has CRLF on every line. Some of its lines ended in `\n`.
  - `editFrontmatter` returns a note whose block is one blank line unchanged when there is nothing to change. It cut the blank line.
  - `editYaml` keeps a byte-order mark at the start of the text when the first key changes.
  - A list whose dashes stand alone on their lines (`-` and then the item) counts for the list style, and quotes in a flow list count for the quote style.

## [0.1.0] - 2026-12-22

First public release, version 0.1.0. Every export is `@experimental`.

### Added

- `editFrontmatter(note, changes)` sets or removes top-level keys in the YAML frontmatter of a
  Markdown note. It rewrites only the lines of those keys. A key set to a value is printed in the
  list and quote style of the block. `null` removes the key and its lines. `undefined` leaves the
  key alone. A new key goes at the end of the block. A note with no frontmatter gets one. CRLF line
  endings and a byte-order mark are kept. The comment lines above a removed key stay.
- `editYaml(text, changes)` makes the same edit on the text between the fences.
- `FrontmatterChanges`, the type of the changes.
- `FrontmatterEditError` and `FrontmatterEditErrorCode`. YAML that does not parse throws the code
  `Unparseable`. A block that is not a mapping throws the code `NotMapping`.
