---
'@osdlc/ui': minor
---

Added: the `touch-target` and `touch-menu` classes. On a touch screen a button takes a tap over 44 pixels at its drawn size, menu rows, disclosure rows and the status bar are 44 pixels high, and every tab shows its close button. Nothing changes for a mouse.

Fixed: `DsContextMenu` closes on a tap outside it that sends no mouse event.
