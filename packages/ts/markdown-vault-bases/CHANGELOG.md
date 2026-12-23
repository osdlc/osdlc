# @osdlc/markdown-vault-bases

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.1]

First public release, as `@osdlc/markdown-vault-bases`. It was `@osdlc/markdown-vault-query`, which
was never published; the code is the same, and the version keeps its history.

The package runs Obsidian Bases (`.base`) files against a folder of Markdown notes, in memory. It
parses a base, evaluates its filters, formulas, views and summaries, and returns rows, groups and
summaries. It has a `markdown-vault-bases` command with `query`, `filter`, `check` and `views`.

Every export is `@experimental`. The README lists them.

### Changed

- The vault comes from `@osdlc/markdown-corpus` (was `@osdlc/markdown-vault`).
- The package is built to `dist/` and installs a `markdown-vault-bases` bin that runs the built
  code. The `dev link` hand-off to a checkout is gone.
- Requires Node 22 or later.
