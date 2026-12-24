# @osdlc/app-frame-terminal

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-23

First public release. A Nuxt layer that mounts `@osdlc/terminal-vue` in `@osdlc/app-frame`.

### Added

- The terminal frame module's plugin: the host transport (Tauri IPC, a loopback dev server, or the
  page's own origin), commands, context keys, settings and detach.
- The panel with tabs and splits, and its settings section.
- The `terminal` Tauri capability in `capabilities/terminal.json`.
- A mapping of the `--terminal-*` variables onto `@osdlc/ui`'s `--ds-*` tokens.
