# @osdlc/ui

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.19.0] - 2026-12-31

### Added

- c9e2b72: the `touch-target` and `touch-menu` classes. On a touch screen a button takes a tap over 44 pixels at its drawn size, menu rows, disclosure rows and the status bar are 44 pixels high, and every tab shows its close button. Nothing changes for a mouse.

  Fixed: `DsContextMenu` closes on a tap outside it that sends no mouse event.

### Changed

- 1b9760a: `DsAppShell` is as high as the visible part of the screen, ends above the on-screen keyboard and pads by the safe areas. Escape in `DsContextMenu` is marked as handled, so it closes only the menu.

## [0.18.0] - 2026-12-28

### Added

- 5f2482e: `useChordRecorder`, which records a keyboard shortcut from the next key press, `chordFromEvent`, the chord a key press spells, and `isValidChord`.
- 9f960f5: `useDataState` runs a read and gives `DsDataState` its `data`, `status` and `error`. The newest call wins, a refresh keeps the last answer on screen, a change of `sources` starts afresh, and a call that answers after the component is gone changes nothing.

### Changed

- dff7016: `DsPropertyEditor` fits an app that keeps no property types for the whole vault.

  - Added: `typeScope="note"`. A picked type then shapes that value alone: `setType` is not emitted, `set` and `add` carry the kind, and no line mentions other notes. The default, `"vault"`, is as before.
  - Added: `suggestions` complete a text value too, not only a list.
  - Fixed: with an edit open on one row, Enter or Escape in another row's field no longer saves or cancels it.
- 0541993: `migrate-ds.mjs` also renames `DPathChange`, `DPathChangeTree`, `DAttachmentView` and `DFileSaveBanners`.

## [0.17.0] - 2026-12-27

### Added

- 7118158: `DsDataGrid` shows summaries, such as a sum, for each group and for the whole table, and your app can draw a group's name.

  - `groups` gives each group a `label` and `summaries` by column id. The summaries show in the group's heading, each under its own column.
  - `summaries` gives the whole table's, in a row that stays at the bottom while the rows scroll.
  - The `#group` slot replaces a group's name, for example with a link.
  - New types: `DsGridSummary` and `DsGridGroup`. New component: `DsDataGridSummary`, which the grid draws each summary with.
  - A focused cell no longer ends up behind the column headers when the grid scrolls to it.

## [0.16.0] - 2026-12-26

### Changed

- c3faf5b: which row of `useCommandPalette`, and so of `DsCommandPalette`, is active in three cases.

  - A row the person moved to stays active when ranked rows change. With `filter: 'none'` or a ranker, results that arrived later used to move the active row back to the top, so Enter chose a row the person had not picked. Now a row reached by arrow key or pointer stays active wherever the new rows put it. A new query, another scope or reopening starts from the top hit again.
  - A palette mounted already open starts on its first row. It used to have no active row, and Enter did nothing. An `activeKey` or `query` you pass in is kept. `DsCommandPalette` already did this.
  - A finger that moves over a row, as when scrolling the list, no longer makes it active. A tap still chooses it.
- Updated dependencies:
  - @osdlc/command-palette@0.2.0

## [0.15.0] - 2026-12-25

### Changed

- f0ed16c: Build `DsCommandPalette` and the palette contributions on [`@osdlc/command-palette`](https://www.npmjs.com/package/@osdlc/command-palette), a new dependency of `@osdlc/ui`. Props, slots, events and exports stay the same. What changes:

  - Arrow keys skip disabled rows, and the first row that can be chosen is active. A disabled first row used to be active, and Enter did nothing.
  - A row becomes active when the pointer moves over it, not when the list scrolls under a resting pointer.
  - Pressing the mouse on a row or scope chip keeps focus in the field.
  - Enter uses the rows as they are when it is pressed, also when they changed since the last render.
  - Holding ⌫ to clear the query no longer resets the scope or removes the token.
  - Arrows with a modifier held are left alone on the scope chips.
  - A `scope` that names no chip becomes the first chip's key.
  - Typing scrolls the new active row into view.
  - A palette source that stops itself, such as on its own timeout, now counts as failed.
  - `contributePaletteIn` and `contributeCommandPalette` do nothing while rendering on a server, where nothing would release the claim.
- 2601877: Match and label keyboard shortcuts with [TanStack Hotkeys](https://tanstack.com/hotkeys), behind the same `matchChord` and `chordHint`. Shortcuts now also work on layouts without Latin letters (Ctrl+K on a Russian keyboard), on layouts that need Shift to type a symbol (`/` on a German one, and digits on a French one, with or without Shift). `mod++` now also matches where typing `+` needs Shift. In `@osdlc/app-frame` keybindings, when one press matches the chords of two commands, the one that names Shift exactly as held is preferred. No shortcut matches while an input method is composing. macOS labels list the modifiers in Apple's order: `⇧⌘P`, not `⌘⇧P`. Windows and Linux labels put Alt before Shift: `Ctrl+Alt+Shift+K`. The markdown toolbar's key chips follow: `mdChordKeys` now takes the OS. `@tanstack/hotkeys` is a new dependency of `@osdlc/ui`.
- Updated dependencies:
  - @osdlc/gfm-table@0.5.3

## [0.14.0] - 2026-12-23

### Changed

- 056eee6: Fixes across the components, themes and composables, and corrections to the guides and comments.

  New, all optional: `DsDateTimeInput` emits `unreadable` and takes `describedby` and `invalid`. `DsTagInput` takes `label`, `describedby` and `invalid`.

  **Forms and properties**

  - `DsSchemaForm`: with the draft in a plain `ref()`, folds, variant memory and focus stay with their row when a list or map changes. Text with line breaks is edited in a textarea and keeps them. A map name that was refused stays held until it is written or reverted. The chip of a property whose schema is `true` adds it.
  - `DsPropertyEditor`: Save leaves text, numbers, lists and dates nobody changed as they were. It used to flatten a mapping or multi-line text under a "Text" type, empty a date and time it could not read, cut a date to 10 characters and turn lists of numbers into text. A time it cannot read is no longer dropped on Enter. A value typed in the add row survives a change of type. Focus returns to the button that opened an edit. Nothing is saved once the editor is read only.
  - `DsTagInput` handles duplicate tags, and `normalize="lowercase"` compares without case.
  - `DsNumberStepper`: a step always moves the value, such as metres shown in feet, and a step after unreadable text emits `unreadable: false`.

  **Dates and times**

  - `parseWhen` and the date and time fields read a time that a clock change repeats as the first one, in every zone, and move a skipped time forward. East and west of UTC used to differ. An offset too large for a date, and a year before 100, are unreadable instead of an error or a wrong date.

  **Dialogs, toasts and palette**

  - A toast can be pressed and read while a dialog is open, and a press on it leaves the dialog open.
  - `DsConfirmDialog`: the "Hide this message" tick no longer carries over to a question that replaces the open one.
  - `DsConflictDialog` opens above other dialogs, and Android's back closes it first. One Escape no longer closes two dialogs where the browser has a close watcher.
  - A `DsDialogBlur` with `anchor="top"` fits the screen.
  - `DsFileSaveBanners` moves focus also when the host removes the banner later.
  - `DsCommandPalette` and `DsQuickPick`: rows are out of the tab order, an Escape that cancels an IME composition closes nothing, and arrowing keeps the active row in view. The palette has an accessible name, and Enter works when it is mounted open. A disabled `DsQuickPick` cannot be clicked.

  **Grid, tabs and tables**

  - `DsDataGrid` is no longer blank after a reload or a filter while scrolled. IME composition works in its editors. An open edit closes when its row changes other than by the grid's own edits, since the row may then hold another record. When an edit moves its row at once, focus follows the cell. Rows without a group no longer sit under the group before them. Very small numbers do not read as 0.
  - `DsTabStrip` keeps focus when a tab is closed from the keyboard, has a tab stop when no tab is active, and does not move a pinned tab.
  - `DsTable` without `columns` shows the columns of its data.
  - `DsPathChange` marks only the deleted file or folder, not its parent.

  **Themes and appearance**

  - `useAppearance` reads saved choices and the product's defaults in a server-rendered app. They were ignored, and the first change overwrote the saved ones.
  - A subtree with `data-theme="default"` shows the default theme's colours inside another theme.
  - `set()` and the `icons` ref refuse an unavailable icon rendering, as `setIcons()` does.
  - The fallback colours of `useVizPalette` match the default theme.

  **Chords, formats and the codemod**

  - On macOS, chords with `alt` and a letter, digit or symbol match. `mod++` names the plus key (`mod+shift++` where typing `+` needs Shift), and Delete, Home, End and the page keys have proper hints.
  - `formatBytes` of less than one byte is in bytes.
  - `migrate-ds.mjs` runs from a pnpm install, where it did nothing, and leaves class names such as `d-flex` alone. On Windows, the old `D` component names are registered.

  Also fixed: smaller cases of duplicate keys, names such as `constructor`, focus, and labels for assistive technology.

## [0.13.0] - 2026-12-23

### Added

- 1b825cc: `DsPathChange` and `DsPathChangeTree` (a rename, move, delete or restore drawn as before and after folder trees, with the `DsPathChangeNode` type, `computePathChange` and `describeOperation`), `DsAttachmentView` (one image, PDF, video or audio attachment drawn from a URL you give it), `DsFileSaveBanners` (save error, changed on disk and lost compare-and-swap) and `DsDisclosure` (a collapsed section with a label and a first-line summary around your own content). Fixed: `scripts/migrate-ds.mjs`, which the README tells you to run, was missing from the published package, so `files` now lists it.

### Changed

- Updated dependencies:
  - @osdlc/color@1.1.1
  - @osdlc/gfm-table@0.5.2

### Fixed

- 17958aa: the `standard` contrast setting changes the text and status ink colours again. A comment in `tokens.css` was not closed, so browsers skipped the rule after it.

## [0.12.0] - 2026-12-22

### Added

- b068a89: `DsCaptureBar`, a free-text capture field with a `#proposal` slot, a confidence readout, a row of key hints and events for Enter, Cmd+Enter, Escape, Up and Down arrows and Tab. It is experimental. The `DCaptureBar` name works through the compat layer, and `migrate-ds.mjs` renames it.

  Added: `app/assets/css/reading.css`, the reading styles for rendered markdown under `.md-reading`. Import it as `@osdlc/ui/app/assets/css/reading.css`.

## [0.11.3] - 2026-12-22

First public release. `@osdlc/ui` is a Nuxt layer of Vue components that take their colour, spacing
and type from semantic design tokens, so a theme is a token swap and not a component fork.

### Added

- The layer ships as source, in the Nuxt layer shape: `main` is `nuxt.config.ts`, `nuxt`, `vue`,
  `@nuxt/ui` and `tailwindcss` are peers, and `package-checks layer-smoke` builds it in a fresh app.
- Command palette: scope chips, server-ranked rows (`filter="none"`), `loading` and `error` states,
  a result-count live region, modifier keys passed to `select`, and `presentation="sheet"` for
  phones.
- A palette contribution registry (`contributePaletteIn`, `resolvePaletteContribution`) with
  asynchronous sources that cancel stale requests.
- Phone rules for every app: `*-safe-N` safe-area utilities, 16 px field text and a larger control
  floor on touch screens.
- `DsImageViewer` (fit, 100 %, zoom, pinch, drag to pan) with the `imageZoom` and `panScroll`
  helpers.
- `DsDialogBlur` options: `changes` (asks before an edited form is discarded), `bare` and
  `scrim="media"` viewers, `flush`, an item as `v-model`, and the `back` close reason.
- `useCloseWatcher` (Android back closes the newest overlay) and `useVisualViewport` (the part of
  the page that the iOS keyboard leaves).
- `scripts/migrate-ds.mjs`, a codemod that renames the old names in your code.
- Opt-in theme presets `graphite`, `contrast`, `flat` and `mono`.

### Changed

- Every public export is `@experimental` in this first release.
- **Breaking:** the package is renamed to `@osdlc/ui`. Its public names move to the `Ds` prefix:
  components (`DsButton`), composables (`useDsTheme`), utilities (`dsSemantics`), constants
  (`DS_SCHEMA_FORM`), CSS variables (`--ds-*`), data attributes (`data-ds-*`), utility classes
  (`.ds-text-micro`) and the cascade layer (`osdlc-ui-tokens`).
- **Breaking:** the default theme is a neutral zinc ramp, and its id is `default`. The built-in
  looks that belong to one product are no longer part of the package.
- **Breaking:** the package has no `exports` map, because a Nuxt layer is loaded by path. Import by
  path, for example `@osdlc/ui/src/index.ts` for the headless entry.
- **Breaking:** the Storybook entries and the stories are no longer part of the package.
- **Breaking:** the product-specific components `DNotesDisclosure`, `DPathChange`,
  `DPathChangeTree`, `DAttachmentView` and `DFileSaveBanners` are not part of the package. (0.13.0
  added them back as `DsPathChange`, `DsPathChangeTree`, `DsAttachmentView` and
  `DsFileSaveBanners`, with `DsDisclosure` in place of `DNotesDisclosure`.)
- Stored appearance and confirmation preferences use the key prefix `osdlc-ui.`. An app that saved
  them under another prefix calls `setLegacyStoragePrefix('<old prefix>')` once, and a value under
  the old key is then read once and copied. With no prefix set, nothing migrates.
- `DsDialogBlur` `modelValue` is `unknown` and `update:modelValue` emits `false | null`. Stacking
  and safe-area padding changed for `DsDialogBlur`, `DsConfirmDialog`, `DsCommandPalette` and
  `DsToast`.

### Deprecated

- The old `D` names. For one release, components are registered under both names, the old
  composables, utilities, constants and types are aliases, and `--d-*` tokens alias `--ds-*`. The
  aliases cover reading a name, not setting a token. The next release removes them.

## History before the first public release

These versions were never published. They are rebuilt from the git history, and an entry that is
not traced to a commit is left out. They use the old `D` names.

### [0.11.2] - 2026-11-27 (unpublished)

#### Fixed

- Storybook renders the shared `#imports` stub with `useState` again.

### [0.11.1] - 2026-11-27 (unpublished)

#### Added

- Opt-in theme preset with a warm-grey and blue palette, light and dark.

### [0.11.0] - 2026-11-26 (unpublished)

#### Changed

- Breaking: `DDialogBlur` takes over the overlay behaviour of the app that used it (item as
  `v-model`, discard confirmation, safe-area and keyboard handling); the `./utils/*` exports become
  a named list.

### [0.10.0] - 2026-11-26 (unpublished)

#### Changed

- Breaking for web apps: `overscroll-behavior: none` on `html, body` is opt-in, under
  `html[data-d-overscroll="none"]`.

#### Added

- `DImageViewer`, command-palette scopes and server-ranked rows, phone rules, and the palette
  contribution registry.
