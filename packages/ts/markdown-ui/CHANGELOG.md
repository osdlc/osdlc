# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `MdEditorPane` takes a `tagDialect` prop, the `@osdlc/markdown-tags` rule its live preview
  tags with. `MdSurface` passes its render options' `tagDialect`, and remounts the editor pane
  when the dialect changes.

### Changed

- The renderer comes from npm, not from this repo: `@osdlc/markdown-render` `^0.8.2` and, for the
  Vue components that were its `./vue` entry, `@osdlc/markdown-render-vue` `^0.8.1`. `katex` moves
  to `^0.19.1`, the renderer's peer range. The renderer is compiled, so the layer's
  `build.transpile` lists only `@osdlc/markdown-editor`. In a production build the layer aliases
  `@osdlc/markdown-render-vue` to its own copy, so a host and the layer share one set of
  `provide`/`inject` keys.
- Follows the `@osdlc/markdown-render` renames: the `--markdown-*` theme contract and the
  `.markdown-render` root class in `markdown-ui.css`, and `MarkdownRenderOptions` for
  `renderOptions`. `mdCanvasRenderer()` now has id `markdown-render` (was `obsidian-md`); nothing
  stores the id.

### Fixed

- In live and source mode, find counts stay current after an edit and after a switch to another
  note.
- Applying the link popover keeps a markdown link's title.
- On a read-only document, `mdApplyLinkAtCursor` and `mdRemoveLinkAtCursor` return `false` and
  change nothing, and the link popover hides its inputs.

## [0.6.0] - 2026-10-10

### Added

- Backup Rendered mode shows embeds as they were in the snapshot
  ([#2913](https://github.com/sksizer/dev/pull/2913)).

## [0.5.0] - 2026-10-06

### Added

- In-cell table editing, hover bars, cell ranges and clipboard in every editable `MdSurface`
  ([#2577](https://github.com/sksizer/dev/pull/2577),
  [#2658](https://github.com/sksizer/dev/pull/2658),
  [#2708](https://github.com/sksizer/dev/pull/2708)).
- Backup snapshot notes render through `MdViewer`
  ([#2442](https://github.com/sksizer/dev/pull/2442)).

### Fixed

- Frontmatter splitting and saving keeps CRLF line endings
  ([#2751](https://github.com/sksizer/dev/pull/2751)).

## [0.4.0] - 2026-09-15

### Added

- Editor settings: vim mode and a toolbar toggle
  ([#2010](https://github.com/sksizer/dev/pull/2010)).
- Live preview for an active mermaid fence
  ([#1944](https://github.com/sksizer/dev/pull/1944)).
- A Related tab showing everything a note reaches
  ([#1974](https://github.com/sksizer/dev/pull/1974)).
- Transclusion embeds show the kind's icon in the fold header
  ([#2016](https://github.com/sksizer/dev/pull/2016)).
- Inline validation markers in the entity body editor
  ([#2116](https://github.com/sksizer/dev/pull/2116)).

### Changed

- Markdown styling pass: no H1 underline, one heading scale
  ([#1938](https://github.com/sksizer/dev/pull/1938)).
- Dev server ports come from the shared registry ([#2115](https://github.com/sksizer/dev/pull/2115),
  [#2134](https://github.com/sksizer/dev/pull/2134)).

## [0.3.0] - 2026-09-06

### Added

- SDF entity bodies are editable through a writer that cannot touch frontmatter
  ([#1776](https://github.com/sksizer/dev/pull/1776)).

### Fixed

- Surface plugin dedupe and read-mode invalidation
  ([#1744](https://github.com/sksizer/dev/pull/1744)).

## [0.2.1] - 2026-09-04

### Added

- Pixel-gate screenshot coverage for the editor and its chrome
  ([#1726](https://github.com/sksizer/dev/pull/1726),
  [#1729](https://github.com/sksizer/dev/pull/1729),
  [#1754](https://github.com/sksizer/dev/pull/1754)).

### Fixed

- The toolbar's active state now paints; live-preview widgets are styled; 2 defects from a bug sweep
  ([#1709](https://github.com/sksizer/dev/pull/1709)).

## [0.2.0] - 2026-09-03

### Added

- Editor chrome: toolbar, bubble, link and table menus, find, outline, hover, slash theme
  ([#1698](https://github.com/sksizer/dev/pull/1698)).
- Adopted as the markdown surface for notes, agent-pants, pumice admin bodies, SDF entity bodies and
  skill bodies through `MdSurface`/`MdViewer` ([#1700](https://github.com/sksizer/dev/pull/1700),
  [#1718](https://github.com/sksizer/dev/pull/1718),
  [#1721](https://github.com/sksizer/dev/pull/1721),
  [#1717](https://github.com/sksizer/dev/pull/1717)).

### Changed

- Performance: a 600 KB source opens within budget; per-mode chunking, KaTeX dedupe, opt-in Shiki
  ([#1722](https://github.com/sksizer/dev/pull/1722)).

### Fixed

- Review fixes: find bar on unmount, math repaint
  ([#1719](https://github.com/sksizer/dev/pull/1719)).

## [0.1.0] - 2026-09-02

### Added

- Initial release: a Nuxt layer with `MdSurface` (read/live/source), `MdViewer`, `MdModeToggle` and
  the editor plugin environment, over `@sksizer/obsidian-md` and `@sksizer/obsidian-editor`
  ([#1678](https://github.com/sksizer/dev/pull/1678),
  [#1682](https://github.com/sksizer/dev/pull/1682)).
