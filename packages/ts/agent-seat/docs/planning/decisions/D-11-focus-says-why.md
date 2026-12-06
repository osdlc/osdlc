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
  a `Result` from `@osdlc/result`: `{ ok: true }` or `{ ok: false, error }`.
- The error is a `Failure`: a `kind`, a `message` for a person, and a `detail` (what the
  host's command printed) and a `hint` where there is one. The kinds are `not-found`,
  `host-unavailable`, `unsupported` and `failed`.
- The kind comes from what happened, not from which step met it. One mapper reads a failed
  host command (`focusFailure`, over command-seam's `classifyFailure`):

  | The command | Kind |
  |---|---|
  | is not installed, cannot be run, or timed out | `host-unavailable` |
  | could not start because the query's folder is gone | `not-found` |
  | failed any other way, as a lookup | `host-unavailable` |
  | failed any other way, as the call that moves | `failed` |

  A lookup that failed says nothing about the session, so it is never `failed` or `not-found`
  on its own. The folder rule applies on the hosts that run their command in the query's
  folder: tmux, WezTerm, otty, herdr, cmux and Orca.

  A host overrides this only where it knows more: Orca's `selector_not_found` is `not-found`,
  `herdr-app` exit 2 (no window) is `host-unavailable`, a JetBrains plugin without the endpoint
  is `unsupported`.
- A server that is not running is `not-found` where the first session starts it (tmux, the
  herdr-core behind `herdr-app`): the thing to offer is a new session. It is
  `host-unavailable` where a person must start the app (Orca, cmux, WezTerm, otty, herdr, the
  editors). A stopped herdr-core is only known on macOS; on Linux no socket reads as "not
  found here", which is `host-unavailable`.
- `tryFocus(host, query)` and `checkFocus(host, query)` are the calls a caller uses. They work
  on any host: no `focus` part is `unsupported`, and a host with only the boolean `focus` is
  asked through its `find` (nothing there is `not-found`, anything else `failed`).
- `canFocus` moves nothing on screen. `ok` means the host answers and shows the session. It is
  not a promise that the focus call will succeed. For the same state it gives the same kind as
  `focusResult`.
- A host writes one function, which `focusParts` turns into the three parts, so the boolean
  and the reason cannot disagree. `focusParts` and `notFocused` are exported for hosts written
  outside this package.
- `FoundSession.title` is the title the host shows for the pane now, from `find` and `list`.
  Null when the host reports none; absent from a host that cannot report it. `orca`,
  `herdr-app`, `tmux` and `wezterm` report it.

## Why

A caller that shows a "go to session" control needs to tell a person what to do when it does
nothing: open a session, start the app, or stop trying (#1204). A boolean cannot say which.

A result object in place of the boolean would break callers without an error: an object is
always truthy, so `if (host.focus(query))` would pass on every failure. New parts leave that
code correct.

The failure uses the repository's `Failure` shape so a caller handles it like a failure from
`typed-git`, `typed-gh` or `command-seam`, and so the host's own words reach the person:
`message` is the first line the command printed (or the message of its JSON error), `detail`
the rest.

A caller with its own picker wants to label each session the way the person sees it (#1203).
The title a session was opened with is already in the caller's hands; the one it shows now is
only in the host.

## Options considered

- **Change `focus` to return the result.** One part, but a silent break for every caller that
  tests the boolean.
- **New parts and two functions over any host (chosen).**
- **Only the functions, no parts.** The functions would need to know each host's internals to
  find the reason.
- **A flat `{ ok: false, reason, detail? }`.** Smaller, but a second failure shape in the
  repository, with `detail` doing the work of both `message` and `detail`.
- **Each host picks the kind at each step.** That is how the first draft worked: a timeout was
  `host-unavailable` when it hit the listing and `failed` when it hit the focus call. One
  mapper removes the difference.
- **`canFocus` as a field on each listed session.** No extra call, but most of the answer is
  about the host (is its window open, is the caller inside tmux), and a listing would pay for
  it on every session whether or not anyone asks.

## Consequences

- `@osdlc/agent-seat` depends on `@osdlc/result`.
- `HostPart` gains `focusResult` and `canFocus`. A `Record<HostPart, …>` outside this package
  needs the two keys.
- `tryFocus` and `checkFocus` use a host's `focusResult` and `canFocus` only while its `focus`
  is the one they were built with. A host made as `{ ...hosts.tmux, focus: mine }` is asked
  through `mine`.
- tmux outside a tmux client is `unsupported`: `switch-client` needs a client, and a program
  that is not inside tmux will never have one.
- On `herdr-app`, a terminal the window does not show is `failed` from `canFocus`: that is
  what `agent.focus` answers for it (R-10). The window adopts a new terminal a moment after
  launch, so a retry can succeed.
- On cmux, focus reads the workspace list first. Bringing a workspace forward needs the
  socket, and a session saved in the hook store does not show that the socket answers.
- On Orca, several agent terminals at one folder with none opened for the session is
  `not-found` with a message that says so: the host picks none, as `send` does. A session
  whose terminal has closed is `not-found` with a message that says that.
- A VS Code reply that is not ok does not say whether the window was reached or the extension
  refused, so it is `host-unavailable` from both parts. `canFocus` matches terminals by the
  rule `find` uses; the extension applies its own rule when it brings one forward.
- On JetBrains, `canFocus` counts every terminal the IDE lists at the folder, as `find` does,
  whether or not its process is alive. What the plugin's `focus` does with a finished one is
  not recorded.
- `find` on tmux costs the same one call as before: `has-session` and the window name are
  chained in one tmux command. `find` and `list` on `herdr-app` cost one more call
  (`herdr-app ls`) when there is a terminal to name.
- The tmux `list` format gains a field (`#{window_name}`), so the parser reads five
  tab-separated fields. tmux 3.8 keeps tabs out of a window name (R-01); the parser still
  takes the path from the first tab that is followed by `/`.
- On Orca the title is not a stable label: the program in the terminal sets it, and it goes
  back to the folder when the program exits (R-02).
