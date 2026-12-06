---
id: D-11
type: decision
state: accepted
created: 2026-12-05
---

# D-11: Focus says why it failed through new parts, and `title` is what the host shows now

## Decision

- `focus` keeps its boolean result. Two new optional parts carry the reason:
  `focusResult(query)` brings the session forward and `canFocus(query)` only asks. Both return
  `{ ok: true } | { ok: false; reason; detail? }`.
- The reasons are `not-found`, `host-unavailable`, `unsupported` and `failed`. `detail` is
  text for a person: the host's own message for `failed`, a short sentence otherwise.
- `tryFocus(host, query)` and `checkFocus(host, query)` are the calls a caller uses. They work
  on any host: no `focus` part is `unsupported`, and a host with only the boolean `focus`
  answers `failed` with no detail (`checkFocus` asks its `find`).
- `canFocus` moves nothing on screen. `ok` means the host answers and shows the session. It is
  not a promise that the focus call will succeed.
- A built-in host writes one function, which `focusParts` turns into the three parts, so the
  boolean and the reason cannot disagree.
- `FoundSession.title` is the title the host shows for the pane now, from `find` and `list`.
  Null when the host reports none; absent from a host that cannot report it. `orca`,
  `herdr-app`, `tmux` and `wezterm` report it.

## Why

A caller that shows a "go to session" control needs to tell a person what to do when it does
nothing: open a session, start the app, or stop trying (#1204). A boolean cannot say which.

A result object in place of the boolean would break callers without an error: an object is
always truthy, so `if (host.focus(query))` would pass on every failure. New parts leave that
code correct.

A caller with its own picker wants to label each session the way the person sees it (#1203).
The title a session was opened with is already in the caller's hands; the one it shows now is
only in the host.

## Options considered

- **Change `focus` to return the result.** One part, but a silent break for every caller that
  tests the boolean.
- **New parts and two functions over any host (chosen).**
- **Only the functions, no parts.** The functions would need to know each host's internals to
  find the reason.
- **`canFocus` as a field on each listed session.** No extra call, but most of the answer is
  about the host (is its window open, is the caller inside tmux), and a listing would pay for
  it on every session whether or not anyone asks.
- **A tmux server that is not running as `host-unavailable`.** tmux starts its server with the
  first session, so "no server" means "no session": the caller should offer to open one. It is
  `not-found`.

## Consequences

- `HostPart` gains `focusResult` and `canFocus`. A `Record<HostPart, …>` outside this package
  needs the two keys.
- tmux outside a tmux client is `unsupported`: `switch-client` needs a client, and a program
  that is not inside tmux will never have one.
- On `herdr-app`, a terminal the window does not show is `failed` from `canFocus`, since the
  window adopts a new terminal a moment after launch and a retry can succeed.
- `find` costs one more host call on two hosts: tmux reads the window name, and `herdr-app`
  reads the window's tabs when there is a terminal to name.
- The tmux `list` format gains a field (`#{window_name}`), so `parseTmuxSessions` reads five
  tab-separated fields.
- A host runs its command in the query's folder. When that folder no longer exists the command
  cannot start, and the reason is `host-unavailable` with the spawn error as `detail` where
  the host has one. `find` already answered "nothing" there; running these read-only commands
  somewhere else is a change for another time.
- On Orca, several agent terminals at one folder with none bound to the session is `not-found`
  with a `detail` that says so: the host picks none, as `send` does.
- On Orca the title is not a stable label: the program in the terminal sets it, and it goes
  back to the folder when the program exits (R-02).
