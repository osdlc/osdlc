# Name, split and version

## Decision

- The framework-free half is `@osdlc/system-model-views`. The Vue half is
  `@osdlc/system-model-views-vue`.
- Both start at 0.1.0, and every export is experimental.
- The licence is `MIT OR Apache-2.0`, as for every library in this repository.
- The package has one entry, `.`. It runs in Node 22 or later and in a browser.
- The helpers `packagesAt`, `sumLoc`, `languageSlot` and `LANGUAGE_SLOTS` stay public and
  experimental. The Vue package uses `languageSlot` and `LANGUAGE_SLOTS`.

## Why

On 2026-12-20 an npm lookup returned 404 for both names. The models, the read-API client and the
handler need only the contract, so a server or a page builder should not install Vue or three.js.
`markdown-render` and `markdown-render-vue` split the same way.

## Consequences

- The treemap SVG renderer imports the graph palette, which pulls in three.js. It lives in the
  Vue package.
- The tests build their queries with a small in-memory query in `tests/support/`, so the package
  does not depend on an engine.
