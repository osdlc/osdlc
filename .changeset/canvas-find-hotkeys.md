---
"@osdlc/json-canvas-vue": minor
"@osdlc/markdown-ui": patch
---

The board's shortcuts and the find bar's `mod+f` are matched by [TanStack Hotkeys](https://tanstack.com/hotkeys), so they also work on layouts without Latin letters, such as Ctrl+Z on a Russian keyboard. The board no longer takes a chord with an extra Shift or Alt, such as Ctrl+Shift+A, or with Ctrl and Cmd together. `@tanstack/hotkeys` is a new dependency of `@osdlc/json-canvas-vue`.
