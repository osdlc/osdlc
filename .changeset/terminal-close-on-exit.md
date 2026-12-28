---
"@osdlc/terminal-vue": minor
"@osdlc/app-frame-terminal": minor
---

Added: a pane closes when its shell exits with code 0, so `exit` in one pane of a split removes it. A shell that ends any other way keeps its pane, which says how it ended. The new `closeOnExit` setting (`onCleanExit`, `always` or `never`) changes that, and `controller.sessionExited` applies it for a host that draws `<TerminalView>` itself.
