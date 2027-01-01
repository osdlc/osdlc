# @osdlc/ui

A Nuxt layer of Vue components that take their colour, spacing and type from semantic design tokens. A theme is a token swap, not a component fork. The layer builds on [Nuxt UI](https://ui.nuxt.com).

The package gives you:

- **Components.** Nearly 70 `Ds*` components: controls, layout and surfaces, overlays, a data grid and a schema form. Each one takes an intent, such as `primary` or `danger`, and not a colour.
- **Tokens.** About 200 `--ds-*` CSS variables in two tiers. Tier 1 is a short set of seeds that a theme states. Tier 2 is derived from the seeds, so a theme that sets the accent also sets every wash and ring.
- **Themes.** A neutral default, and the opt-in presets `graphite`, `contrast`, `flat` and `mono`. An app registers its own with `registerTheme()`.
- **Composables.** `useAppearance`, `useDsTheme`, `useDsToast`, `useDsConfirm` and others.
- **Phone rules.** Safe-area utilities, 16 px field text and larger touch targets.

Do not use it if you want unstyled primitives. Use [Reka UI](https://reka-ui.com) or Nuxt UI itself for that. The components are not a general-purpose kit: they carry one design language.

## Install

```sh
npm install @osdlc/ui
```

The package is a Nuxt layer and ships TypeScript and Vue source. Nuxt compiles it in your app. It has these peer dependencies:

| Peer | Range |
| ---- | ----- |
| `nuxt` | `^4.7.1` |
| `@nuxt/ui` | `^4.13.3` |
| `vue` | `^3.5.2` |
| `tailwindcss` | `^4.1.0` |

The layer imports `tailwindcss` and `@nuxt/ui` itself. Do not import them again in your own CSS. Node 22 or later runs the tests.

## Quick start

Add the layer to `nuxt.config.ts`:

```ts
export default defineNuxtConfig({
  extends: ['@osdlc/ui'],
})
```

Use the components without an import. Nuxt registers them:

```vue
<template>
  <DsPage>
    <DsPageHeader title="Settings" icon="i-lucide-settings" />
    <DsButton intent="primary" @click="save">Save</DsButton>
  </DsPage>
</template>
```

The layer declares no `ssr` setting. Your app owns the rendering mode.

Runnable versions of these snippets are in [`examples/`](./examples/). The test suite runs them.

## Usage

### Tokens and themes

Every component reads `--ds-*` variables and never a raw colour. The vocabulary is in [docs/guide/design-system.md](./docs/guide/design-system.md). To add a theme, read [docs/guide/theme-authoring.md](./docs/guide/theme-authoring.md).

- A theme is a block of seeds keyed on `data-theme`, plus `registerTheme({ id, label, description })`.
- The default theme sets no `data-theme`. It is the bare `:root` and `.dark` blocks.
- Pick the first-paint theme with `setAppearanceDefaults({ theme })` in a client plugin, or let the person choose through `useAppearance()`. `@osdlc/app-frame` makes that call from `appConfig.appearance`.
- Light and dark come from `@nuxtjs/color-mode`, through `useDsTheme()`.

The built-in themes are `default`, `graphite`, `contrast`, `flat` and `mono`.

### Reading styles

`app/assets/css/reading.css` styles rendered markdown. Wrap the renderer: `<div class="md-reading"><MarkdownRender /></div>`. Every rule matches `.markdown-render` inside `.md-reading`, so both classes on one element match nothing. The file adds to `@osdlc/markdown-render/theme.css`, which you import as well. It is plain CSS and reads `--ds-*` tokens, each with a fallback. Set `--md-font-size` (default `14px`) and `--md-measure` (default `46rem`) to change the text size and line width. KaTeX's stylesheet is not included: import `katex/dist/katex.min.css` for math. Import this file with `@import '@osdlc/ui/app/assets/css/reading.css';`.

### Phone rules

Every app that extends the layer gets these from `app/assets/css/main.css` and `app/app.config.ts`:

- Safe-area utilities: `top-safe-N`, `right-safe-N`, `bottom-safe-N` and `left-safe-N`, and the `pt-`, `pr-`, `pb-` and `pl-` forms. The insets are non-zero only where the app head sets `viewport-fit=cover`.
- `DsAppShell` is as high as the visible part of the screen, ends above the on-screen keyboard and pads by the safe areas.
- On a touch screen (`@media (pointer: coarse)`), field text is at least 16 px. `--ds-control-h-xs` and `--ds-control-h-sm` are 36 px, and `--ds-control-h-md` is 44 px.
- Overscroll is opt-in. A desktop window sets `data-ds-overscroll="none"` on `<html>` so it does not rubber-band. A web app leaves it off and keeps pull-to-refresh.
- On a touch screen, tabs, menu rows, select options and disclosure rows are at least 44 px high, and a tab always shows its close button.
- `touch-target` on a small control makes the area that takes a tap 44 px high and leaves its look alone. Every `UButton`, `DsButton` and `DsIconButton` has it. It draws on `::after`, so it does nothing on a control that uses that itself or clips its overflow, and a scroll container cuts it off at its edge. It also lies over what comes right below, so give stacked rows a `min-height` instead.
- `touch-menu` on a row with a context menu keeps text selection, Safari's link preview and dragging away from a long press. A row that can be dragged with a mouse then needs another way to do the same on a touch screen, such as an entry in that menu. `@osdlc/app-frame` opens the menu.
- A `USelectMenu` or `UInputMenu` with `virtualize` places its options by an estimate, so pass it `estimateSize: 44` on a touch screen.
- Android's back button closes `DsDialogBlur`, `DsConfirmDialog`, `DsConflictDialog` and `DsCommandPalette`, newest first. `useCloseWatcher` does this, and a menu or drawer can use it too.

### Loading data

`useDataState` runs one read and gives `DsDataState` its state. The newest call wins, a refresh keeps the last answer on screen, and a change of `sources` starts afresh.

```vue
<script setup lang="ts">
const { data, status, error, load } = useDataState((signal) => fetchNotes(folder.value, signal), {
  sources: folder,
})
</script>

<template>
  <DsDataState :status="status" :error="error" :empty="!data?.length" @retry="load">
    <NoteList :notes="data ?? []" @saved="load" />
  </DsDataState>
</template>
```

`refreshing` is true while a refresh runs. When a refresh fails, the answer stays and `error` holds the reason, so a screen can say so beside it.

### Dialogs

`DsDialogBlur` is the dialog for a form, a viewer or any question that is not a confirmation. It is built on `UModal`.

- `v-model` is a boolean, or the item shown. It is open while the item is set.
- `changes` takes the editable values of a form. When they differ from the values at open, Escape, a scrim click and back ask "Discard your changes?". Mount `DsConfirmDialog` once in the app for this.
- `bare` and `scrim="media"` are for a photo or video viewer.
- `close` carries the reason: `escape`, `scrim`, `back` or `programmatic`.

Use `useDsConfirm().confirm(...)` in place of `window.confirm`.

### Command palette

`DsCommandPalette` is the search-and-run launcher: a field over grouped rows, in a modal. It is a styled skin over [`@osdlc/command-palette`](https://www.npmjs.com/package/@osdlc/command-palette), whose `useCommandPalette` you can use directly for a palette with other markup.

- `v-model` opens it. `groups` are the rows, and `select` carries the chosen key and the modifier keys held.
- Arrow keys skip disabled rows.
- `scopes` with `v-model:scope` adds chips. The palette does not filter by them: supply the `groups` that fit the active one.
- `filter="none"` shows `groups` as given, for rows that a server ranked.
- A page adds its own rows, sources, placeholder and token with `contributePaletteIn(key, source)`. The app that mounts the palette reads them with `usePaletteContributionFor(key)`.

### Capture bar

`DsCaptureBar` is a free-text field for a short sentence that your app interprets. It never reads the text. Every key it claims leaves as an event, so your app decides what the sentence meant.

- `v-model` is the text. `busy` shows a spinner. `confidence` (0 to 1) shows as `unsure`, `likely` or `sure`.
- Events: `submit` (Enter), `submit-stay` (Cmd or Ctrl and Enter), `escape`, `cycle` (unmodified Up and Down arrows, `1` or `-1`) and `tab`.
- `Tab` is taken only when you pass a `#proposal` slot. Use that slot for the parsed result under the field.
- `hints` sets the row of key hints. The default is `DEFAULT_CAPTURE_HINTS`. Pass `[]` for none.
- Call `focus()` on the component to put the caret back after a commit.

Put it inside `DsDialogBlur` for a capture dialog. Your app owns the dialog.

The bar does not prevent Escape, so a dismissible dialog closes on it. If Escape should only clear the text, set `:dismissible="false"` on the dialog and close it yourself. In this example, Escape clears the text, and a second Escape on an empty bar closes the dialog. Pass `hints` that match:

```vue
<DsDialogBlur v-model="open" label="Capture" :dismissible="false">
  <DsCaptureBar
    v-model="text"
    :hints="[{ keys: '⏎', label: 'commit' }, { keys: '⎋', label: 'clear or close' }]"
    @escape="text ? (text = '') : (open = false)"
    @submit="open = false"
  />
</DsDialogBlur>
```

With no `#proposal` slot, the default hints leave out `⇥`, because Tab is not taken.

### Path changes, attachments, save banners and disclosures

Four presentational components. None of them reads a file, writes one or keeps state your app owns.

- `DsPathChange` previews a rename, move, delete or restore as before and after folder trees. Pass `from`, `to` (`null` for a delete with no destination to show) and `kind` (`rename`, `move`, `delete` or `restore`). The folders both paths share show once as a breadcrumb. `children` lists peer files that move along, `links` gives how many links in other files get rewritten (and optionally the paths of those files), and `dense` forces one column. `computePathChange` and `describeOperation` are exported from the same file. `DsPathChangeTree` is the row renderer (type `DsPathChangeNode`), and you can use it alone for any list of changed paths.
- `DsAttachmentView` draws one attachment from a URL you give it: `kind` is `image`, `pdf`, `video` or `audio`, `src` the URL (usually a `blob:` URL) and `name` the alt text or title. It fetches nothing. It emits `error` when an image, video or audio file cannot be decoded.
- `DsFileSaveBanners` shows the save state of a file: `saveError`, `stale` (changed on disk while edits are unsaved) and `conflict` (a save lost the compare-and-swap). Each button is an event: `reload`, `keepEditing`, `keepMine` and `takeTheirs`. `noun`, `keepMineLabel`, `testidPrefix` and `focusTarget` tune the text and where focus goes when a button removes its banner.
- `DsDisclosure` is a collapsed section: a chevron, a `title` and either the `summary` (first line of the content) or an `emptyHint`. The default slot is your own content and shows only while open. `actions` and `footer` slots sit beside the row and below the body. Pass `persistKey` to remember the open state in `localStorage`, or leave it out for local state. `defaultOpen` sets the starting state.

```vue
<DsDisclosure title="Description" :summary="firstLine" persist-key="item-42">
  <MyEditor v-model="text" />
</DsDisclosure>

<DsPathChange kind="rename" from="docs/guide/intro.md" to="docs/guide/start.md" />
```

### Groups and summaries in a data grid

Rows of a `DsDataGrid` that share a `group` show under one heading with a row count. Your app can add three things to it. The grid draws them and works nothing out.

- `groups` holds what to show for each group, by the rows' `group` (use `''` for rows without one). `label` is the heading's text, so two groups with the same text can have different keys. `summaries` are values such as a sum, by column id.
- `summaries` holds the values for the whole table, by column id. They show in a row that stays at the bottom while the rows scroll.
- The `#group` slot replaces a group's name, for example with a link. It gets `group`, `label` and `count`. Tab reaches a link there; the arrow keys skip headings.

A summary is a `DsGridSummary`: a `name`, such as `Sum`, and a `value`, formatted as a cell of its column is. Each one sits under its column. When the column is too narrow for both, only the value shows, and hovering shows the name too. A summary for a column the grid does not have is not drawn, so show it elsewhere.

```vue
<DsDataGrid
  :columns="[
    { id: 'item', label: 'Item', type: 'text' },
    { id: 'cost', label: 'Cost', type: 'number' },
  ]"
  :rows="[
    { key: 'lamp', group: 'ada', cells: { item: 'Lamp', cost: 20 } },
    { key: 'mug', group: 'ada', cells: { item: 'Mug', cost: 6.5 } },
  ]"
  :groups="{ ada: { label: 'Ada', summaries: { cost: { name: 'Sum', value: 26.5 } } } }"
  :summaries="{ cost: { name: 'Sum', value: 26.5 } }"
>
  <template #group="{ group, label }">
    <a :href="`/people/${group}`">{{ label }}</a>
  </template>
</DsDataGrid>
```

### Property editor

`DsPropertyEditor` shows a note's frontmatter as rows and edits it. It emits what the person asked for; your app writes the file.

```vue
<DsPropertyEditor
  v-model:edit="edit"
  :rows="[
    { key: 'status', value: 'open' },
    { key: 'due', value: '2026-09-22' },
  ]"
  save="instant"
  type-scope="note"
  :suggestions="{ status: ['open', 'done'] }"
  @set="(key, value, kind) => write(key, value, kind)"
  @add="(key, value, kind) => write(key, value, kind)"
  @rename="rename"
  @delete="remove"
/>
```

- **Types.** A type a person picks is the key's type in every note, which your app gets from `setType` and gives back in `vaultTypes`. With `type-scope="note"` it shapes that one value, and `set` and `add` carry the kind. Give it back in `vaultTypes` too, so that an empty date stays a date.
- **Completions.** `suggestions` holds them by key, for a list's items or a text value.

### Keyboard shortcuts

A chord is a string such as `mod+shift+p`: one key, with `mod`, `ctrl`, `shift` and `alt` in any order. `mod` is ⌘ on macOS and Ctrl elsewhere. `left`, `esc` and `space` are short names for keys. `matchChord` checks a key press, and `chordHint` gives the label:

```ts
const { os } = useDsOs()

function onKeydown(event: KeyboardEvent) {
  if (!matchChord(event, 'mod+shift+p', os.value)) return
  event.preventDefault()
  openCommands()
}

chordHint('mod+shift+p', 'mac') // '⇧⌘P'
chordHint('mod+shift+p', 'windows') // 'Ctrl+Shift+P'
```

To let a person choose a shortcut, record it from their next key press. `recording` is true while it waits, and `rejected` when the last press cannot be a shortcut. Escape cancels:

```ts
const recorder = useChordRecorder(os)
recorder.start((chord) => save(chord)) // 'mod+shift+p'
```

`chordFromEvent` gives the chord of one key press, and `isValidChord` checks a stored one.

[TanStack Hotkeys](https://tanstack.com/hotkeys) does the matching and most of the labels. The rules are:

- A modifier the chord does not name must not be held, except one that the layout needs to type the symbol or digit. On a German keyboard, `/` matches Shift+7 and `@` matches AltGr+Q.
- When the key does not type the letter, its position counts: Ctrl+K works on a Russian keyboard, and `alt+k` works on macOS, where Option types another character.
- A press in a text field does not match, unless you pass `{ allowEditable: true }`. A press during input-method composition never does.

### The headless entry

Some modules need no Nuxt: chord parsing, the data-grid model, the schema-form helpers and others. `@osdlc/ui/src/index.ts` exports them. A layer has no `exports` map, so import by path. The entry ships as TypeScript, so use a bundler or a runtime that reads TypeScript.

## Stability

The package is 0.x, so any minor release may break the API. In this first release in osdlc, every public export is experimental: each component, composable, utility, type and the headless entry. Any release may change or remove one of them. A change is listed in the CHANGELOG under "Breaking" when it breaks a name or a prop.

Each source file carries `@experimental` in its header comment. A test checks that no file is missing the tag. A later release promotes an export to stable with a CHANGELOG entry.

## Moving from the old names

Earlier versions used the prefix `D` for components, `--d-` for tokens and `data-d-` for attributes. They are renamed:

| Before | Now |
| ------ | --- |
| `DButton`, `DGridColumn` | `DsButton`, `DsGridColumn` |
| `useDTheme`, `useDToast` | `useDsTheme`, `useDsToast` |
| `dSemantics`, `dGridFits` | `dsSemantics`, `dsGridFits` |
| `D_SCHEMA_FORM` | `DS_SCHEMA_FORM` |
| `--d-bg-base` | `--ds-bg-base` |
| `data-d-overscroll` | `data-ds-overscroll` |

The old names still work for one release and are deprecated. Components are registered a second time under the old name. The old composables, utilities and types are aliases. The old tokens are aliases of the new ones. The aliases cover reading a name, not setting a token: a rule that sets `--d-bg-base` does not move `--ds-bg-base`.

To rename your own code, run the codemod. It prints what it would change until you add `--write`:

```sh
node node_modules/@osdlc/ui/scripts/migrate-ds.mjs --write --rename-files src
```

Stored preferences now live under the key prefix `osdlc-ui.`. The layer has no default for the old prefix. If your app saved preferences under another prefix, give it to the layer once, from a client plugin, before the first `useAppearance()` or `useDsConfirmPreference()` call:

```ts
// app/plugins/ui-storage.client.ts
export default defineNuxtPlugin(() => {
  setLegacyStoragePrefix('myapp.')
})
```

From then on a value under `myapp.appearance` is read once and copied to `osdlc-ui.appearance`. The old key stays. With no prefix set, nothing migrates. `setLegacyStoragePrefix` is auto-imported, and `setLegacyStoragePrefix(null)` turns it off again.

## Alternatives

Checked on 2026-12-21.

- [Nuxt UI](https://ui.nuxt.com) (MIT). It is the base of this layer. Use it alone if you want its look and its `U*` components, and need no token vocabulary.
- [`@osdlc/panes-vue`](https://github.com/osdlc/osdlc/tree/main/packages/ts/panes-vue) (MIT OR Apache-2.0). It is a pane engine, not a component set. It reads `--pane-*` tokens, and `--ds-pane-focus-ring-color` maps onto `--pane-focus-ring`.
- [Reka UI](https://reka-ui.com) (MIT). It has unstyled, accessible primitives, and Nuxt UI is built on it.
- [Vuetify](https://vuetifyjs.com) and [PrimeVue](https://primevue.org) (MIT). They are full component kits with their own theme systems. Neither is a Nuxt layer on top of Nuxt UI.

The reasoning is in [`decisions/`](./decisions/).

## Development

The repository is a pnpm workspace. See [CONTRIBUTING.md](./CONTRIBUTING.md).

```sh
pnpm install
pnpm --filter @osdlc/ui test
pnpm --filter @osdlc/ui run typecheck
pnpm --filter @osdlc/ui run smoke
```

The package has no Storybook harness. The tests render the components in happy-dom.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
