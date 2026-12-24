---
"@osdlc/ui": minor
"@osdlc/app-frame": patch
"@osdlc/markdown-ui": minor
---

Match and label keyboard shortcuts with [TanStack Hotkeys](https://tanstack.com/hotkeys), behind the same `matchChord` and `chordHint`. Shortcuts now also work on layouts without Latin letters (Ctrl+K on a Russian keyboard), on layouts that need Shift to type a symbol (`/` on a German one, and digits on a French one, with or without Shift). `mod++` now also matches where typing `+` needs Shift. In `@osdlc/app-frame` keybindings, when one press matches the chords of two commands, the one that names Shift exactly as held is preferred. No shortcut matches while an input method is composing. macOS labels list the modifiers in Apple's order: `⇧⌘P`, not `⌘⇧P`. Windows and Linux labels put Alt before Shift: `Ctrl+Alt+Shift+K`. The markdown toolbar's key chips follow: `mdChordKeys` now takes the OS. `@tanstack/hotkeys` is a new dependency of `@osdlc/ui`.
