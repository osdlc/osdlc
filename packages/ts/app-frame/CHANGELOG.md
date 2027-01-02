# @osdlc/app-frame

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.15.0] - 2027-01-02

### Changed

- e986422: The "Web access" settings section can pair devices: it shows a one-time code with its address, QR code and time left, and lists the paired devices, each with a Revoke button. It needs a host on the `web-access` crate 0.8 with the pairing commands, and `pairing: true` in `createWebAccessClient`, or a client with a `pairing` object. New types: `WebAccessPairing`, `WebAccessPairingCode` and `WebAccessDevice`.

  On a host whose status has `adminLink`, the admin link has a switch of its own, off by default. Turning it on shows a warning first and takes a second click.

## [0.14.0] - 2026-12-31

### Added

- 1b9760a: in a window narrower than 900 pixels, such as half of an iPad, the side panes fold and open over the page as drawers. They close on a tap outside, on Escape and after a navigation. When the window is wide again the panes are as the user left them. `useNarrowWindow` and `closePaneDrawer` let a page take part. The layout also keeps clear of the safe areas, and the layer sets `viewport-fit=cover`.
- c9e2b72: a long press by finger or pen opens the context menu that a right-click opens, for every element with a `contextmenu` handler that calls `preventDefault()`. A press that moves opens none, and a press in a field or an editor stays the browser's. On a touch screen the frame's own controls take a tap over 44 pixels, and the focus button of a scope card always shows.

### Changed

- Updated dependencies:
  - @osdlc/panes-vue@0.5.0
  - @osdlc/ui@0.19.0
  - @osdlc/node-tree-vue@0.4.2

## [0.13.1] - 2026-12-29

### Changed

- e16449c: The "Web access" settings section keeps the host's `adminLink` setting, new in the `web-access` crate 0.8, when it saves another one. `WebAccessStatus` and `WebAccessConfig` have it as an optional field.

## [0.13.0] - 2026-12-28

### Added

- 5f2482e: a person can change keyboard shortcuts, and a command can have several. See `docs/guide/keybindings.md`.

  - `keybinding` takes a list of chords, at the top level or inside a runtime and OS map. The first one shows in menus and the palette. `resolveChords` gives them all and `commandChords` reads them off a window command.
  - Settings has a "Keyboard shortcuts" section that lists every command, marks conflicts, and changes, adds, removes and resets shortcuts. The new command `shell.openKeyboardShortcuts` opens it. The changes are saved through the settings transport in the namespace `keybindings`, and `useKeybindingOverrides()` reads and writes them.
  - `useKeybindingRegistry()` lists every chord in the window, `pickPress` picks the one a key press runs, and `findChordConflicts` finds chords that only registration order decides. In development the frame warns about each.
  - The search control and the status bar show the palette's real shortcut, where they always showed ⌘K. `useCommandHint(id)` gives that label for any command.
  - A context-menu row can name a `command`, and then shows that command's chord.
  - `chordIdentity` treats `mod+%` and `mod+shift+%` as one chord, and `ctrl` as `mod` when given an OS other than macOS.

### Changed

- Updated dependencies:
  - @osdlc/markdown-render@0.8.8
  - @osdlc/ui@0.18.0

### Fixed

- 8433e66: "Move Back to Main Window" now shows the panel it returns. The region selects its tab and opens if it was collapsed while the panel was out. In a browser, a detached window that closes without its last message reaching the main window no longer keeps its panel: the main window notices within about two seconds and takes the panel back. New: `ViewHost.onMovedBack`, and `windowClosed` in `ViewHostDeps`.

## [0.12.5] - 2026-12-27

### Changed

- Updated dependencies:
  - @osdlc/ui@0.17.0
  - @osdlc/markdown-render@0.8.7

## [0.12.4] - 2026-12-26

### Changed

- a2c1a7d: the 118 exports whose doc comment was only `@experimental` now have a description, among them `useContextKeys`, `useAccess`, `useContributions` and `useSettings`. The panel and capture guides have working links and the component names of `@osdlc/ui`, such as `DsCaptureBar`. No code changed.
- Updated dependencies:
  - @osdlc/ui@0.16.0

### Security

- dea9346: the web access settings no longer turn sharing or admin access back on from a window that shows old settings. The section reads the settings again before each change and when its window gets focus. If another window changed them, it sends only a change that turns something off.

  - The form and its off switch stay when the network interfaces cannot be listed. A failed load can be tried again, and a stored address that is gone can be unticked.
  - When the current settings cannot be read, turning sharing or admin access off turns both off and sets the server to listen on this device only. When a change fails and cannot be checked, the section shows the error and a button to try again, not switches that may be wrong.
  - `WebAccessClient` has an optional `readOnly`, which the HTTP client sets, so a viewer in a browser gets no form that always fails.
  - An access answer with no permission list denies everything instead of throwing.
  - Only a viewer who can change the settings sees the text of a start error.
  - The README's security checklist says who may hold `manageSharing` and `terminal`. `SECURITY.md` says what the frame checks and what it leaves to the host.

## [0.12.3] - 2026-12-25

### Changed

- 04de9cc: Stop `useShellWindow.ts` re-exporting `isDesktopRuntime`. Nuxt's auto-import scan saw the name in both `composables/` and `utils/` and warned "Duplicated imports" in every app that extends the layer. The function is still auto-imported, from `utils/runtime.ts`.
- f0ed16c: Build `DsCommandPalette` and the palette contributions on [`@osdlc/command-palette`](https://www.npmjs.com/package/@osdlc/command-palette), a new dependency of `@osdlc/ui`. Props, slots, events and exports stay the same. What changes:

  - Arrow keys skip disabled rows, and the first row that can be chosen is active. A disabled first row used to be active, and Enter did nothing.
  - A row becomes active when the pointer moves over it, not when the list scrolls under a resting pointer.
  - Pressing the mouse on a row or scope chip keeps focus in the field.
  - Enter uses the rows as they are when it is pressed, also when they changed since the last render.
  - Holding ⌫ to clear the query no longer resets the scope or removes the token.
  - Arrows with a modifier held are left alone on the scope chips.
  - A `scope` that names no chip becomes the first chip's key.
  - Typing scrolls the new active row into view.
  - A palette source that stops itself, such as on its own timeout, now counts as failed.
  - `contributePaletteIn` and `contributeCommandPalette` do nothing while rendering on a server, where nothing would release the claim.
- 2601877: Match and label keyboard shortcuts with [TanStack Hotkeys](https://tanstack.com/hotkeys), behind the same `matchChord` and `chordHint`. Shortcuts now also work on layouts without Latin letters (Ctrl+K on a Russian keyboard), on layouts that need Shift to type a symbol (`/` on a German one, and digits on a French one, with or without Shift). `mod++` now also matches where typing `+` needs Shift. In `@osdlc/app-frame` keybindings, when one press matches the chords of two commands, the one that names Shift exactly as held is preferred. No shortcut matches while an input method is composing. macOS labels list the modifiers in Apple's order: `⇧⌘P`, not `⌘⇧P`. Windows and Linux labels put Alt before Shift: `Ctrl+Alt+Shift+K`. The markdown toolbar's key chips follow: `mdChordKeys` now takes the OS. `@tanstack/hotkeys` is a new dependency of `@osdlc/ui`.
- Updated dependencies:
  - @osdlc/ui@0.15.0

## [0.12.2] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/markdown-render@0.8.6
  - @osdlc/markdown-render-vue@0.8.2
  - @osdlc/node-tree-vue@0.4.1
  - @osdlc/panes-vue@0.4.1
  - @osdlc/ui@0.14.0

### Fixed

- 269fd90: a panel moved to another region stays there after a reload when the host sets `appConfig.shell.storagePrefix`. The moves were saved under the host's prefix but read under `frame`, because they were read at import, before the prefix was set.

## [0.12.1] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/ui@0.13.0

## [0.12.0] - 2026-12-23

First public release. A Nuxt layer for the frame of a desktop-style app: panes and panel regions, a
command palette, keybindings, and registries for modules, settings, context menus and deep links.

### Added

- `subjectDirectory()` and `registerScopeItemRoot`: the host directory for the file, scope item or
  fallback item the window points at, from a host-registered root provider.
- Admin web access: the `admin` grant and `terminal` permission, an "Admin access from other
  devices" switch in `WebAccessSettings` (off by default), and `admin` on the web-access config,
  status and `rotateToken`.
- `contributes.panels` with panel regions at the bottom, left and right of the layout: tabs, a
  `mod+j` toggle and `mod+shift+j` maximize for the bottom, a persisted size, and a `hidePanels`
  chrome-override claim that hides all three regions.
- Panel location: `view.moveToLeft`, `view.moveToRight` and `view.moveToBottom` move a panel between
  regions. The move survives detach and dock, and each location keeps its own persisted size.

### Changed

- The package is `@osdlc/app-frame`, and the layer extends `@osdlc/ui`. The components, composables
  and tokens use the `Ds` and `--ds-*` names of that layer.
- Every public export is `@experimental` in this first release. `src/registry.ts` is a new entry
  for the registry core, and the layer has no `exports` map, because a Nuxt layer is loaded by
  path.
- The `localStorage` keys start with `frame` by default. A host sets `appConfig.shell.storagePrefix`
  to keep the keys it already has. `PANEL_LOCATION_STORE_KEY` is now `panelLocationStoreKey()`.
- The tree and scoped-read bindings use `@osdlc/node-tree-vue`. The `branchKey` re-export is gone.
- The `/api` dev proxy is no longer set by the layer. The Tauri plugins are optional peers.
- `ShellCapture` uses `DsCaptureBar` from `@osdlc/ui`.
- `useCommandPaletteContribution.ts` is now a window adapter over the design-system layer's
  `utils/paletteContribution`: claims are keyed by shell window id, and every name and type it
  exported still resolves. It also re-exports `PaletteSource`, `createPaletteSourceRunner` and
  `sourceItemKey`.
- The Markdown renderer comes from npm: `@osdlc/markdown-render` `^0.8.4` and
  `@osdlc/markdown-render-vue` `^0.8.1`.
- `trackOverlayContext(isOpen, take)` in `useShortcuts.ts` is now `trackSurfaceOpen(take)` in
  `useCapture.ts`. It follows the command surface, takes any value, and its `current()` is reactive.
- `ShellConfigNoteForm`'s json fields keep their drafts; emptied text unsets the key.

### Fixed

- A tab command picked from the command palette acts on the tab source that was the target before
  the palette opened, such as the terminal's tabs, instead of the most recent `main` source.
- A panel tab's context menu offers "Move to New Window" and the move-to-region rows only in the
  workbench window, as the palette commands already did.

## History before the first public release

These versions were never published. They are rebuilt from the git history. Entries are limited to
changes to the frame's own surface.

### [0.11.0] - 2026-10-10 (unpublished)

#### Added

- Node-tree markers with a static source, and a help surface built on the node tree.

### [0.10.0] - 2026-10-03 (unpublished)

#### Added

- A sidebar frame, window fidelity, folder scope and a workbench switch.
- "Open in" available everywhere.

### [0.9.0] - 2026-09-19 (unpublished)

#### Changed

- Breaking: the platform client package the frame reads job status from was renamed.

### [0.8.0] - 2026-09-15 (unpublished)

#### Added

- Focused view without the rail, a stacked left panel, and a split primary stage.
- Settings gear and layout-control placement; focus ring and panel radius.
- "Open in" for files, and tabs that carry entity icons and views.
- Shell capture and a capture provider.

### [0.7.0] - 2026-09-07 (unpublished)

#### Added

- View state in the URL.
- In-place help.
- Toast house style.

#### Changed

- The frame typechecks against the design-system contract it requires.

### [0.6.0] - 2026-08-30 (unpublished)

#### Added

- Rail appearance axis: flat, washed, chassis.
- A host declares a hue and the chrome takes the tint.

#### Changed

- The identity hue moves from HSL to OKLCH.

### [0.5.0] - 2026-08-27 (unpublished)

#### Added

- The arity vocabulary and the manifest fields nothing read.
- A module says whether scope is a dimension for it.
- A view narrows in its URL and the frame tiles the rest.

#### Changed

- Breaking: the legacy scope `mode` axis is dropped; `accepts` is the claim.
- One icon language: lucide only.

### [0.4.0] - 2026-08-23 (unpublished)

#### Added

- Modules contribute their own manual, read at `/help`.
- One shell-window capability for Tauri apps.
- Jobs that can be stopped.

### [0.3.0] - 2026-08-22 (unpublished)

#### Added

- Scope across several vaults, and one channel so every window agrees on appearance and settings.

### [0.2.0] - 2026-08-01 (unpublished)

#### Added

- Directory picker.

#### Changed

- Job status consolidated behind one seam.

### [0.1.0] - 2026-07-19 (unpublished)

#### Added

- Initial app frame: scaffold, contracts and neutralised tokens.
