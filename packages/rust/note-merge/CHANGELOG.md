# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.2](https://github.com/osdlc/osdlc/compare/note-merge/v0.1.1...note-merge/v0.1.2) - 2026-12-31

### Other

- update Cargo.lock dependencies

## [0.1.1](https://github.com/osdlc/osdlc/compare/note-merge/v0.1.0...note-merge/v0.1.1) - 2026-12-28

### Other

- lift the release hold, now that 0.1.0 is on crates.io

## [0.1.0] - 2026-12-27

### Added

- `merge_notes`: a three-way merge of two versions of a Markdown note. It gives
  one note with a list of what each side changed, or a conflict with both
  versions, the base and the reason for each clash.
- `merge_fields`, `FieldRules` and `FieldRule`: the merge by key that front
  matter uses, for records that are not notes.
- The `note-merge` program, a Git merge driver.
