---
"@osdlc/terminal-vue": minor
---

**Breaking:** the host now picks the command for a key press, with the same function its own key handler uses, so the two cannot disagree. `TerminalFrameHost.pickCommand(event, context)` replaces `commands`, `holds` and `matches`. `RouteInput` and `KeyHandlerDeps` take `pick` in their place, `KeyHandlerDeps.run` gets the command instead of its id, and `ChordCommand` has no `keybinding`.

On macOS, `cmd+\` also splits right and `cmd+shift+\` splits down, as in VS Code. The tab menu's move rows show the frame's current shortcuts.
