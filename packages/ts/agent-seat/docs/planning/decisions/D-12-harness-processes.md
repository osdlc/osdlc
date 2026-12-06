---
id: D-12
type: decision
state: accepted
created: 2026-12-06
---

# D-12: Harness processes are read from the process table, and joined to panes on request

## Decision

- `listHarnessProcesses(opts)` returns every harness process on the machine: `harness`, `pid`,
  `ppid`, `cwd`, `tty`, `conversationId`, `sessionId`. It is a free function, not a host part:
  the answer does not belong to any host.
- It is read-only. It runs `ps`, and `lsof` on macOS, reads `/proc` on Linux, and reads the
  file Claude Code keeps per process. Nothing in the package acts on a process that is not in
  a pane.
- What makes a command line a harness is `@osdlc/detect-harness`'s `harnessOfCommand`, over
  `LOCATIONS[harness].process`. This package keeps no table of harnesses (D-04).
- With `hosts`, the call also lists each host and joins the two: a process in a listed pane
  gets `host` and `handle`, and each listed session gets `processes`. The join is by the
  pane's terminal (`FoundSession.tty`), by the pane's process (`FoundSession.pid`, matched
  against the process and its ancestors), or by a variable the host sets in the pane to its
  handle (`Host.paneEnv`). `tmux` reports `pid` and `tty`, `wezterm` reports `tty`,
  `herdr-app` reports `pid`, and `orca` declares `paneEnv: 'ORCA_TERMINAL_HANDLE'`.
- `host.list()` on its own does not fill `processes`. A session has the field only from
  `listHarnessProcesses`, and only where its pane can be matched: an empty list means "matched,
  no harness", absent means "this host gives nothing to match by".
- A mark places a process only in a pane the host lists, and never a process that has `TMUX`
  in its environment.
- The harness's own id is named `conversationId` here. It is the same value `session` returns
  as `harnessSessionId` (D-03).
- Everything new is experimental.

## Why

A supervisor needs to know that work is already in hand before it opens a session for it. A
harness a person started in a plain terminal is in no host's listing (#1206). And a host's
session says which pane, not which programs: one pane can hold several harness processes, or
one the host did not start (#1205).

Both are the same question, "which harness processes exist, and where", so one call answers
both. Answering #1205 inside each host's `list` would have put a process-table read into
every listing, and into hosts that cannot place a process at all.

The classifier is in `detect-harness` because that package already holds what is known about
each harness and checks its table against the harness reference corpus. The corpus gained two
subjects for this, `cli/process` and `cli/process-record`, with a probe method and study
results for the five harnesses.

The join key is on `FoundSession` so that a caller with its own process data can join too, and
so the rule is the host's to declare: the lister has no branch on a host's name (D-01).

`conversationId` and not `harnessSessionId`: on a process the two meanings of "session" sit
side by side. The value names a conversation, which outlives the process and can be replaced
inside it. #1166 asks `@osdlc/observe` for the same rename. `session`'s result keeps its name
until that is settled, and the two can be aligned in one change.

## Options considered

- **A `processes` field filled by every host's `list` (#1205 as filed).** Every listing would
  pay for a process-table read, and five hosts could only ever leave it absent.
- **One call that lists processes and joins on request (chosen).**
- **A separate package.** The join needs the hosts, and the consumer already depends on this
  package for them.
- **Read each harness's transcript folder for the conversation id.** It gives an id for more
  harnesses, but it guesses which transcript belongs to which process when two run in one
  folder. Only Claude Code keeps a record keyed by pid; the others report an id only when it is
  on the command line.

## Consequences

- `tmuxListAllArgv`'s format has two more fields, and `find` on tmux reads them in the call it
  already makes. `parseTmuxSessions` reads the new format only.
- Reading Claude Code's per-process file depends on an undocumented layout. When it is absent
  or does not parse, the id falls back to the command line, so a change there loses accuracy
  and breaks nothing.
- Not done: matching every pane of a tmux session, a terminal for `herdr-app`, and a mark for
  `cmux`, `otty` and `herdr`. Each is a host declaring one more field.

## Evidence

[R-11](../research/harness-processes.md).
