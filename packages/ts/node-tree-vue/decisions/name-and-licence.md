# Name, licence and supported platforms

## Decision

- The package is `@osdlc/node-tree-vue`.
- The licence is `MIT OR Apache-2.0`, as for every library in this repository.
- It supports evergreen browsers. The tests run under Node 22 or later.

## Why

On 2026-12-20 an npm lookup returned 404 for `@osdlc/node-tree`, `@osdlc/node-tree-vue` and nearby names. The unscoped `node-tree` on npm is an unrelated package (version 0.0.0, 2022), so the scoped name does not clash with it.

The package is a Vue 3 library. It is not a Nuxt layer: it has no Nuxt module and imports nothing from Nuxt. The `-vue` suffix follows `@osdlc/panes-vue`, `@osdlc/markdown-render-vue`, `@osdlc/graph-canvas-vue` and `@osdlc/json-canvas-vue`.

The pane needs a browser: it reads `document.activeElement`, measures rows with `getComputedStyle` and moves focus in `requestAnimationFrame`. The rest of the code runs under Node too. The platform statement is therefore the browser.

## Consequences

- The first published version is 0.4.0. In 0.x, a minor release may break a stable export. Each such break is listed in the CHANGELOG.
