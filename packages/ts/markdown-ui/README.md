# @osdlc/markdown-ui

A Nuxt layer for viewing and editing Markdown notes. You mount one component, `MdSurface`, over a note body. It shows the note in read, live or source mode. The layer adds the editing toolbar, find bar, outline, link menus and hover preview around it.

The layer parses no Markdown itself. It joins two engines: [`@osdlc/markdown-render`](https://github.com/osdlc/osdlc/tree/main/packages/ts/markdown-render) draws the reading view, and [`@osdlc/markdown-editor`](https://github.com/osdlc/osdlc/tree/main/packages/ts/markdown-editor) is the CodeMirror editor. The editor changes only the bytes you edit, so the rest of a note stays as written. The chrome comes from [`@osdlc/ui`](https://github.com/osdlc/osdlc/tree/main/packages/ts/ui).

Use it when your Nuxt app shows or edits notes in Obsidian-style Markdown: wikilinks, embeds, tags, tables, math and mermaid. Do not use it to embed UI components inside Markdown. For that, look at the unrelated `@markdown-ui/*` packages. It also does not read or write files. Your app passes a provider that answers link and asset questions, and your app saves the text.

## Install

```sh
npm install @osdlc/markdown-ui
```

The package is a Nuxt layer and ships TypeScript and Vue source. Nuxt compiles it in your app. It needs these peer dependencies:

| Peer | Range |
| ---- | ----- |
| `nuxt` | `^4.7.1` |
| `@nuxt/ui` | `^4.13.3` |
| `vue` | `^3.5.2` |
| `tailwindcss` | `^4.1.0` |
| `@codemirror/language` | `^6.12.3` |
| `@lezer/common` | `^1.2.3` |

It also installs `@osdlc/ui`. Node 22 or later runs the tests.

## Quick start

Add the layer to `nuxt.config.ts`:

```ts
export default defineNuxtConfig({
  extends: ['@osdlc/markdown-ui'],
})
```

The layer extends `@osdlc/ui` for you. It adds the renderer's theme, the KaTeX stylesheet and its own `markdown-ui.css`. It sets no `ssr`. Your app chooses the rendering mode.

Mount `MdSurface` with a note body and a provider. Nuxt registers the component, so you need no import:

```vue
<script setup lang="ts">
import type { MarkdownProvider } from '@osdlc/markdown-ui/app/utils/mdTypes'

const body = ref('# Plan\n\nSee [[Other note]].\n')
const mode = ref<'read' | 'live' | 'source'>('live')

const provider: MarkdownProvider = {
  searchNotes: async () => [],
  searchTags: async () => [],
  resolveLink: (target) => ({ kind: 'missing', display: target }),
  assetUrl: (target) => target,
}
</script>

<template>
  <UApp>
    <MdSurface v-model="body" v-model:mode="mode" :provider="provider" toolbar />
  </UApp>
</template>
```

`MdSurface` takes a note body. Split the frontmatter off first with `splitMarkdownFrontmatter`. Render it yourself, or pass it as the `frontmatter` prop for the properties panel.

Runnable versions of these snippets are in [`examples/`](./examples/). The test suite runs them.

## What it does

- **Three modes.** `read` renders the note. `live` edits it with a live preview. `source` edits the raw Markdown. Each half is its own chunk. Read mode never loads the editor.
- **Editing chrome.** A toolbar, an insert menu, a floating format strip, a link edit card and a table menu. They run the editor's commands and never see an `EditorView`.
- **Find.** One find bar for all three modes, with one set of counts.
- **Plugins.** A `MarkdownPlugin` adds editor plugins, reading-view components, render options, commands and toolbar groups under one id.
- **Cached provider.** `createMdCachedProvider` answers the renderer's synchronous link questions from a cache that async reads fill.

## Props, events, slots and exposed members

### `MdSurface` props

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `modelValue` | `string` | required | Note body (`v-model`). |
| `mode` | `MdMode` | internal, `'live'` | `v-model:mode`. Uncontrolled when absent. |
| `modes` | `MdMode[]` | `MD_MODES` | Which modes `cycleMode()` walks, in order. |
| `readonly` | `boolean` | `false` | Editor mounts read-only. Gates editing, not which modes show. |
| `provider` | `MarkdownProvider` | required | The vault seam: index search, link resolution, asset URLs, optional `loadNote` / `onInvalidate`. |
| `notePath` | `string` | — | Forwarded to the resolver and `assetUrl`. |
| `plugins` | `MarkdownPlugin[]` | — | Merged after the environment's plugins. |
| `components` | `ComponentMap` | — | Reading-view component overrides, merged last. |
| `renderOptions` | `MarkdownRenderOptions` | — | Renderer pipeline options. |
| `foldable` | `boolean` | `false` | Reading-view fold chrome, forwarded to `MdViewer`. |
| `foldedHeadings` | `ReadonlySet<string>` | — | Heading ids folded away. Replace the set on change (watched by identity); a change re-runs find on the next tick and feeds the bar's folded count. |
| `foldedLists` | `ReadonlySet<number>` | — | Source lines of folded list items. Same contract as `foldedHeadings`. |
| `keys` | `{ cycleMode?: string \| false }` | `{ cycleMode: 'mod+shift+m' }` | `false` disables the mode-cycle chord. |
| `omit` | `string[]` | — | Editor plugin ids to leave out, e.g. `['core.callouts']`. |
| `toolbar` | `boolean \| 'fixed'` | `false` | Mounts `MdToolbar` over the editor in the edit modes; `'fixed'` keeps it pinned while scrolling. It is absent from edit-mode server HTML, because it loads with the editor. The app must render `<UApp>` in its `app.vue`. The toolbar's tooltips need the context that only `<UApp>` supplies. Without it the surface throws at hydration. |
| `vim` | `boolean` | `false` | Modal (vim-style) editing; also shows the status-bar mode indicator. |
| `frontmatter` | `string` | — | Raw frontmatter YAML (no `---` fences) for the properties panel. |
| `frontmatterPanel` | `boolean \| 'hidden'` | `true` | Properties panel visibility; `false`/`'hidden'` suppresses it. |
| `find` | `boolean` | `true` | Mounts the find bar (`MdFindBar` + `useMarkdownFind`) on demand; `mod+f` inside the editor opens the same bar. `false` leaves find out and the editor keeps its stock search. |
| `findOpen` | `boolean` | internal | `v-model:findOpen`. Uncontrolled when absent. |
| `findFocusTick` | `number` | — | Each change opens the find bar and focuses its input — a host chord's door. |
| `findContainer` | `HTMLElement \| null` | surface root | The scrolling element for read-mode match reveal and find's Escape listener. A host owning overflow must pass its scroller. |
| `hoverPreview` | `boolean` | `true` | Wikilink hover-preview card; active only when `provider.loadNote` is present. |
| `bubbleMenu` | `boolean` | `true` | Floating format strip over a selection (`MdBubbleMenu`; live mode only). |
| `linkPopover` | `boolean` | `true` | Link edit card at the cursor's link (`MdLinkPopover`; edit modes). |
| `tableMenu` | `boolean` | `true` | Table strip at the cursor's table (`MdTableMenu`; edit modes; needs `core.tables` in the catalogue). |
| `tableEditing` | `'source' \| 'cell'` | `'cell'` | How a live-mode table is edited. `'cell'` keeps it rendered and edits one cell at a time; `'source'` shows its markdown while the cursor is in it. Followed live: a switch reaches a mounted editor without a rebuild, and a switch to `'source'` closes an open cell editor. |
| `tableControls` | `boolean` | `true` | Hover bars along a rendered table's right and bottom edges that add a column or row (edit modes; absent when `readonly`). `false` removes the bars and the space reserved under the table for them. Followed live. |

### `MdSurface` events

| Event | Payload | |
| --- | --- | --- |
| `update:modelValue` | `body: string` | User edit. |
| `update:mode` | `mode: MdMode` | Mode change (toggle, chord, or `cycleMode()`). |
| `save` | — | `mod+s` in the editor. |
| `open-link` | `resolution: LinkResolution, newTab: boolean` | Wikilink / pill opened, in any mode; tag clicks in the edit modes (`kind: 'external'`). |
| `tag-click` | `tag: string` | Reading view. |
| `task-toggle` | `line: number, checked: boolean` | Task checkbox in the reading view. |
| `fold-toggle` | `payload: FoldTogglePayload` | Reading-view fold chrome. |
| `outline` | `entries: OutlineEntry[]` | On editor mount and doc change in the edit modes. A long note's later headings follow in another event a moment later. |
| `ready` | `view: EditorView` | Editor mounted. |
| `update:findOpen` | `open: boolean` | Find bar opened or closed (prop, `findFocusTick`, Escape, close button). |
| `rendered` | `payload: { tree, outline }` | Reading view committed to the DOM — the renderer's `rendered`, forwarded. |
| `link-hover` | `payload: { resolution, el } \| null` | Wikilink hover in the reading view; `null` when the pointer leaves, or the note or provider changes. |
| `find-scroll` | — | Fired before find scrolls to a match; hosts with scroll memory open their suppression window here. |

### `MdSurface` slots

| Slot | |
| --- | --- |
| `toolbar-leading` | Leading edge of the mounted `MdToolbar` (its `#leading`). |
| `toolbar-trailing` | Trailing edge of the toolbar, replacing the default `MdModeToggle`. |

### `MdSurface` exposed members

| Member | |
| --- | --- |
| `view` | `ShallowRef<EditorView \| null>`; `null` in read mode. |
| `focus()` | Focuses the editor, or the surface root in read mode. |
| `cycleMode()` | Next mode of `modes`. Edit modes stay in the cycle when `readonly` — the editor is read-only then, so `live`/`source` are read-only views of the markup. |
| `redraw()` | Re-resolves the note against the provider: `requestRedraw` on the mounted view, or a renderer re-run in read mode. |
| `scrollToLine(line)` | `scrollLineToTop` on the mounted view. |
| `setFindings(findings)` | Replaces the editor's `MdFinding` markers; empty clears. No-op in read mode. |
| `scrollToHeading(target)` | Lands on a heading (`string` or `MdOutlineEntry`) in whichever mode is showing: by `line` (or outline text match) in the edit modes; by `id` / `[data-line]` element — embed subtrees excluded — in read mode. |

The most recently focused surface is also mirrored to `useActiveMarkdownSurface()` as an
`MdSurfaceApi`, for host chrome (an outline pane, a command palette entry) that targets "the"
surface.

## Provider

`MdSurface` needs a `MarkdownProvider`. It is the seam between the surface and your notes: index search, link resolution and asset URLs, with optional `loadNote` for the hover preview and embeds, and `onInvalidate` to redraw. If link resolution is a backend call, use `createMdCachedProvider(sources)`. It answers `resolveLink` and `assetUrl` from a cache, batches one render's misses into one `resolveTargets` call, and fires `onInvalidate` when answers land. You supply `resolveTargets`, `readNote` and `assetUrl`.

## Plugins

A `MarkdownPlugin` has an `id` and any of these:

- `editor`: one `EditorPlugin` or a list, given to the engine as written.
- `components` and `renderOptions`: merged in plugin order, later wins. The `MdSurface` props of the same names merge last.
- `commands`: `EditorCommand[]`. They join the engine's one command catalogue, so they get the keymap, the slash menu, `runCommand` and every chrome surface.
- `toolbar`: `MdToolbarGroup[]`, added after `MD_TOOLBAR_DEFAULT_LAYOUT`. Group ids must be unique. The first one wins on a clash.

Install plugins one of two ways:

- `provideMarkdownPlugins(plugins)` for a component subtree. Call it in `setup`.
- `registerMarkdownPlugin(plugin)` for the whole app. It returns an unregister function.

`useMarkdownPlugins()` returns the merged list, deduplicated by id. On a clash the provided plugin wins.

## Canvas text nodes

`mdCanvasRenderer(options?)` adapts `@osdlc/markdown-render` to the `MarkdownRenderer` seam of `@osdlc/json-canvas-vue`. It is async, has the id `markdown-render`, and declares `sanitized: true`. Register it with `registerMarkdownRenderer(mdCanvasRenderer(options))` and select it with `setActiveRenderer('markdown-render')`. The layer does not depend on the canvas package.

## Exports

A layer has no `exports` map. Import by path. Nuxt also auto-imports the composables and utils inside your app. The doc comment of each composable, utility and type says what it is.

| Path | Holds |
| ---- | ----- |
| `app/components/` | `MdSurface`, `MdViewer`, `MdModeToggle`, `MdToolbar`, `MdInsertMenu`, `MdBubbleMenu`, `MdLinkPopover`, `MdTableMenu`, `MdFindBar`, `MdOutline`, `MdHoverPreview`, `MdFrontmatterPanel`, `MdEditorPane` (inside `MdSurface`), `MdMermaidBlock` |
| `app/composables/` | `useMarkdownPlugins` (with `provideMarkdownPlugins`, `registerMarkdownPlugin`, `mdMergePlugins`, `mdMergeComponents`, `mdMergeRenderOptions`, `mdEditorPlugins`), `useMarkdownCommands` (with `projectMarkdownCommands`), `useMarkdownAnchors`, `useMarkdownFind`, `useMarkdownEditorSync`, `useMdToolbarOverflow`, `useActiveMarkdownSurface` (with `setActiveMarkdownSurface`) |
| `app/utils/mdTypes.ts` | `MdMode`, `MD_MODES`, `MarkdownProvider`, `MarkdownPlugin`, `MdFinding`, `MdSurfaceApi`, `MdEditorPaneApi` |
| `app/utils/` | `createMdCachedProvider`, `splitMarkdownFrontmatter`, `mdParseFrontmatter`, `mdFrontmatterRows`, `mdInferKind`, `mdDateParts`, `mdHighlight`, `mdCanvasRenderer`, link edit, find text, overlay, chord, icon and toolbar helpers, and the outline type |
| `app/assets/css/` | `markdown-ui.css`, the `--markdown-*` to `--ds-*` token bridge with the reading and editor chrome. It imports the reading styles from `@osdlc/ui/app/assets/css/reading.css` |
| `src/index.ts` | A Nuxt-free entry that re-exports the types, `mdHighlight`, the cached provider and the frontmatter split, for code that is not a Nuxt app |
| `nuxt.config.ts` | The layer config |

Highlight rules for find ship in `markdown-ui.css`: `::highlight(md-find-match)` and `::highlight(md-find-active)` for reading mode, and `.cm-note-find-match` and `.cm-note-find-active` for the edit modes.

## Stability

This is a first release, and every public export is experimental. Each exported name carries `@experimental` in its doc comment, and each Vue file carries it in its first comment. A test checks both. A minor release in 0.x may break an experimental export, and the CHANGELOG lists it. The CSS files and the layer config are experimental too.

## Alternatives

Checked on 2026-12-20.

| Package | What it is | Why it is not enough here |
| ------- | ---------- | ------------------------- |
| [`@nuxt/content`](https://content.nuxt.com) and [`@nuxtjs/mdc`](https://github.com/nuxt-modules/mdc) | Render Markdown in Nuxt | They render and do not edit |
| [`md-editor-v3`](https://github.com/imzbf/md-editor-v3) | A Vue Markdown editor | No wikilinks, embeds or live-preview model |
| [`@milkdown/vue`](https://milkdown.dev) and [`@tiptap/vue-3`](https://tiptap.dev) | ProseMirror editors | They rewrite the whole document, so bytes outside an edit can change |

## Development

```sh
pnpm install
pnpm --filter '@osdlc/markdown-ui^...' --if-present run build
cd packages/ts/markdown-ui
pnpm test        # Vitest in happy-dom
pnpm typecheck   # nuxt prepare && vue-tsc
pnpm smoke       # packs the layer and builds it in a fresh Nuxt app
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the rest. The decisions behind the package are in [`decisions/`](./decisions/).

## Licence

MIT OR Apache-2.0. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
