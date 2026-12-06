---
'@osdlc/agent-seat': minor
---

`find` and `list` report the title a session shows now, and focus can say why it failed.

`FoundSession.title` is what the host shows for the pane now, after any rename, not the title the session was opened with: Orca's terminal title, the Herdr app's tab name, the name of a tmux session's current window, and WezTerm's tab title (else the pane's). It is null when the host reports none and absent on the other hosts.

`tryFocus(host, query)` brings a session forward and returns `{ ok: true }` or `{ ok: false, reason, detail? }`, where `reason` is `not-found`, `host-unavailable`, `unsupported` or `failed`. `checkFocus(host, query)` answers the same question without moving anything on screen. Both work on any host: one with no `focus` part answers `unsupported`. The built-in hosts back them with two new optional parts, `focusResult` and `canFocus`. `focus` itself still returns a boolean.

Changes a caller may notice:

- `HostPart` gains `focusResult` and `canFocus`, so a `Record<HostPart, …>` outside this package needs the two keys.
- `tmuxListAllArgv` asks for one more field, the window name, and `parseTmuxSessions` reads five tab-separated fields. New `tmuxWindowNameArgv(name)` reads it for one session.
- `parseOrcaFindResponse` results carry `title`.
- `find` runs one more host command on `tmux` (the window name) and on `herdr-app` (`herdr-app ls`, when there is a terminal to name).
