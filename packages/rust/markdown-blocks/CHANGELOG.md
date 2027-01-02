# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

First release, the Rust twin of `@osdlc/markdown-blocks` 0.1.0.

- `classify_lines`: the block kind of every line, the block quotes and list
  items around it, where its text starts past their markers, and whether it is
  a lazy continuation line. CommonMark 0.31.2's block phase, with GFM tables
  and a frontmatter block, which `Options` turns off.
- `Rules::SkillExport`: fences one line at a time with no containers, as
  `markdown-link`'s `SkillExport` rules read them.
- `lines`: an iterator over the lines with their text, byte range and
  `LineInfo`, leaving out the kinds asked for.
