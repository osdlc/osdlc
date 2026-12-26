# @osdlc/markdown-blocks

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-26

### Added

- First release: one per-line block map for markdown, and the Rust crate `markdown-blocks` as its twin.
  - `classifyLines` gives each line's kind, the block quotes and list items around it, where its text starts past their markers, and whether it is a lazy continuation line. It is CommonMark 0.31.2's block phase, with GFM tables and a frontmatter block, which the `tables` and `frontmatter` options turn off.
  - `rules: 'skill-export'` reads fences one line at a time with no containers, as `@osdlc/markdown-link`'s `'skill-export'` code rules do.
  - `lines` yields each line with its text, offsets and `LineInfo`, leaving out the kinds in `skip`.
