# @osdlc/ui

A Nuxt layer of Vue components that take their colour, spacing and type from semantic design tokens. A theme is a token swap, not a component fork. The layer builds on [Nuxt UI](https://ui.nuxt.com).

The package gives you:

- **Components.** About 60 `Ds*` components: controls, layout and surfaces, overlays, a data grid and a schema form. Each one takes an intent, such as `primary` or `danger`, and not a colour.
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
- Pick the first-paint theme with `appConfig.appearance.theme`, or let the person choose through `useAppearance()`.
- Light and dark come from `@nuxtjs/color-mode`, through `useDsTheme()`.

The built-in themes are `default`, `graphite`, `contrast`, `flat` and `mono`.

### Phone rules

Every app that extends the layer gets these from `app/assets/css/main.css` and `app/app.config.ts`:

- Safe-area utilities: `top-safe-N`, `right-safe-N`, `bottom-safe-N` and `left-safe-N`, and the `pt-`, `pr-`, `pb-` and `pl-` forms. The insets are non-zero only where the app head sets `viewport-fit=cover`.
- On a touch screen (`@media (pointer: coarse)`), field text is at least 16 px. `--ds-control-h-xs` and `--ds-control-h-sm` are 36 px, and `--ds-control-h-md` is 44 px.
- Overscroll is opt-in. A desktop window sets `data-ds-overscroll="none"` on `<html>` so it does not rubber-band. A web app leaves it off and keeps pull-to-refresh.
- Android's back button closes `DsDialogBlur`, `DsConfirmDialog` and `DsCommandPalette`, newest first. `useCloseWatcher` does this, and a menu or drawer can use it too.

### Dialogs

`DsDialogBlur` is the dialog for a form, a viewer or any question that is not a confirmation. It is built on `UModal`.

- `v-model` is a boolean, or the item shown. It is open while the item is set.
- `changes` takes the editable values of a form. When they differ from the values at open, Escape, a scrim click and back ask "Discard your changes?". Mount `DsConfirmDialog` once in the app for this.
- `bare` and `scrim="media"` are for a photo or video viewer.
- `close` carries the reason: `escape`, `scrim`, `back` or `programmatic`.

Use `useDsConfirm().confirm(...)` in place of `window.confirm`.

### The headless entry

Some modules need no Nuxt: chord parsing, the data-grid model, the schema-form helpers and others. `@osdlc/ui/src/index.ts` exports them. A layer has no `exports` map, so import by path. The entry ships as TypeScript, so use a bundler or a runtime that reads TypeScript.

## Stability

The package is 0.x, so any minor release may break the API. A breaking change to a stable export is listed in the CHANGELOG under "Breaking". Any release may change or remove an experimental export.

Everything is stable except the experimental files below. A component is named by its name. A composable or a utility is named by its file.

The experimental exports of `@osdlc/ui`:

`DsCommandPalette`, `DsDataGrid`, `DsDataGridCell`, `DsDataGridFile`, `DsDataGridViewSwitch`, `DsDataState`, `DsTable`, `DsSchemaForm`, `DsSchemaArray`, `DsSchemaIssues`, `DsSchemaMap`, `DsSchemaNode`, `DsSchemaObject`, `DsSchemaRaw`, `DsSchemaScalar`, `DsSchemaSection`, `DsSchemaUnion`, `DsPropertyEditor`, `DsPropertyInput`, `DsPropertyProblem`, `DsPropertyRow`, `useVizPalette`, `useSchemaHostField`, `useSchemaRowIds`, `useSchemaUnwritten`, `dataGrid`, `dataGridEdit`, `dataGridSources`, `schemaForm`, `jsonDraft`, `propertyDraft`, `propertyKind`, `propertyDate`, `paletteContribution`

The headless entry and the test helpers in `src/testing/` are experimental too. A test compares this list with the `@experimental` tags in the source.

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

Stored preferences moved from the old key prefix to `osdlc-ui.`. For one release a stored value under the old key is read once and copied to the new key.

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
