# Name, licence and supported platforms

## Decision

- The package is `@osdlc/panes-vue`.
- The licence is `MIT OR Apache-2.0`, as for every library in this repository.
- It supports evergreen browsers. The test helper `testing/headlessRenderer` also runs under Node 22
  or later.

## Why

On 2026-12-19 an npm lookup returned 404 for `@osdlc/panes-vue`, `@sksizer/panes` and nearby names. A web
search for `@osdlc/panes-vue` found nothing under that name. The unscoped `panes` on npm
(ISC, 2024) is an unrelated dev-server tool, and `splitpanes`, `paneforge` and `vue-panes` are
different names, so the scoped name does not clash with them. The package has no
Node-only code, so the platform statement is the browser's.

## Consequences

- The first published version is 0.4.0. 0.x means a minor release may break a stable export; each
  such break is listed in the CHANGELOG.
