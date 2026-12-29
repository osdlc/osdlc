# @osdlc/dossier

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.3] - 2026-12-29

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.29.0

## [0.1.2] - 2026-12-28

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.28.0

## [0.1.1] - 2026-12-25

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.27.0
  - @osdlc/typed-git@0.25.3

## [0.1.0] - 2026-12-23

First public release, as `@osdlc/dossier`. It asks a repository about its code from the command
line, over MCP and over local HTTP, on `@osdlc/code-index` indexes.

Every export is `@experimental`. The README lists them.

### Added

- The `dossier` command: `index`, `repos`, `brief`, `imports`, `importers`, `search`, `symbol`,
  `def`, `refs`, `callers`, `callees`, `mcp` and `serve-api`. Each takes `--json`.
- The index directory is `--index-dir`, then `$DOSSIER_INDEX_DIR`, then the nearest `.dossier/`
  above the working directory.
