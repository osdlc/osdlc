---
id: D-09
type: decision
state: accepted
created: 2026-12-05
---

# D-09: A `list` part, and the caller's session id in results

## Decision

- A new optional part, `list()`, returns every session a host shows, in every folder:
  `{ sessions: FoundSession[], complete: boolean }`.
- `complete` is false when the host could not be read in full: the app did not answer, its
  output could not be read, or a window was unreachable. `complete: true` with no sessions means
  the host shows none. A server known to be stopped (tmux, herdr, herdr-core) is a complete,
  empty answer. `list` never throws.
- `FoundSession.sessionId` is the caller's session id the pane was opened for, or null. `list`
  sets it on every session, and `find` sets it where the host knows it.
- A launch with a session id sets `AGENT_SEAT_SESSION_ID` (`SESSION_ID_ENV`) in the pane, so a
  process there can tell which session it is. POSIX only. The caller's own `env` value for that
  name wins.
- A host has `list` only when its app can enumerate everything: `tmux`, `orca`, `herdr`,
  `herdr-app`, `wezterm` and `vscode`. The others lack the part, and `requirePart` says so.
- Free-form labels on a session are not added.

## Why

A client that restarts has lost its own record of what it opened. `find` needs a `cwd`, so the
client could only ask about folders it still remembered. It also could not tell "this host has no
sessions" from "this host did not answer", and so could not safely forget or reopen a session.
`list` answers the first, `complete` the second, and `sessionId` in the result lets the client
match what it finds to its own records (#1198, #1199).

The variable covers the other direction: a hook or wrapper running in the pane learns the id
without the caller threading it through each harness's flags.

## Options considered

- **An optional `cwd` on `FindQuery`.** One part fewer. But `FindQuery` also addresses `send`,
  `focus`, `capture`, `interrupt` and `close`, where "no cwd" would mean "any session", and a
  `find` result has no place to say it is incomplete.
- **A `list` part (chosen).** A host declares it like any other part (D-01), and the result type
  can carry `complete`.
- **A labels map on a session (#1199).** Held. Only some apps can store labels (herdr-core and
  tmux can; WezTerm, Orca and cmux cannot), so the other hosts would need a state file that a
  second process may not see. The session id is the one label every client needs, and a client
  can key its own data by it. To be reopened when a client needs more than the id.
- **The variable on Windows.** Left out. A variable there puts the command behind PowerShell
  (see the README's known limits), which would change every Windows launch that carries an id.

## Consequences

- tmux stores the id on the session as a user option (`@agent-seat-session`, base64url), set in
  the same invocation that creates the session. `list` runs `tmux -u`: without it, under a
  non-UTF-8 locale (cron, launchd), tmux prints `_` for the tabs between fields. A line that
  is not in the format makes the listing incomplete.
- `orca` and `herdr` remember panes in files and read those files back to name the session of
  a listed pane. The apps reissue pane ids after a restart, so the id is never enough: both
  also compare the folder. A `find` with a session id reads only that session's file.
- `wezterm` panes report a folder that moves, so the folder cannot be the second check. The
  session id is written in the pane's spawn record, which counts only while the pane is still
  on the tty recorded at spawn.
- How the variable is set depends on how the host runs the command. A host that runs the argv
  itself (`tmux`, `wezterm`, `herdr-app`, the editor companions) gets
  `env AGENT_SEAT_SESSION_ID=<id> <harness> …` (`commandArgv`). A host that types a line into
  the person's shell (`orca`, `cmux`, `otty`, `herdr`, `window`) gets the plain prefix
  `AGENT_SEAT_SESSION_ID=<id> <harness> …` (`commandLine`): under `env` the shell would no
  longer resolve a harness that is an alias or a function. The `terminal` host sets it in the
  child's environment, so its "not on PATH" check still names the harness.
- The `window` host now applies `CommandRequest.env`, which it dropped before.
