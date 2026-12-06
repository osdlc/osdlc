---
'@osdlc/agent-seat': minor
---

`find` and `list` report the title a session shows now, and focus can say why it failed.

`FoundSession.title` is what the host shows for the pane now, after any rename, not the title the session was opened with: Orca's terminal title, the Herdr app's tab name, the name of a tmux session's current window, and WezTerm's tab title (else the pane's). It is null when the host reports none and absent on the other hosts.

`tryFocus(host, query)` brings a session forward and returns `{ ok: true }` or `{ ok: false, error }`. The error is a `Failure` from `@osdlc/result`: `kind` is `not-found`, `host-unavailable`, `unsupported` or `failed`, `message` is one sentence for a person (the host's own first line when its command printed an error) and `detail` is everything the command printed. `checkFocus(host, query)` answers the same question without moving anything on screen. Both work on any host: one with no `focus` part answers `unsupported`, and one with only the boolean `focus` is asked through its `find`. The built-in hosts back them with two new optional parts, `focusResult` and `canFocus`. `focus` itself still returns a boolean.

The kind does not depend on which host command met the problem: a command that is not installed or does not answer in time is `host-unavailable`, whether it was the lookup or the call that moves. A query folder that no longer exists is `not-found` on the hosts that run their command in it (`tmux`, `wezterm`, `otty`, `herdr`, `cmux`, `orca`).

For a host of your own, `focusParts(fn)` makes the three focus parts from one function and `notFocused(kind, message)` builds a failure.

Changes a caller may notice:

- `HostPart` gains `focusResult` and `canFocus`, so a `Record<HostPart, …>` outside this package needs the two keys.
- The package depends on `@osdlc/result`.
- `tmuxListAllArgv` asks for one more field, the window name. New `tmuxWindowNameArgv(name)` reads it for one session, and `tmuxSessionTitleArgv(name)` checks the session exists and reads it in one tmux call, which is what `find` now runs in place of `has-session`.
- `parseOrcaFindResponse` results carry `title`.
- `find` and `list` run one more host command on `herdr-app` (`herdr-app ls`, when there is a terminal to name).
