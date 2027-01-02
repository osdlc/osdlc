# @osdlc/app-frame-terminal

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.2] - 2027-01-02

### Changed

- Updated dependencies:
  - @osdlc/app-frame@0.15.0

## [0.2.1] - 2026-12-31

### Changed

- aeb2eed: on a touch screen the tabs and buttons of the terminal panel are 44 pixels high, every tab shows its close button, and a long press on a tab opens its menu.
- Updated dependencies:
  - @osdlc/app-frame@0.14.0

## [0.2.0] - 2026-12-28

### Added

- c9457fd: a pane closes when its shell exits with code 0, so `exit` in one pane of a split removes it. A shell that ends any other way keeps its pane, which says how it ended. The new `closeOnExit` setting (`onCleanExit`, `always` or `never`) changes that, and `controller.sessionExited` applies it for a host that draws `<TerminalView>` itself.

### Changed

- 5f2482e: a focused terminal follows the shortcuts a person changed in Settings, and picks the command for a key press with the frame's own rule. Needs the `@osdlc/app-frame` release that has `pickPress`.
- Updated dependencies:
  - @osdlc/app-frame@0.13.0
  - @osdlc/terminal-vue@0.3.0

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
