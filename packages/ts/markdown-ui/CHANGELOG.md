# @osdlc/markdown-ui

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

The versions before 0.6.0 were never published; their entries are rebuilt from the git history.

## [Unreleased]

## [0.7.4] - 2026-12-31

### Changed

- ac42b18: on a touch screen the view mode switch, the outline's rows and the frontmatter heading take a tap over 44 pixels.
- Updated dependencies:
  - @osdlc/ui@0.19.0

## [0.7.3] - 2026-12-28

### Changed

- Updated dependencies:
  - @osdlc/markdown-editor@0.7.4
  - @osdlc/markdown-render@0.8.8
  - @osdlc/ui@0.18.0

### Fixed

- a5ad3b4: in the edit modes, the `outline` event of `MdSurface` lists every heading of a long note, and `scrollToHeading` finds each of them by its text. Both stopped about 100,000 characters past the visible part. The later headings come in a second `outline` event, a moment after the first.

## [0.7.2] - 2026-12-27

### Changed

- Updated dependencies:
  - @osdlc/ui@0.17.0
  - @osdlc/markdown-render@0.8.7

## [0.7.1] - 2026-12-26

### Changed

- f02ac25: the 24 exports whose doc comment was only `@experimental` now have a description, among them `createMdCachedProvider`, `useMarkdownFind` and `useMarkdownCommands`. No code changed.
- Updated dependencies:
  - @osdlc/ui@0.16.0

## [0.7.0] - 2026-12-25

### Changed

- 2601877: Match and label keyboard shortcuts with [TanStack Hotkeys](https://tanstack.com/hotkeys), behind the same `matchChord` and `chordHint`. Shortcuts now also work on layouts without Latin letters (Ctrl+K on a Russian keyboard), on layouts that need Shift to type a symbol (`/` on a German one, and digits on a French one, with or without Shift). `mod++` now also matches where typing `+` needs Shift. In `@osdlc/app-frame` keybindings, when one press matches the chords of two commands, the one that names Shift exactly as held is preferred. No shortcut matches while an input method is composing. macOS labels list the modifiers in Apple's order: `⇧⌘P`, not `⌘⇧P`. Windows and Linux labels put Alt before Shift: `Ctrl+Alt+Shift+K`. The markdown toolbar's key chips follow: `mdChordKeys` now takes the OS. `@tanstack/hotkeys` is a new dependency of `@osdlc/ui`.
- 9700093: The board's shortcuts and the find bar's `mod+f` are matched by [TanStack Hotkeys](https://tanstack.com/hotkeys), so they also work on layouts without Latin letters, such as Ctrl+Z on a Russian keyboard. The board no longer takes a chord with an extra Shift or Alt, such as Ctrl+Shift+A, or with Ctrl and Cmd together. `@tanstack/hotkeys` is a new dependency of `@osdlc/json-canvas-vue`.
- Updated dependencies:
  - @osdlc/ui@0.15.0

## [0.6.2] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/markdown-editor@0.7.3
  - @osdlc/markdown-render@0.8.6
  - @osdlc/markdown-render-vue@0.8.2
  - @osdlc/ui@0.14.0

### Fixed

- 269fd90: the live editor opens in a host's dev server. Vite pre-bundled `@osdlc/markdown-editor` with a second `@codemirror/state`, so the editor threw "Unrecognized extension value in extension set" and never mounted. The layer now excludes it from pre-bundling.

## [0.6.1] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/frontmatter-lossless@1.1.3
  - @osdlc/ui@0.13.0

## [0.6.0] - 2026-12-23

First public release. `@osdlc/markdown-ui` is a Nuxt layer for markdown surfaces: reading, live
editing and source over one note body, with the toolbar, overlays and find chrome around it, built
on `@osdlc/markdown-editor` and `@osdlc/markdown-render`.

### Added

- `MdSurface` (read, live and source over one note body), `MdViewer`, `MdModeToggle` and the
  editor plugin environment (`MarkdownPlugin`).
- The editing chrome: `MdToolbar`, `MdInsertMenu`, `MdBubbleMenu`, `MdLinkPopover`,
  `MdTableMenu`, `MdFindBar`, `MdOutline`, `MdHoverPreview` and `MdFrontmatterPanel`.
- `useMarkdownCommands`, `useMarkdownAnchors`, `useMarkdownFind` and `useMarkdownPlugins`, the
  command, anchor, find and plugin windows over the editor.
- In-cell table editing, live preview for a mermaid fence, editor settings (vim mode), and a
  `tagDialect` prop on `MdEditorPane`.
- `createMdCachedProvider`, a provider that batches link resolution over a host's async reads.
- The `--markdown-*` theme bridge in `markdown-ui.css`, which imports the reading styles from
  `@osdlc/ui/app/assets/css/reading.css`.

### Changed

- Every public export is `@experimental` in this first release.
- The layer extends `@osdlc/ui` and uses its `Ds` names (`DsIconButton`, `useDsTheme`, `--ds-*`
  tokens).
- The package has no `exports` map, because a Nuxt layer is loaded by path. Import by path, for
  example `@osdlc/markdown-ui/app/utils/mdTypes` for a type, or `@osdlc/markdown-ui/src/index.ts`
  for the Nuxt-free entry that was `./api`. Stylesheets are at `app/assets/css/`.
- The layer ships as source, in the Nuxt layer shape: `main` is `nuxt.config.ts`, and `nuxt`,
  `vue`, `@nuxt/ui` and `tailwindcss` are peers. `@codemirror/language` and `@lezer/common` are
  peers too, as `@osdlc/markdown-editor` 0.7 asks.
- Stories, the playground and the tests do not ship.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.3.5] - 2026-11-26 (unpublished)

#### Added

- `reading.css`, the reading styles split out of `markdown-ui.css`, importable on its own as
  `css/reading.css`.

### [0.3.4] - 2026-11-25 (unpublished)

#### Fixed

- Status text uses the AA-contrast ink tokens.

### [0.3.3] - 2026-11-21 (unpublished)

#### Changed

- The renderer comes from npm: `@osdlc/markdown-render` and, for the Vue components that were its
  `./vue` entry, `@osdlc/markdown-render-vue`. The layer aliases `@osdlc/markdown-render-vue` to its
  own copy in a production build, so a host and the layer share one set of `provide`/`inject` keys.

### [0.3.2] - 2026-10-31 (unpublished)

#### Fixed

- Find counts stay current after an edit and after a switch to another note.
- Fixes to frontmatter handling and link editing from a bug sweep.

### [0.3.1] - 2026-10-30 (unpublished)

#### Fixed

- Applying the link popover keeps a markdown link title.
- On a read-only document, `mdApplyLinkAtCursor` and `mdRemoveLinkAtCursor` return `false` and
  change nothing, and the link popover hides its inputs.

### [0.3.0] - 2026-10-19 (unpublished)

#### Changed

- Breaking: the theme contract is `--markdown-*` (was `--obsmd-*`) and the root class is
  `.markdown-render` (was `.obsidian-md`). `renderOptions` is typed `MarkdownRenderOptions`.
  `mdCanvasRenderer()` has id `markdown-render` (was `obsidian-md`).

### [0.2.0] - 2026-10-18 (unpublished)

#### Changed

- Breaking: `MdSurface` `tableEditing` defaults to `'cell'` (was `'source'`). Pass
  `tableEditing="source"` to keep the old behaviour.

### [0.1.29] - 2026-10-18 (unpublished)

#### Added

- `MdEditorPane` takes a `tagDialect` prop, the tag rule its live preview uses.

### [0.1.28] - 2026-10-17 (unpublished)

#### Changed

- Frontmatter handling comes from the released `@osdlc/frontmatter-lossless`.

### [0.1.27] - 2026-10-10 (unpublished)

#### Added

- Rendered mode shows embeds as they were in a snapshot.

### [0.1.26] - 2026-10-06 (unpublished)

#### Fixed

- Frontmatter splitting and saving keeps CRLF line endings.

### [0.1.25] - 2026-10-04 (unpublished)

#### Added

- In-cell table editing in every editable `MdSurface`.

### [0.1.24] - 2026-10-04 (unpublished)

#### Added

- Cell ranges and clipboard for table cell editing.

### [0.1.23] - 2026-10-04 (unpublished)

#### Added

- In-cell table editing with hover bars.

### [0.1.22] - 2026-09-30 (unpublished)

#### Added

- Snapshot notes render through `MdViewer`.

### [0.1.21] - 2026-09-13 (unpublished)

#### Added

- Inline validation markers in the entity body editor.

### [0.1.20] - 2026-09-13 (unpublished)

#### Fixed

- Dev prebundling settings the layer hands to its hosts.

### [0.1.19] - 2026-09-11 (unpublished)

#### Added

- Transclusion embeds show the kind icon in the fold header.

### [0.1.18] - 2026-09-10 (unpublished)

#### Added

- A Related tab showing everything a note reaches.

### [0.1.17] - 2026-09-10 (unpublished)

#### Added

- Editor settings: vim mode and a toolbar toggle.

### [0.1.16] - 2026-09-08 (unpublished)

#### Added

- Live preview for an active mermaid fence.

### [0.1.15] - 2026-09-08 (unpublished)

#### Changed

- Markdown styling pass: no H1 underline, one heading scale.

### [0.1.14] - 2026-09-06 (unpublished)

#### Fixed

- Surface plugin dedupe and read-mode invalidation.

### [0.1.13] - 2026-09-05 (unpublished)

#### Fixed

- Bug fixes reported by consumers of the layer.

### [0.1.12] - 2026-09-05 (unpublished)

#### Added

- Entity bodies are editable through a writer that cannot touch frontmatter.

### [0.1.11] - 2026-09-05 (unpublished)

#### Fixed

- The layer's test files no longer reach a consumer's type program (follow-up).

### [0.1.10] - 2026-09-05 (unpublished)

#### Fixed

- The layer's test tsconfig no longer leaks to consumers.

### [0.1.9] - 2026-09-04 (unpublished)

#### Fixed

- The toolbar's active state paints; live-preview widgets are styled; two defects from a bug sweep.

### [0.1.8] - 2026-09-03 (unpublished)

#### Changed

- Performance: a 600 KB source opens within budget; per-mode chunking, KaTeX dedupe, opt-in Shiki.

### [0.1.7] - 2026-09-03 (unpublished)

#### Added

- Canvas text nodes render through the layer.

### [0.1.6] - 2026-09-03 (unpublished)

#### Added

- Entity bodies render and edit through `MdSurface` and `MdViewer`.

### [0.1.5] - 2026-09-03 (unpublished)

#### Added

- File-backed surfaces.

### [0.1.4] - 2026-09-03 (unpublished)

#### Fixed

- The find bar on unmount and math repaint.

### [0.1.3] - 2026-09-03 (unpublished)

#### Added

- Adopted as the markdown surface for notes and bodies through `MdSurface` and `MdViewer`.

### [0.1.2] - 2026-09-03 (unpublished)

#### Added

- Editor chrome: toolbar, bubble, link and table menus, find, outline, hover, slash theme.

### [0.1.1] - 2026-09-02 (unpublished)

#### Fixed

- Review fixes for the first cut.

### [0.1.0] - 2026-09-01 (unpublished)

#### Added

- Initial layer: `MdSurface` (read, live and source), `MdViewer`, `MdModeToggle` and the editor
  plugin environment.
