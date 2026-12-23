# @osdlc/ui

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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
  `DPathChangeTree`, `DAttachmentView` and `DFileSaveBanners` are not part of the package.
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
