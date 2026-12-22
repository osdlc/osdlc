# @osdlc/frontmatter-edit

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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
