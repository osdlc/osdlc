---
"@osdlc/command-palette": minor
---

Added: `onBeforeAct` for `useCommandPalette`, called before Enter or an arrow key acts, so that a debounced search can bring its rows up to date first.
