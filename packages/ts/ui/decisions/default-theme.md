# A neutral default, and product looks live outside

## Decision

- The bare `:root` and `.dark` blocks are a neutral zinc ramp with a cobalt accent. The default theme id is `default`, and it sets no `data-theme`.
- The presets `graphite`, `contrast`, `flat` and `mono` stay in the package as opt-in themes.
- Looks that belong to one product are not part of the package. A product registers its own with `registerTheme()` and a `[data-theme]` block in a layer that extends this one. [docs/guide/theme-authoring.md](../docs/guide/theme-authoring.md) shows how.

## Why

A shared design system that ships one product's look makes every other user override it. A neutral default tracks Nuxt UI's neutral palette and keeps WCAG AA contrast.

## Consequences

- An app that relied on the old default sees a small change: the greys lose their blue cast.
- The text tiers of the default clear 4.5:1 on every surface tier of every built-in theme.
