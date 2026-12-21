# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

Releases were never recorded.

## [Unreleased]

### Added

- `defaultCwd` option on `createTerminalModule`: new terminals start in its directory, and a split
  starts in its source pane's current directory, else in `defaultCwd`'s.
- The terminal in the web view (decision D-9UR1). `createWsTransport(baseUrl, token?)` runs in
  cookie mode without a token. `connectBrowserTransport(origin)` picks token mode (200 from
  `/api/terminal/token`) or cookie mode (404) for the page's own origin; `fetchTerminalToken` and
  `lazyTransport` moved into `@sdlc/terminal/core` from SDF.
- The terminal module declares `requiresPermissions: ['terminal']`, and its commands, settings
  section and context-menu rows require it.

### Changed

- The frame plugin provides the browser transport for the page's own origin when the viewer holds
  `terminal`, instead of only through the dev-only `window.__TERMINAL_DEV`.
- Stories that register the module grant the `terminal` permission with `provideAccess`.
- The module and detach stories start with the panel region collapsed through its store.

### Fixed

- The detach story no longer throws on every keypress: it sets the `isAppChord` and `parseChord`
  globals the key policy reads.
- `tsconfig.json` excludes `tests/terminalPlugin.test.ts`, which imports the Nuxt plugin, so plain
  `vue-tsc` passes again.
