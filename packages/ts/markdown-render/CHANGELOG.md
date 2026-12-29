# @osdlc/markdown-render

## [Unreleased]

## [0.8.8] - 2026-12-28

### Fixed

- 2b22b9b: a link or embed to a heading or block (`sourceHeadings`, `sliceByHeading`, `sliceByBlockId`) no longer finds one that the page does not have next to a list item with no text.

  - `<br>`, or any other HTML tag alone on its line, right under an empty item opens raw HTML, so a `---` or `===` below it makes no heading. The same goes for one right under indented code.
  - After an empty item and a blank line, a tab-indented line is code, not a title.
  - An empty item right under a rule or a `#` heading is an item, so its text is not a title.
  - An empty item over an indented `---` is not a heading with no text.
  - A block id alone in an empty item, on the line below its bullet, is text and names no block, as in `- ^id`. In a quote, or under an empty task, it still names one.

## [0.8.7] - 2026-12-27

### Changed

- Updated dependencies:
  - @osdlc/markdown-link@0.13.0
  - @osdlc/markdown-tags@0.4.7

## [0.8.6] - 2026-12-23

### Changed

- 5d92725: `sliceByHeading`, `sourceHeadings` and `sliceByBlockId` count a tab at the start of a line as the page does, to the next multiple of four, when they work out which list item a line is in. A `---` under a line indented by a tab below an empty bullet (`-`, a tab and `text`, `---`) is no longer read as a heading's underline.

## [0.8.5] - 2026-12-23

### Changed

- 5bf461c: Fixes in block ids, note slicing and a few edge cases, and corrections to the README and TSDoc. Some notes render and embed differently: the first three items say how.

  - The first `^id` in the document owns the id, as documented. A standalone marker further down used to take it from an inline one.
  - A block holds one id, and any other marker for it stays text. A standalone marker after a block that has an id (`para ^abc`, blank line, `^def`) used to vanish without giving an anchor, and of two standalone markers after one block the last won; now the first does. Of two marker lines that end a quote, only the last is an id; the first used to anchor the paragraph inside.
  - A marker with nothing to own keeps its text in more places: a heading that is only the marker, a marker after raw HTML at the end of a quote, and one after a paragraph that is itself only a marker.
  - `sliceByBlockId` (and so `sliceEmbed`) follows the same rules: it returns `null` for a marker the page leaves as text, skips markers in indented code and raw HTML outside a container, and takes in a quote's lazy lines. It also finds a marker right above a nested list item indented by a tab or four spaces (`- parent ^x`, then a tab and `- child`), and one right above a table, which used to give `null`.
  - `sliceByHeading` and `sourceHeadings`: a setext title no longer takes in the indented code or HTML comment right above it, `---` right under a table is not a heading, a `---` at the margin under a later paragraph of a list item is not one either, a title right under an empty `>` line is found, so is a heading right under a list item that ends in raw HTML, and a byte order mark no longer hides a heading on the first line.
  - A wikilink whose alias carries markup (`[[Note|the *key* idea]]`) links in a note that starts with a byte order mark, and beside a `%%comment%%` in the same text.
  - Callout titles and block ids read lone CR line endings, and a callout title no longer keeps the CR of a CRLF.
  - `extractOutline` trims the entry text, so `# Title %%hidden%%` gives `Title`.
  - `remarkWikilinks`: behind `remarkEscapes`, `buildNode` gets `target`, `rawTarget`, `heading` and `blockId` without the escape sentinels.

## 0.8.4

### Patch Changes

- Updated dependencies [78c3f81]
  - @osdlc/markdown-link@0.12.0
  - @osdlc/markdown-tags@0.4.4

## 0.8.3

### Patch Changes

- 54690ce: Docs: the README records the shared markdown-link cases where the rendered page differs from the scanner on purpose (self links, code in a target, a table row with no delimiter row, HTML comments, a link in a link). The conformance test now fails when a listed case starts to agree.

## 0.8.2

### Patch Changes

- Updated dependencies [c2c14f1]
  - @osdlc/markdown-link@0.11.0
  - @osdlc/markdown-tags@0.4.3

## 0.8.1

### Patch Changes

- Updated dependencies [8694223]
  - @osdlc/markdown-link@0.10.0
  - @osdlc/markdown-tags@0.4.2

## 0.8.0

### Minor Changes

- 258384e: First release. Markdown to HTML on unified and remark for CommonMark, GFM and the Obsidian extensions: wikilinks, embeds, callouts, tags, block ids, comments and highlights, with injected link resolution, and a sanitizing pipeline. Framework-free: the Vue components are in `@osdlc/markdown-render-vue`. Entries: `.`, `./plugins`, `./shiki` and `./theme.css`. `package.json` was set to 0.7.0 by hand so the package starts at 0.8.0.
  
  The wikilink and embed plugins find links with `@osdlc/markdown-link`'s body scanner and place them by source offset. A text node is no longer scanned by a regex, so there is no 512-character field cap and no skipped 100 000-character node. Pass the source to `processor.run(tree, { value: source })` when running a processor from `createMarkdownProcessor` by hand. Breaking against the unpublished 0.5 to 0.7 line: `WIKILINK_RE`, `EMBED_RE`, `FIELD_MAX`, `MAX_SCAN_LENGTH`, `CALLOUT_RE` and `STANDALONE_BLOCK_ID_RE` are no longer exported, and neither are the Vue context keys, `EmbedBudget` and copy-action pieces; in `@osdlc/markdown-render-vue` `nodeText` is `hastNodeText`, and the `LoadedNote` alias and the `Schema` re-export are gone. The pieces with no known user outside the package are marked `@experimental`. `katex` is `^0.19.1`.
  
  Hardening in the same release: `data-embed-path` is written only for a path that passes the link-scheme check; `pipelineProvenance` is exported from `.` and `./plugins` and the `markdownSchema` doc says the schema is meant to run after its `enforce`; a heading with no slug (`# !!!`) gets no `id` (the outline entry's `id` is then empty); a repeated `^block-id` stays literal text; block ids read CRLF notes like LF ones; and a failed `katex` or `mermaid` import reports its error unless the module is absent.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.7.0] - 2026-10-31 (unpublished)

#### Changed

- Breaking: ObsidianCallout, ObsidianEmbed and ObsidianHandlers become Callout, Embed and RenderHandlers; the embed node type becomes wikiEmbed.

### [0.6.0] - 2026-10-30 (unpublished)

#### Changed

- Breaking: Slicers no longer skip a leading --- block as frontmatter; they expect a body.

### [0.5.2] - 2026-10-30 (unpublished)

#### Fixed

- Whole-package bug sweep: fixes in the Vue renderer, plugins and slicers.

### [0.5.1] - 2026-10-25 (unpublished)

#### Fixed

- 15 bug fixes with repro tests.

### [0.5.0] - 2026-10-19 (unpublished)

#### Changed

- Breaking: Renamed the remaining Obsidian-prefixed exports, theme variables, classes and the root class.

### [0.4.0] - 2026-10-19 (unpublished)

#### Changed

- Breaking: The <obsidian-embed> element becomes <markdown-embed>; its component route key changes.

### [0.3.1] - 2026-10-18 (unpublished)

#### Added

- Shared embed rendering rules (embedSize, embedAlt, embedBlocker, embedPlaceholder, embedMedia, embedNoteProperties) and sliceEmbed and embed limits exported from ./plugins.

### [0.3.0] - 2026-10-18 (unpublished)

#### Changed

- Breaking: INLINE_TAG_RE removed; remarkTags reads tags with the shared tag scanner.

### [0.2.16] - 2026-10-15 (unpublished)

#### Added

- Table padding option support.

### [0.2.15] - 2026-10-11 (unpublished)

#### Fixed

- Tags read through the shared tag package.

### [0.2.14] - 2026-10-11 (unpublished)

#### Fixed

- Attachment extensions come from the TypeScript wikilink package.

### [0.2.13] - 2026-10-08 (unpublished)

#### Fixed

- Tag handling follow-up.

### [0.2.12] - 2026-10-07 (unpublished)

#### Fixed

- Tag handling follow-up.

### [0.2.11] - 2026-10-07 (unpublished)

#### Fixed

- Tag handling update.

### [0.2.10] - 2026-10-06 (unpublished)

#### Fixed

- Follow-up fixes.

### [0.2.9] - 2026-10-06 (unpublished)

#### Fixed

- A block id now requires preceding whitespace.

### [0.2.8] - 2026-10-06 (unpublished)

#### Fixed

- A trailing # that is part of heading text is kept.

### [0.2.7] - 2026-09-10 (unpublished)

#### Added

- sourceHeadings and SourceHeading exported.

### [0.2.6] - 2026-09-10 (unpublished)

#### Fixed

- Consumer-side tab and icon work; small source fixes.

### [0.2.5] - 2026-09-06 (unpublished)

#### Fixed

- exactOptionalPropertyTypes compliance in option types.

### [0.2.4] - 2026-09-05 (unpublished)

#### Fixed

- Bug sweep defects.

### [0.2.3] - 2026-09-05 (unpublished)

#### Fixed

- Stale embed-ancestor chain and SVG attribute case in the Vue renderer.

### [0.2.2] - 2026-09-04 (unpublished)

#### Fixed

- Defects found in a consumer.

### [0.2.1] - 2026-09-03 (unpublished)

#### Fixed

- Defects found in a consumer.

### [0.2.0] - 2026-09-03 (unpublished)

#### Changed

- Breaking: Shiki is opt-in: rehypeShiki, RESERVED_FENCE_LANGS and RehypeShikiOptions leave the main and plugins entries for ./shiki; large sources open under a performance budget.

### [0.1.22] - 2026-09-03 (unpublished)

#### Added

- ./plugins export and an async seam for JSON canvas.

### [0.1.21] - 2026-09-03 (unpublished)

#### Added

- Wider adoption; 10 new exports.

### [0.1.20] - 2026-09-03 (unpublished)

#### Fixed

- First fence off a cold grammar tokenizes from the right scope.

### [0.1.19] - 2026-09-03 (unpublished)

#### Fixed

- Defects from a bug sweep.

### [0.1.18] - 2026-09-01 (unpublished)

#### Added

- Exports sync rendering, KaTeX and mermaid helpers, slicers.

### [0.1.17] - 2026-08-26 (unpublished)

#### Fixed

- Bug sweep, 8 fixes.

### [0.1.16] - 2026-08-25 (unpublished)

#### Added

- Find-in-note support.

### [0.1.15] - 2026-08-24 (unpublished)

#### Added

- Fold heading sections and list items.

### [0.1.14] - 2026-08-23 (unpublished)

#### Fixed

- Type packages are runtime dependencies, not dev.

### [0.1.13] - 2026-08-23 (unpublished)

#### Fixed

- Build and gate fixes touching source (43/29 lines).

### [0.1.12] - 2026-08-23 (unpublished)

#### Added

- Syntax highlighting in code fences.

### [0.1.11] - 2026-08-23 (unpublished)

#### Added

- Table extras: column sort, pinned header, copy as CSV.

### [0.1.10] - 2026-08-23 (unpublished)

#### Added

- Code fence chrome: language label, copy button, wrap toggle.

### [0.1.9] - 2026-08-22 (unpublished)

#### Added

- One authority for what an attachment is (ATTACHMENT_EXTENSIONS, path helpers).

### [0.1.8] - 2026-08-22 (unpublished)

#### Added

- Markdown images now route through the embed element, so their rendered markup changes.

### [0.1.7] - 2026-08-22 (unpublished)

#### Added

- New exports for lazy-tree reading (15 export lines).

### [0.1.6] - 2026-08-22 (unpublished)

#### Fixed

- Performance: stable node identity across redraws.

### [0.1.5] - 2026-08-22 (unpublished)

#### Added

- Security, accessibility and scale hardening; 8 new exports.

### [0.1.4] - 2026-08-22 (unpublished)

#### Added

- Small additions for the bases and canvas views (20 source lines).

### [0.1.3] - 2026-08-22 (unpublished)

#### Fixed

- Small renderer fixes while the notes reading view landed (omnibus PR; 6 source lines).

### [0.1.2] - 2026-08-14 (unpublished)

#### Added

- The node-builder payload carries the raw target and raw alias.

### [0.1.1] - 2026-08-14 (unpublished)

#### Added

- Wikilink and embed tokenizers hardened against catastrophic backtracking; added a node-builder seam.

### [0.1.0] - 2026-08-14 (unpublished)

#### Added

- First usable renderer: wikilinks, embeds, callouts, tags, highlights, comments, Vue 3 integration.
