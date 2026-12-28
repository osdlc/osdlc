---
"@osdlc/agent-seat": patch
---

Fixed:

- With the process's own folder removed, `find`, `capture`, `send` and `close` no longer throw on the `herdr`, `cmux`, `jetbrains` and `vscode` hosts when the query's `cwd` is relative or empty. Such a `cwd` names no folder, so it matches none of the absolute ones the apps report.
- When the runner throws while `tmux` or `orca` is asked for the session, `focusResult` and `canFocus` answer `host-unavailable`, as on the other hosts. They answered `failed`.
