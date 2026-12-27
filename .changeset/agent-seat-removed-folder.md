---
"@osdlc/agent-seat": patch
---

Fixed:

- With the process's own folder removed, a query whose `cwd` is relative or empty finds nothing on the `herdr`, `cmux`, `jetbrains` and `vscode` hosts. `find`, `capture`, `send` and `close` threw there.
- When the runner throws while `tmux` or `orca` is asked for the session, `focusResult` and `canFocus` answer `host-unavailable`, as on the other hosts. They answered `failed`.
