# Name, licence and supported platforms

## Decision

- The package is `@osdlc/terminal-vue`.
- The licence is `MIT OR Apache-2.0`, as for every library in this repository.
- It supports evergreen browsers and Tauri webviews, with Node 22 or later for tooling.

## Why

Checked on 2026-12-21. `@osdlc/terminal` and `@sdlc/terminal` were not on npm; the unscoped
`terminal-vue` is a different package. `vue-web-terminal` is a simulated command line, not a client
for a PTY host, and `@xterm/addon-attach` has no flow control or frame codec, so neither replaces
this package.

## Consequences

- The version starts at 0.1.13; 0.x means a minor release may break a stable export, and each such
  break is listed in the CHANGELOG.
- Chords and the Ctrl+W behaviour differ by platform; the README's Keyboard section lists them.
