# @osdlc/markdown-jira

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `toAdf(markdown, { localId })`: an Atlassian Document Format `doc`, built with `marklassian`.
  One pass, driven by what each ADF container may hold, moves a disallowed child out of its
  container, split around it, so the result is schema-valid. A list or task item whose every
  child moves out stays, emptied. A heading in a list item or quote becomes a bold paragraph, an
  empty cell gets an empty paragraph, formatted link text keeps its marks with any tag in it
  kept as written, an `<adf>` tag is kept as text, and HTML blocks are dropped.
- The `markdown-jira` CLI: `[<in.md>] [-o <out>]`. `pnpm run bundle` builds it into
  `dist/to-adf.mjs`.
