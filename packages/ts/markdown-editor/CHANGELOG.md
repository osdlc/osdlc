# @osdlc/markdown-editor

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

The versions before 0.7.2 were never published; their entries are rebuilt from the git history.

## [Unreleased]

## [0.7.4] - 2026-12-28

### Changed

- Updated dependencies:
  - @osdlc/markdown-render@0.8.8

### Fixed

- 7b286c0: `blockAt` finds the block when the position is right after its last character, and so do the `block` and `rects.block` of `anchorContext` and `readAnchors`. They gave null there, which is where the cursor sits while typing.

## [0.7.3] - 2026-12-23

### Changed

- 09dd96f: Fixed:

  - The "Add column" bar on a table with no closing pipes adds the column. It did nothing.
  - A transclusion pill opens the heading or block its link names now. After an edit to the fragment it opened the old one.
  - `outline` from `useMarkdownEditor` lists every heading of a long note. It stopped where CodeMirror's background parse does, about 100,000 characters past the viewport. `getOutline` returns the same list.
  - `cursorLine`, `commandStates`, `modeForced` and `anchors` are right after a `flush: 'sync'` watcher changes or closes the editor.
  - An edit that a host's own update listener makes stays. The `doc` sync undid it.
  - Completing a heading that holds a link, a `[`, a `]` or a `|` links it by its words, without those characters, so the wikilink works.
  - `heading.clear`, and a heading command that turns a heading back to text, take the closing `##` and all the space after the opening marks.
  - The list commands put the marker inside a quote or callout (`> - text`), not before its `>`.
  - `block.code` and `block.details` leave out the next line when the selection ends at its start, and `block.code` uses a longer fence around text that holds one.
  - `block.callout` run again after a whole-line selection takes the callout off. It added a second one.
  - A heading, list or block command and `insert.hr` act once on a line that holds several cursors.
  - `insertAttachments`, `setLinkAt` and `removeLinkAt` do nothing in a read-only editor.
  - `anchorContext` reports the last cell, not one past it, for a cursor past the spaces after a table row's closing pipe.
  - `toCodeMirrorKey` reads a chord on the plus key, such as `mod++`. It threw.
  - A callout named `constructor` gets the default accent.
  - A code fence's language label is drawn once when a very long line splits the viewport.
  - In a note with more than 500 `<details>` blocks, one the user opened stays open.

  The docs now say that callout and code-fence line styling is for live mode only, and that a CSV paste fills cells too.
- Updated dependencies:
  - @osdlc/markdown-render@0.8.6

## [0.7.2] - 2026-12-19

First public release. `@osdlc/markdown-editor` is an Obsidian-style live-preview markdown editor for
CodeMirror 6, with a Vue 3 wrapper. Every live-preview decision comes from the Lezer markdown syntax
tree, and every command edits by replacing exact ranges, so bytes outside a change stay untouched.

The first release names its API tiers: the items listed in the README are stable, and every other
export is tagged `@experimental`. The decoration builders, the block-widget field, the redraw effect
and a few probes are no longer exported, and two names changed before release: `save` is now
`saveDocument` and `Rect` is now `AnchorRect`. `@codemirror/state`, `@codemirror/view`,
`@codemirror/language` and `@lezer/common` are peer dependencies, and `katex` and `mermaid` are
optional peers.

### Fixed

- Wikilink completions are listed inside an existing link.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.7.1] - 2026-11-05 (unpublished)

#### Fixed

- Backspace on an empty list item removes the marker and leaves the list.

### [0.7.0] - 2026-11-02 (unpublished)

#### Changed

- Breaking: the editor no longer binds `Mod-/`. Added `toChordRows` and `NOTE_FIND_CHORDS` for a
  host's shortcut list.

### [0.6.2] - 2026-11-01 (unpublished)

#### Fixed

- Small fixes from a code sweep.

### [0.6.1] - 2026-10-31 (unpublished)

#### Fixed

- Fixes for live-preview crashes, anchors, outline text and pasted line endings.

### [0.6.0] - 2026-10-31 (unpublished)

#### Changed

- Breaking: the theme reads `--markdown-*` variables (were `--obsmd-*`) and widgets carry the
  `.markdown-render` class (was `.obsidian-md`).

### [0.5.2] - 2026-10-30 (unpublished)

#### Fixed

- Fixes for block commands, link commands and completion.

### [0.5.1] - 2026-10-19 (unpublished)

#### Added

- `tablePadding` option: an edited table is padded when the cursor leaves it.

### [0.5.0] - 2026-10-19 (unpublished)

#### Changed

- Breaking: renamed `obsidianSyntax` and `obsidianSyntaxFor` to `markdownSyntax` and
  `markdownSyntaxFor`, `obsidianKeymap` to `markdownKeymap` and `obsidianCompletion` to
  `markdownCompletion`.

### [0.4.0] - 2026-10-19 (unpublished)

#### Changed

- Breaking: renamed `obsidianEditorExtensions` to `markdownEditorExtensions`,
  `ObsidianEditorOptions` to `MarkdownEditorOptions`, `obsidianEditorTheme` to `markdownEditorTheme`
  and `useObsidianEditor` to `useMarkdownEditor`.

### [0.3.1] - 2026-10-18 (unpublished)

#### Added

- Embeds render through the renderer's embed pass.

### [0.3.0] - 2026-10-18 (unpublished)

#### Changed

- Breaking: tables edit cell by cell by default (`tableEditing: 'cell'`).

### [0.2.20] - 2026-10-18 (unpublished)

#### Fixed

- Markdown scanning uses the shared scanners.

### [0.2.19] - 2026-10-17 (unpublished)

#### Fixed

- Table string handling comes from the published `@osdlc/gfm-table`.

### [0.2.18] - 2026-10-08 (unpublished)

#### Added

- The markdown extension follows the shared tag and wikilink rules.

### [0.2.17] - 2026-10-07 (unpublished)

#### Added

- Markdown dialect extensions shared with the renderer.

### [0.2.16] - 2026-10-05 (unpublished)

#### Added

- Edit mode alongside source and read.

### [0.2.15] - 2026-10-04 (unpublished)

#### Added

- In-cell table editing, hover bars, cell ranges and clipboard.

### [0.2.14] - 2026-10-04 (unpublished)

#### Added

- Table editing features.

### [0.2.13] - 2026-09-13 (unpublished)

#### Added

- `setNoteFindings` and `clearNoteFindings` mark validation findings on their lines.

### [0.2.12] - 2026-09-11 (unpublished)

#### Added

- Completion rows show an icon for the kind of embed.

### [0.2.11] - 2026-09-10 (unpublished)

#### Added

- `vim` option, the `vimModeListener` helper and the `VimMode` type.

### [0.2.10] - 2026-09-08 (unpublished)

#### Added

- Mermaid blocks can be edited with a live preview.

### [0.2.9] - 2026-09-08 (unpublished)

#### Fixed

- Markdown styling pass.

### [0.2.8] - 2026-09-06 (unpublished)

#### Fixed

- Optional properties no longer carry an explicit undefined.

### [0.2.7] - 2026-09-06 (unpublished)

#### Fixed

- Fixes for problems hosts reported.

### [0.2.6] - 2026-09-05 (unpublished)

#### Fixed

- Editor bug fixes found by rating.

### [0.2.5] - 2026-09-05 (unpublished)

#### Fixed

- Editor bug fixes.

### [0.2.4] - 2026-09-03 (unpublished)

#### Fixed

- Faster decoration building and opening of large documents.

### [0.2.3] - 2026-09-03 (unpublished)

#### Fixed

- Fixes from review.

### [0.2.2] - 2026-09-03 (unpublished)

#### Added

- Slash menu over the command catalogue, details toggles and sanitized HTML widgets.

### [0.2.1] - 2026-09-02 (unpublished)

#### Fixed

- Fixes from review of the engine.

### [0.2.0] - 2026-09-02 (unpublished)

#### Changed

- Breaking: the built-in live-preview features run on the plugin contract and a command catalogue
  with a derived keymap. Math, mermaid, attachment paste and drop, and the large-file guard are
  added.

### [0.1.7] - 2026-09-01 (unpublished)

#### Fixed

- Fixes from review of the foundations.

### [0.1.6] - 2026-09-01 (unpublished)

#### Added

- Plugin-contract seams and decoration benchmarks.

### [0.1.5] - 2026-09-01 (unpublished)

#### Added

- Swap-writer guarantee (bytes outside a command's changed ranges stay untouched), line-separator
  framing and the anchor context for overlays.

### [0.1.4] - 2026-08-25 (unpublished)

#### Added

- One in-note find across reading, live and source views (`setNoteSearch`, `stepNoteSearch`,
  `clearNoteSearch`).

### [0.1.3] - 2026-08-23 (unpublished)

#### Added

- `scrollLineToTop` scrolls a line to the top of the viewport, for restoring a reader's place.

### [0.1.2] - 2026-08-22 (unpublished)

#### Fixed

- Text inputs inside the editor behave like native text inputs.

### [0.1.1] - 2026-08-22 (unpublished)

#### Fixed

- Hardening for HTML handling, accessibility and large notes.

### [0.1.0] - 2026-08-22 (unpublished)

#### Added

- The editor: a CodeMirror 6 live preview over the Lezer markdown tree, with write operations and a
  Vue 3 wrapper.
