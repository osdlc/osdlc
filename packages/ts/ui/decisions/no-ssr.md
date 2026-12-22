# The layer declares no `ssr`

## Decision

`nuxt.config.ts` does not set `ssr`. A test fails if it does.

## Why

Nuxt merges a layer's config into every app that extends it. An `ssr` value in the layer would switch an app that stays silent. Rendering mode is the decision of the app.

## Consequences

- Browser-only code in the layer runs behind `import.meta.client` or in a client hook.
- Composables with module state, such as `useDsToast` and `useDsConfirm`, are safe on the server because no timer starts outside a browser.
