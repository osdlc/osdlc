# @osdlc/terminal-vue

## [Unreleased]

## [0.2.0] - 2026-12-22

### Changed

- 7e49a82: Export `setTerminalRuntime` and `TERMINAL_SETTINGS_TOPIC` from `./module`, and `SETTINGS_STORAGE_KEY` from `./core`, all experimental. A frame layer's tests can mount a terminal component against a fake runtime and check the settings topic and storage key.

## 0.1.13

First public release. A Vue 3 front end for a terminal session host: a binary frame codec, Tauri and
WebSocket transports, an ack-paced client, an xterm 6 view with a WebGL renderer and a DOM fallback,
and a `<TerminalView>` component.

### Added

- Frame codec, transports (`createTauriTransport`, `createWsTransport`), `TerminalClient` and
  `createTerminalView`.
- `connectBrowserTransport`, `fetchTerminalToken` and `lazyTransport`: token mode or cookie mode for
  a page's own origin.
- The terminal module (`createTerminalModule`), `TerminalService`, a skip-shell keyboard policy that
  follows the platform, tabs, splits, detach and reattach.
- `defaultCwd` on `createTerminalModule`: new terminals start in its directory, and a split starts
  in its source pane's current directory.
- `<TerminalView>` with the performance counters and a theme read from CSS custom properties.
- `@osdlc/terminal-vue/tokens.css`, the default values for the `--terminal-*` variables, and
  `@osdlc/terminal-vue/style.css`, the component styles with xterm's.
- The package ships compiled `dist/` with declarations, for Node 22 or later and evergreen browsers.
  Entry points: `./core`, `./module` and `./view`.
- The tab-list rules the module uses (`moveItem`, `moveTarget`, `neighbourAfterClose`,
  `pushClosed`) are part of the package, so it has no dependency on an application frame.

### Changed

- `createTauriTransport` takes `{ invoke, Channel }` from the host. The package does not import or
  depend on `@tauri-apps/api`. `isTauri()` is unchanged.
- `createTerminalView` returns a `Promise`: xterm loads when the first view is created, so every entry
  point imports under Node.
- The theme and the view read `--terminal-*` custom properties (`--terminal-background`,
  `--terminal-foreground`, `--terminal-cursor` and the HUD's) in place of a design system's tokens.
- Settings and layouts are stored under `osdlc.terminal.settings.v1` and
  `osdlc.terminal.layout.v1:<window>`. The earlier `sdlc.terminal.*` keys are read when the new one
  holds nothing.
- The frame codec and `TerminalTransport` with its types are stable. Every other export is
  experimental.

### Removed

- From the public entries: `xtermDeps`, `XtermDeps`, `webglContextCount`, `MetricsRecorder`,
  `FlowRecorder`, `percentile`, `TOKEN_PATH`, `RESIZE_DEBOUNCE_MS`, `LAYOUT_PARAM`, `PANEL_INSTANCE`,
  `layoutParams` and `newId`. `ViewMetrics` stays.

### Fixed

- Typecheck failures in consumers of the package.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.1.12] - 2026-11-02 (unpublished)

#### Fixed

- Terminal tab follow-ups.

### [0.1.11] - 2026-11-02 (unpublished)

#### Added

- Terminal tabs behave like document tabs: close, reopen, move left and right, a tab menu and drag
  to reorder.

### [0.1.10] - 2026-11-02 (unpublished)

#### Fixed

- The window-commands environment in the plugin test.

### [0.1.9] - 2026-11-02 (unpublished)

#### Added

- New terminals start in the directory of the current subject.

### [0.1.8] - 2026-11-02 (unpublished)

#### Added

- A keybinding environment for the module.

### [0.1.7] - 2026-11-02 (unpublished)

#### Added

- Keybindings that follow the runtime and the operating system. Ctrl+W reaches the shell off macOS.

### [0.1.6] - 2026-10-31 (unpublished)

#### Fixed

- Review fixes to the transports, detach and resize handling.

### [0.1.5] - 2026-10-30 (unpublished)

#### Fixed

- Review fixes.

### [0.1.4] - 2026-10-28 (unpublished)

#### Added

- The terminal in a web view: `createWsTransport` runs in cookie mode without a token, and
  `connectBrowserTransport` picks the mode. The module declares `requiresPermissions: ['terminal']`.

### [0.1.3] - 2026-10-28 (unpublished)

#### Added

- The terminal module, `TerminalService` and restore of the previous sessions.

### [0.1.2] - 2026-10-27 (unpublished)

#### Fixed

- Context-key handling used by the terminal's focus state.

### [0.1.1] - 2026-10-27 (unpublished)

#### Fixed

- A leading-edge flush on echo, one ack per frame and a wider flow-control window.

### [0.1.0] - 2026-10-27 (unpublished)

#### Added

- The frame codec, Tauri and WebSocket transports, the ack-paced client, the xterm view and
  `<TerminalView>`.
