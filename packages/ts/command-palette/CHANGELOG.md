# @osdlc/command-palette

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0] - 2026-12-26

### Added

- c3faf5b: `onBeforeAct` for `useCommandPalette`, called before Enter or an arrow key acts, so that a debounced search can bring its rows up to date first.

### Changed

- c3faf5b: which row of `useCommandPalette`, and so of `DsCommandPalette`, is active in three cases.

  - A row the person moved to stays active when ranked rows change. With `filter: 'none'` or a ranker, results that arrived later used to move the active row back to the top, so Enter chose a row the person had not picked. Now a row reached by arrow key or pointer stays active wherever the new rows put it. A new query, another scope or reopening starts from the top hit again.
  - A palette mounted already open starts on its first row. It used to have no active row, and Enter did nothing. An `activeKey` or `query` you pass in is kept. `DsCommandPalette` already did this.
  - A finger that moves over a row, as when scrolling the list, no longer makes it active. A tap still chooses it.

## [0.1.0] - 2026-12-24

First public release. The behaviour of a command palette, without markup or styling.

### Added

- `@osdlc/command-palette`: filtering, active-row movement, scope chips, result-count text, async
  sources, a registry of claims and recents, in plain TypeScript.
- `@osdlc/command-palette/vue`: `useCommandPalette` and `createPaletteContributions` for Vue 3.
