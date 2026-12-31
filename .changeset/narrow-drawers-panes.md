---
'@osdlc/panes-vue': minor
---

Added: the `drawers` prop of `PaneGroup`, for a container too narrow to seat every pane. While it is set, each collapsible pane is drawn folded and opens over the page on a tap. The drawer closes on a tap outside and on Escape. The user's own collapsed state and the widths do not change. The controller has `drawers`, `isFolded(id)` and `drawerWidthOf(id)`.
