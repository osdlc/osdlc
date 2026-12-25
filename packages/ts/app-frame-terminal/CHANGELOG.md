# @osdlc/app-frame-terminal

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.1] - 2026-12-25

### Changed

- 6eab7eb: Without the `terminal` permission, the module that provides the terminal's connection is left out too, so the status bar no longer counts one experience more than the strip shows.
- Updated dependencies:
  - @osdlc/app-frame@0.12.3
  - @osdlc/terminal-vue@0.2.2

## [0.1.0] - 2026-12-23

First public release. A Nuxt layer that mounts `@osdlc/terminal-vue` in `@osdlc/app-frame`.

### Added

- The terminal frame module's plugin: the host transport (Tauri IPC, a loopback dev server, or the
  page's own origin), commands, context keys, settings and detach.
- The panel with tabs and splits, and its settings section.
- The `terminal` Tauri capability in `capabilities/terminal.json`.
- A mapping of the `--terminal-*` variables onto `@osdlc/ui`'s `--ds-*` tokens.
