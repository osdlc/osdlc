---
"@osdlc/ui": minor
"@osdlc/app-frame": patch
"@osdlc/markdown-ui": patch
---

Match and label keyboard shortcuts with [TanStack Hotkeys](https://tanstack.com/hotkeys), behind the same `matchChord` and `chordHint`. Shortcuts now also work on layouts without Latin letters (Ctrl+K on a Russian keyboard), on layouts that need Shift to type a symbol (`/` on a German one), and with Option on macOS. macOS labels list the modifiers in Apple's order: `⇧⌘P`, not `⌘⇧P`. `@tanstack/hotkeys` is a new dependency of `@osdlc/ui`.
