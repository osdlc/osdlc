---
"@osdlc/app-frame": minor
---

Added: a person can change keyboard shortcuts, and a command can have several. See `docs/guide/keybindings.md`.

- `keybinding` takes a list of chords, at the top level or inside a runtime and OS map. The first one shows in menus and the palette. `resolveChords` gives them all and `commandChords` reads them off a window command.
- Settings has a "Keyboard shortcuts" section that lists every command, marks conflicts, and changes, adds, removes and resets shortcuts. The new command `shell.openKeyboardShortcuts` opens it. The changes are saved through the settings transport in the namespace `keybindings`, and `useKeybindingOverrides()` reads and writes them.
- `useKeybindingRegistry()` lists every chord in the window, `pickPress` picks the one a key press runs, and `findChordConflicts` finds chords that only registration order decides. In development the frame warns about each.
- The search control and the status bar show the palette's real shortcut, where they always showed ⌘K. `useCommandHint(id)` gives that label for any command.
- A context-menu row can name a `command`, and then shows that command's chord.
- `chordIdentity` treats `mod+%` and `mod+shift+%` as one chord, and `ctrl` as `mod` when given an OS other than macOS.
