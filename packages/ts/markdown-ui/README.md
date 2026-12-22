# @sksizer/markdown-ui

Markdown viewing and editing chrome as a Nuxt layer over `@determined/ui`. It composes the two
engines — `@osdlc/markdown-render` (renderer) and `@osdlc/markdown-editor` (CodeMirror
live-preview editor) — into components a product mounts directly. It parses no markdown and defines
no CodeMirror extensions of its own beyond the mode-cycle keymap plugin (through the engine's
`defineEditorPlugin`) and the update listener `useMarkdownCommands` appends for reactive command
state.

The layer ships:

- `MdSurface` — the one component products mount. Read / live / source over one note body.
- `MdViewer` — the reading view alone: `<MarkdownRender>` under the layer's prose chrome.
- `MdModeToggle` — the segmented view-mode control.
- `MdToolbar` — the editing bar over the surface: grouped command buttons with chord hints, a
  heading dropdown, the insert menu, and a trailing ellipsis menu that carries `more-actions` ids
  plus whatever a narrow bar collapses. Driven by the editor pane's command window, not an
  `EditorView`; its declarative layout is pruned against the live catalogue every render.
- `MdInsertMenu` — the insert ("+") menu body: the catalogue's `insert`-group commands, the group
  the `/` slash menu lists as its insert section. The `insert.attachment` row shows only when
  `provider.saveAttachment` exists.
- `MdFrontmatterPanel` — a read-only "Properties (n)" disclosure over frontmatter YAML; the
  default slot replaces the body for hosts with richer panels. Editing a property, resolving a
  wikilink in one, and linking a daily note need a vault, so a host that does those keeps its own
  panel in the slot — notes does.
- The find surface — `MdFindBar`, `useMarkdownFind`, `mdFindText` (see "In-document find" below).
- `MdOutline` — the document's headings as a clickable outline; entries arrive as a prop (the shape
  of `MdSurface`'s `outline` event), a click emits `select` — where the reader lands is the host's
  call.
- `MdHoverPreview` — the wikilink hover-preview card. The host passes the hovered link (the
  renderer's `link-hover` payload); the card loads the body through `provider.loadNote` and anchors
  itself to the link.
- `MdBubbleMenu` — the floating bold/italic/link strip over a non-empty selection in live mode;
  never takes focus.
- `MdLinkPopover` — the link edit card at the cursor's link: target/alias inputs with wikilink
  target search, Open, Remove. Edits go through the engine's `setLinkAt`/`removeLinkAt` on the
  link at the cursor; embeds are Open-only.
- `MdTableMenu` — the row/column/alignment strip at the cursor's table (`anchors.table`),
  running `table.*` catalogue ids through the command window (`anchors`/`commands`/`states`/`run`
  props, no `EditorView`); it renders only the ids the live catalogue carries, so a host that
  omits `core.tables` gets no strip.
- `useMarkdownCommands` and `useMarkdownAnchors` — the surface's command window and anchors
  window (see "Command window and anchors" below).
- The plugin environment (`MarkdownPlugin`) products extend the surface with.
- `app/assets/css/markdown-ui.css` — the `--markdown-*` → `--ds-*` token bridge plus reading and
  editor chrome.

## Extending the layer

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  extends: ['@sksizer/markdown-ui'],
})
```

The layer pulls in `@determined/ui` itself and injects its own CSS (the renderer's `theme.css`,
KaTeX's stylesheet, and `markdown-ui.css`). It sets no `ssr` — rendering mode stays the consuming
app's decision.

## Consuming from a `file:`-wired host

An app outside the root workspace (its own `bun.lock`) wires this layer with `file:` paths. Six
rules, all load-bearing:

1. Declare **all three** linked packages as direct `file:` dependencies — `@determined/ui`,
   `@sksizer/markdown-ui`, `@osdlc/markdown-editor`. The host's own code never imports the
   editor; it is declared because bun gives an override-only package a dependency-less copy.
   The renderer (`@osdlc/markdown-render`, `@osdlc/markdown-render-vue`) is not linked: it comes
   from npm as a dependency of the layer and the editor, and the layer's `nuxt.config.ts`
   resolves `@osdlc/markdown-render/theme.css` through it. KaTeX's stylesheet is optional: `katex`
   is an OPTIONAL peer of the renderer, so the layer tries its own require context, then the
   renderer's, and simply omits the stylesheet when neither has it. Math then renders with
   `theme.css`'s fallback rules rather than failing the build; a host that wants correct glyphs
   declares `katex` itself.
2. Repeat the same three in `overrides`, with byte-identical specifier strings, to satisfy the
   `workspace:*` specifiers inside the layer. Override **every** package the host
   `file:`-links, not only the ones that look like leaves today: a `workspace:*` dependency anywhere
   inside a linked package mints the second identity, and leaf-ness is a property of someone else's
   tree that can change under you — an upstream edit to `packages/ts/ui` tipped `graph-canvas` and
   `system-model` into the broken shape mid-run for another host.
3. Put both blocks in the manifest next to `bun.lock` — never in a workspace member. `overrides`
   only take effect in the workspace root, and bun keys a `file:` package by its literal specifier
   string, so a member declaring its own `file:` dep on an overridden package mints a second
   identity for the same directory and every install rewrites the lockfile, breaking
   `bun install --frozen-lockfile`.
4. Add `unified`, `extend` and `debug` as the Nuxt app's own devDependencies — in the manifest
   Nuxt builds from, i.e. the `src-nuxt`-style member if the host has one. **Without this
   `nuxt dev` is broken**: `debug` and `extend` are CJS (the renderer reaches `debug` through
   micromark's `development` export condition), Vite serves them untransformed, they arrive with
   no default export and the client graph dies on the first one, leaving every page blank.
   `unified` is ESM-only and breaks nothing itself; it is declared so that every name in the
   pre-bundle list resolves. `nuxt build` is unaffected either way; Rollup bundles them.

   This is a dependency rule only. Do **not** copy the layer's `vite.optimizeDeps.include`
   into the host; why is explained after the `overrides` example below.
5. After changing anything in a linked package, run `bun install` in the host **before**
   running any of its gates. bun COPIES a `file:` dependency into the host's store rather than
   symlinking the source, so edits to the layer or an engine are invisible to the host until
   it reinstalls. This silently invalidates gates rather than failing them: the host's
   typecheck, `nuxt build`, Storybook and dev server all run against the STALE copy, so a fix
   just made in the layer appears not to work. Treat any host gate run after a layer edit,
   with no reinstall in between, as having tested nothing.
6. In the host's own `app/` code, reach the layer's components through AUTO-REGISTRATION —
   `<MdViewer>` with no import. A package-path import
   (`import MdViewer from '@sksizer/markdown-ui/components/MdViewer.vue'`) drags the layer's
   uncompiled source into the host's TypeScript program, where the layer's own `vue` is not
   resolvable from the copied location, and `nuxi typecheck` fails with `Cannot find module 'vue'`
   inside the layer's files. Story files escape this only because the layer's `nuxt.config.ts`
   excludes `*.stories.ts` from consumers' type programs, which is why a story can import by path
   while the component beside it cannot.

   The consequence for a Storybook that is plain Vite rather than Nuxt-aware: it has no
   auto-import, so any host component mounting a layer component renders an empty slot there. Fix
   that in `.storybook/preview.ts` — `setup((app) => app.component('MdViewer', MdViewer))` — not by
   importing it by path in the app.

A host with a nested member (`app/` + `src-nuxt/`) therefore keeps these entries at its root even
though only the member imports them; the member resolves them by walking up. Do not "tidy" them
down into the member.

```jsonc
// <app>/package.json — the manifest beside bun.lock
"dependencies": {
  "@determined/ui": "file:../../packages/ts/ui",
  "@sksizer/markdown-ui": "file:../../packages/ts/markdown-ui",
  "@osdlc/markdown-editor": "^0.7.2"
},
"overrides": {
  "@determined/ui": "file:../../packages/ts/ui",
  "@sksizer/markdown-ui": "file:../../packages/ts/markdown-ui"
}
```

The layer's `vite.resolve.dedupe` and `vite.optimizeDeps` all reach the host
through the layer merge; none of them needs repeating. What fails is not propagation but
RESOLUTION. The `optimizeDeps.include` entries are bare names, resolved from the Nuxt app's own
`node_modules`, and bun's isolated linker hoists nothing — so in a `file:`-wired host a transitive
dependency of the layer is simply absent there, and Vite drops the arrived entries with
`WARN Unresolvable optimizeDeps.include entries`. Declaring the three packages in the app's own
manifest is what fixes it, and it fixes the layer's entries too, because after the merge the
layer's names and the host's are indistinguishable strings resolved from one root.

That is why rule 4 is a dependency rule, not a config rule. A host that copies an
`optimizeDeps.include` block but does not install the packages stays broken — and once the
packages are installed, the copied block does nothing: removed from a working host, dev still
renders on a cold Vite cache with no console or page errors. Two hosts have measured the merge
independently with `loadNuxtConfig({cwd})`, each seeing the layer's `include` entries plus an
`exclude` array the host never declared.

```jsonc
// <app>/src-nuxt/package.json — the Nuxt app's own manifest
"devDependencies": {
  "debug": "^4.4.3",
  "extend": "^3.0.2",
  "unified": "^11.0.5"
}
```

## `MdSurface`

`MdSurface` takes a note **body**; frontmatter is the caller's to strip and render (D-4QGN).

Each half is its own chunk. Read mode loads `MdViewer` (the renderer); the edit modes load
`MdEditorPane` (the CodeMirror engine and every piece of chrome that needs an `EditorView` — the
toolbar, the bubble/link/table overlays, the command and anchors windows). Both are reached only
through `defineAsyncComponent`, so opening a note in read mode never downloads or parses the
editor, and the surface's own import graph carries no engine value —
`tests/mdSurfaceImportGraph.test.ts` pins that.

While the editor chunk loads — and in the server render, which never has an editor — the edit modes
show a plain-text placeholder (`.md-editor-fallback`) holding the note's own text at the editor's
measure. It is deliberately not `MdViewer`: rendering the document into markup that is discarded the
moment CodeMirror mounts put the whole parse on the critical path of every edit-mode load.

The placeholder is rendered in two places, because two different things hide the pane and they do
not overlap. `<ClientOnly>`'s fallback slot covers the server render and the wait for hydration;
Nuxt swaps out of it the instant the app mounts. `MdEditorPane` is a `defineAsyncComponent` whose
`import()` only *starts* at that moment and renders nothing until it resolves, so the surface also
renders the placeholder in `ClientOnly`'s default slot behind a `v-if` on the mirrored `view`,
which covers the chunk fetch. Covering only the first leaves the pane blank and 0 px tall for as
long as the fetch takes — about 40 ms warm on localhost, and the full length of a cold download for
a 729 KB chunk. Gating on `view` rather than on a loading component is what also covers a chunk
that never arrives: there is no `errorComponent`, so a failed load would otherwise leave the pane
permanently empty.

One consequence for an SSR host: **edit-mode server HTML carries no toolbar.** `MdToolbar` reads the
command window, which needs an `EditorView`, so it rides the editor chunk and appears when that
chunk lands. Read mode is unaffected and keeps its full server render.

The toolbar arrives in the same commit as the editor — both belong to `MdEditorPane`, which mounts
as one unit — so there is no window in which a toolbar pops in on its own. What it costs at
hydration is exactly its own height: measured on the playground's production build at 1280x900,
the surface grows 633 -> 705 px with the toolbar against 633 -> 671 px without it, and content
below the surface moves down by the same 34 px. That is one shift, at the moment the editor
replaces the placeholder. Cumulative layout shift, against the 0.1 "good" threshold: 0.0012 with
the toolbar and 0.0006 without on a small note, and 0.0000 either way on a 2 000-line note, whose
placeholder and editor happen to size alike. The surface's top edge never moves.

### Props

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
| `foldable` | `boolean` | `false` | Reading-view fold chrome (R-02), forwarded to `MdViewer`. |
| `foldedHeadings` | `ReadonlySet<string>` | — | Heading ids folded away. Replace the set on change (watched by identity); a change re-runs find on the next tick and feeds the bar's folded count. |
| `foldedLists` | `ReadonlySet<number>` | — | Source lines of folded list items. Same contract as `foldedHeadings`. |
| `keys` | `{ cycleMode?: string \| false }` | `{ cycleMode: 'mod+shift+m' }` | `false` disables the mode-cycle chord. |
| `omit` | `string[]` | — | Editor plugin ids to leave out, e.g. `['core.callouts']`. |
| `toolbar` | `boolean \| 'fixed'` | `false` | Mounts `MdToolbar` over the editor in the edit modes; `'fixed'` keeps it pinned while scrolling. Absent from edit-mode server HTML — it rides the editor chunk (see `MdSurface` above). The host must render `<UApp>` in its `app.vue` (app-frame hosts already do): the toolbar's tooltips inject the provider context only `<UApp>` supplies, and without it the surface throws at hydration. |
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

### Emits

| Event | Payload | |
| --- | --- | --- |
| `update:modelValue` | `body: string` | User edit. |
| `update:mode` | `mode: MdMode` | Mode change (toggle, chord, or `cycleMode()`). |
| `save` | — | `mod+s` in the editor. |
| `open-link` | `resolution: LinkResolution, newTab: boolean` | Wikilink / pill opened, in any mode; tag clicks in the edit modes (`kind: 'external'`). |
| `tag-click` | `tag: string` | Reading view. |
| `task-toggle` | `line: number, checked: boolean` | Task checkbox in the reading view. |
| `fold-toggle` | `payload: FoldTogglePayload` | Reading-view fold chrome. |
| `outline` | `entries: OutlineEntry[]` | On editor mount and doc change in the edit modes. |
| `ready` | `view: EditorView` | Editor mounted. |
| `update:findOpen` | `open: boolean` | Find bar opened or closed (prop, `findFocusTick`, Escape, close button). |
| `rendered` | `payload: { tree, outline }` | Reading view committed to the DOM — the renderer's `rendered`, forwarded. |
| `link-hover` | `payload: { resolution, el } \| null` | Wikilink hover in the reading view; `null` when the pointer leaves. |
| `find-scroll` | — | Fired before find scrolls to a match; hosts with scroll memory open their suppression window here. |

### Slots

| Slot | |
| --- | --- |
| `toolbar-leading` | Leading edge of the mounted `MdToolbar` (its `#leading`). |
| `toolbar-trailing` | Trailing edge of the toolbar, replacing the default `MdModeToggle`. |

### Exposes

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

## Cached provider

`createMdCachedProvider(sources)` (`utils/mdCachedProvider.ts`) is a `MarkdownProvider` for a
host whose link resolution is a backend round trip. It answers `resolveLink` and `assetUrl`
from a cache, batches one render's misses into one `resolveTargets` call, and fires
`onInvalidate` when answers or assets land. `MdSurface` redraws on that; an `MdViewer` host
bumps `redrawTick`. The host supplies only the reads: `resolveTargets`, `readNote` and
`assetUrl`. Polish passes the live vault's; Backups passes one snapshot's.

## Plugin environment

A `MarkdownPlugin` bundles, under one id: editor plugins (`EditorPlugin`, the
`@osdlc/markdown-editor` contract), reading-view component overrides (`ComponentMap`), render
options, commands, and toolbar groups.

- `editor` — one `EditorPlugin` or a list, fed to the engine as-is.
- `components` / `renderOptions` — merged in plugin order, later wins; `MdSurface`'s own
  `components` and `renderOptions` props are merged last.
- `commands` — `EditorCommand[]`. Sugar for an `editor` plugin carrying only commands:
  `mdEditorPlugins` wraps them as a synthesized `EditorPlugin` with id `host.<plugin.id>`, placed
  after that plugin's `editor` entries and fed to the engine. So they enter the engine's ONE
  command catalogue and get the keymap (from `keybinding`), the slash menu, `runCommand`, and
  every chrome surface — toolbar, insert menu, palette projection — like any built-in. No second
  command list exists on the layer side. An `editor` entry that already uses the `host.<id>` id
  collides at compile time.
- `toolbar` — `MdToolbarGroup[]`, appended after `MD_TOOLBAR_DEFAULT_LAYOUT` and pruned like it.
  Group ids must be unique across the merged layout: on a collision with a default group's id or an
  earlier plugin's, `mdFilterToolbarLayout` keeps the first occurrence and drops the rest.

Two ways in, one merged view out:

- `provideMarkdownPlugins(plugins)` — install for a component subtree (call in setup).
- `registerMarkdownPlugin(plugin)` — install app-wide; returns an unregister function.
- `useMarkdownPlugins()` — the merged, id-deduped view `MdEditorPane` and `MdViewer` consume. On an
  id collision the injected plugin wins.

The surface's `plugins` prop is merged after the environment's, then the whole list is projected
with `mdEditorPlugins` (in `MdEditorPane`) / `mdMergeComponents` / `mdMergeRenderOptions` (in
`MdViewer`).

## Command window and anchors

- `useMarkdownCommands(view)` — `{ commands, states, run }` over the engine's command catalogue
  for one editor view: `commands` is the compiled catalogue in plugin order, `states` is
  active/enabled by id, `run(id)` dispatches through the engine's `runCommand`. Reactivity comes
  from an `EditorView.updateListener` the composable appends to the live view (via
  `StateEffect.appendConfig`) on doc, selection, or configuration change. `MdEditorPane`
  instantiates it exactly once and passes the window by prop to `MdToolbar`, `MdBubbleMenu`,
  `MdInsertMenu`, and `MdTableMenu`, so those components never see an `EditorView`.
- `projectMarkdownCommands(commands, run, { titlePrefix? })` — projects the catalogue into palette
  rows (`MdCommandContribution`: `id`, `title`, `run`, `keybinding?`, titled `'Markdown: Bold'`
  style). The shape structurally matches app-frame's `CommandContribution` without importing
  app-frame; the host that has both does the `registerModule` call.
- `useMarkdownAnchors(view, engineAnchors)` — the surface's anchors window, feeding every overlay
  by prop. It mirrors the engine's anchors ref (which fires on doc, selection, or viewport change)
  and closes the gap it leaves: `window` `scroll` (capture) and `resize` re-read the rects while a
  view exists, coalesced through one animation frame and skipped while no selection, link, or
  table anchor is set.

## In-document find

One bar, one set of counts and one keyboard over two engines — the layer's copy of the notes find
feature, wired into `MdSurface` behind the `find` prop:

- `app/utils/mdFindText.ts` — the reading-mode matcher: fold text the way `@codemirror/search`'s
  `SearchCursor` does (so both engines agree on what matches, Unicode folding included), walk the
  rendered body with a `TreeWalker`, and turn matches into `StaticRange`s for the CSS Custom
  Highlight API.
- `useMarkdownFind(options)` — the composable that owns the query, debounce, counts, active index,
  highlight lifecycle (the `md-find-match` / `md-find-active` registry entries), Escape, and the
  engine handoff when the mode switches mid-search. Inputs are
  caller-supplied refs/getters: `mode`, `container` (the scroller Escape binds to), `readingRoot`
  (the renderer's `.markdown-render` root), `editorView`, `editorFind`, plus optional `foldedCount`
  and `suppressForeignScroll` for hosts with fold/scroll memory. Edit modes drive
  `@osdlc/markdown-editor`'s `setNoteSearch`/`stepNoteSearch`/`clearNoteSearch`/`noteSearchStatus`
  — handed in as the `editorFind` adapter rather than imported, so this composable stays in
  `MdSurface`'s engine-free import graph. `MdEditorPane` builds the adapter and hands it up.
- `MdFindBar` — the bar itself (`DsInput` + `DsIconButton`s, `md-find-*` testids): count, wrap
  announcement for screen readers, Enter/Shift+Enter stepping, mod+F refocus, folded-sections note.

`MdViewer` re-emits the renderer's `rendered` and `link-hover` events, and `MdSurface` builds the
wiring on them: it instantiates `useMarkdownFind` (invalidating on every `rendered`), mounts
`MdFindBar` behind `find`/`v-model:findOpen`/`findFocusTick`/`findContainer`, mounts
`MdHoverPreview` behind `hoverPreview` when `provider.loadNote` is present, and forwards both
events to hosts. The highlight rules ship in `markdown-ui.css`: `::highlight(md-find-match)` /
`::highlight(md-find-active)` for reading mode, and the engine's `.cm-note-find-match` /
`.cm-note-find-active` marks for the edit modes.

## Canvas text nodes

`mdCanvasRenderer(options?)` in `app/utils/mdCanvasRenderer.ts` adapts `@osdlc/markdown-render`'s
`renderToHtml` to the `MarkdownRenderer` seam of `@osdlc/json-canvas-vue`. It is async, has the id
`markdown-render`, and declares `sanitized: true` because the markdown-render pipeline sanitizes for
itself. A host that mounts `JsonCanvas` registers it with
`registerMarkdownRenderer(mdCanvasRenderer(options))` and selects it with
`setActiveRenderer('markdown-render')`. The layer does not depend on the canvas board: the renderer
type here (`MdCanvasRenderer`) is a structural twin of the board's.

## Commands

```sh
bun run storybook   # component workbench on port 14742
bun run test        # unit tests (Vitest)
bun run typecheck   # nuxt prepare && vue-tsc
```
