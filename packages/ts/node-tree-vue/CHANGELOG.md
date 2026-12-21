# @osdlc/node-tree-vue

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

First public release. `@osdlc/node-tree-vue` is a Vue 3 tree that opens one level at a time over a
paged node source. It has a branch cache, a multi-root scope with partial failure, programmatic
reveal, and a pane with keyboard navigation, truncation rows and windowed rendering. The transport
is injected, so the package knows no host.

### Added

- `useNodeTree`, `defineNodeSource` and the `NodeTreePane` component. They fetch one level at a
  time, cache each branch, invalidate when the scope changes, and invalidate one branch or one
  item. A refresh keeps the expansion. The pane has section headers, child-count badges and
  roving-tabindex keyboard navigation.
- `useScopedRead` with `defineScopedCommand`, `scopeSignature`, `resolveFanOutStrategy` and
  `setFanOutPolicy`. They read each scope item on its own, so one failing item does not blank the
  rest.
- `useMarkerRollup` and `NodeTreeMarker`. They fold the markers of addresses into their ancestor
  folders without loading any branch.
- `reveal`, `nextMarked` and `previousMarked`. They expand the ancestors, page past a truncation
  row and focus the target, or step through the marked addresses and wrap.
- `defineStaticSource` with `entriesFromPaths`, `entriesFromTree`, `parentOfPath` and
  `compareKindThenLabel`. They make a source over entries held in memory.
- Windowed rendering for long lists through `virtualizeAt`, an `asideClick` option with an
  `activate-aside` event, and a `cursor` event with `focusNode` and `rowBox`.
- A build to `dist/` with declarations, and `@osdlc/node-tree-vue/style.css`.
- Stability tiers. `useNodeTree`, `defineNodeSource` and `NodeTreePane` are stable on the 0.x line.
  All other exports are `@experimental`. The README lists them, and a test compares the list with
  the tags.
- `examples/`, one runnable test for each value export.

### Changed

- The package reads `--ds-*` CSS variables, where the source read `--d-*`. The built-in fallbacks
  are the same. The README lists the 18 variables.
- `invalidate` and `invalidateItem` keep the rows of a visible branch on screen while they read it
  again. A re-read of a branch that is already shown puts no spinner on its row. If a re-read
  fails, the last listing stays above its error row. A retry of a branch whose read failed is a
  load, not a re-read.
- The list takes `role="tree"` only when it holds a tree item, and it is always focusable. The error
  text of a row uses the warning ink.
- `branchKey` is not exported.

### Fixed

- `reveal` waits for a branch read that is already in flight. Before, it could resolve `false`
  before the branch arrived.
- A root fan-out run that started before `invalidate` or `invalidateItem` no longer overwrites the
  newer direct read of that root.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.1.13] - 2026-11-17 (unpublished)

#### Changed

- The list takes `role="tree"` only when it holds a tree item, and is always focusable.

#### Fixed

- A row's error text uses the warning ink.

### [0.1.12] - 2026-11-02 (unpublished)

#### Added

- Opt-in handling of the middle button and modified clicks on a row (`asideClick`,
  `activate-aside`).

### [0.1.11] - 2026-10-30 (unpublished)

#### Changed

- `invalidate` and `invalidateItem` keep a visible branch's rows on screen while they re-read it.

#### Fixed

- `reveal` waits for a branch read already in flight.
- A root fan-out run that started before an invalidation no longer overwrites the newer direct read.

### [0.1.10] - 2026-10-22 (unpublished)

#### Added

- Exports `compareKindThenLabel` and `parentOfPath`.

### [0.1.9] - 2026-10-06 (unpublished)

#### Fixed

- The pane sets its own `box-sizing`.

### [0.1.8] - 2026-10-06 (unpublished)

#### Added

- `entriesFromTree`, which builds static-source entries from nested nodes.

### [0.1.7] - 2026-10-05 (unpublished)

#### Fixed

- A newer `reveal` supersedes an older one; a flat static source keeps input order; a repeated
  static address is dropped.

### [0.1.6] - 2026-10-05 (unpublished)

#### Added

- `useMarkerRollup`, `NodeTreeMarker`, `reveal`, `nextMarked`, `previousMarked`,
  `defineStaticSource` with `entriesFromPaths`, and a `cursor` event with `focusNode` on the pane.

### [0.1.5] - 2026-10-05 (unpublished)

#### Fixed

- Keyboard focus and user-opened folders are kept across a re-read of cached copies.

### [0.1.4] - 2026-10-05 (unpublished)

#### Added

- Windowed rendering for long lists: only the rows near the viewport mount.

### [0.1.3] - 2026-09-28 (unpublished)

#### Fixed

- Window and sidebar fidelity; keyboard focus survives a scroll that unmounts the focused row.

### [0.1.2] - 2026-09-07 (unpublished)

#### Fixed

- A fetch invalidated while in flight is discarded instead of overwriting its replacement.

### [0.1.1] - 2026-09-03 (unpublished)

#### Fixed

- 11 defects found in a review of the package.

### [0.1.0] - 2026-08-22 (unpublished)

#### Added

- Initial version: a lazily-expanding Vue 3 tree over a paged node source with branch caching,
  scoped multi-root fan-out, keyboard navigation and truncation rows.
