# @osdlc/vault-graph-core

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.2] - 2026-12-27

### Changed

- Updated dependencies:
  - @osdlc/markdown-link@0.13.0
  - @osdlc/markdown-corpus@0.3.3

## [0.1.1] - 2026-12-24

### Added

- `buildGraph(notes, { attachments })`: a nodes-and-edges graph from note facts, with a node for
  each linked attachment and each unresolved target.
- `buildIndex`, `resolveTarget` and `normalizeTarget`: link resolution as the `markdown-link`
  crate's `LinkIndex` does it.
- `trimFrontmatter`, `extractFrontmatterLinks` and `deriveType`: frontmatter for the graph's nodes
  and links.
- `fromVaultIndex`: `buildGraph`'s input from an `@osdlc/markdown-corpus` index.
