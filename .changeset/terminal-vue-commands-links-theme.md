---
"@osdlc/terminal-vue": patch
---

Fixed:

- `open` with a `command` runs the command. It was sent with the `defaultProfile` setting's profile, or the one the caller named, and the host then started that profile's shell and ignored the command.
- Switching `<TerminalView>` to another session no longer leaves output of the old one, still queued in xterm, on the new session's screen, no longer types xterm's answer to a query in that output into the new session, no longer keeps the colours, cursor blink and newline mode that output set, and no longer reports the old session's exit.
- `<TerminalView>` tells the host it has focus when it was focused before the attach finished or kept focus through a session switch, so it owns the PTY size there. A focus the host refuses is no longer an unhandled rejection.
- A client's size goes to the host after its focus, also when the focus call is slow. A size that came first was answered with the other window's, and the view then drew at that size while the PTY had its own.
- The terminal follows a system light/dark switch, which `tokens.css` does with a media query, and picks the dark or light ANSI palette, and the selection colour, for opaque grounds and cursors given as `oklch()`, `color-mix()` and the like. With no `--terminal-background`, or one xterm cannot read, it uses the dark palette, because xterm then draws a black ground.
- OSC 8 hyperlinks follow `linkActivation` and go to `onOpenLink`. They opened on any click, and never reached `onOpenLink`. The view asks before it opens one, as xterm did.
- A view whose element first fitted 80x24 reports its size when the element later fits the size it adopted from the host.
- A split asked for while the active tab is in a window of its own opens a new tab, instead of a pane that no window draws.
- "Open in Terminal" is hidden for a subject with no directory, as documented.
- `restore` resolves when the storage throws. A broken Tauri stream is detached and reported closed once. `FlowStats` averages leave out frames that are still queued, the performance readout updates when an echo is painted, and a title or path that starts with U+FEFF keeps it.
- Corrected the README's `core` example, which left the view at the PTY's size and without the tokens' theme, and several doc comments.
