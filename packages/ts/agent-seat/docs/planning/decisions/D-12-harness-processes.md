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
- It is read-only. Through `@osdlc/process-table` it runs `ps`, and `lsof` on macOS, and
  reads `/proc` on Linux; it reads the file Claude Code keeps per process itself. Nothing in the package acts on a process that is not in
  a pane.
- What is known about each harness stays where it already lives, and this package keeps no
  table of harnesses (D-04). What makes a command line a harness is `@osdlc/detect-harness`'s
  `harnessOfCommand`, over `LOCATIONS[harness].process`. Where a harness keeps its
  per-process file is its `processRecordPath`. Which flag carries a session id is
  `@osdlc/agent-call`'s `sessionIdFromArgv`, the inverse of the flags that package writes.
- With `hosts`, the call also lists each host and joins the two: a process in a listed pane
  gets `host` and `handle`, and each listed session gets `processes`. The join is by the
  pane's terminal (`FoundSession.tty`), by the pane's process (`FoundSession.pid`, matched
  against the process and its ancestors), or by a variable the host sets in the pane to its
  handle (`Host.paneEnv`). `tmux` reports `pid` and `tty`, `wezterm` reports `tty`,
  `herdr-app` reports `pid`, and `orca` declares `paneEnv: 'ORCA_TERMINAL_HANDLE'`.
- `host.list()` on its own does not fill `processes`. A session has the field only from
  `listHarnessProcesses`, and only where its pane can be matched: an empty list means "matched,
  no harness", absent means "this host gives nothing to match by".
- The order is terminal, then mark, then process. A pane on another terminal than the process
  is never matched through an ancestor: an app started from a pane is above everything in the
  app's own terminals.
- A mark places a process only in a pane the host lists, and only when the process is on the
  terminal of the topmost process that carries the mark (or has no terminal). Everything
  started from a pane inherits the mark, a multiplexer's server and its panes included, and
  those are not the host's pane. No multiplexer is named in the rule.
- When the environment of a harness process could not be read, `processes` is left off the
  sessions of a host that marks its panes.
- Claude Code's file is looked for under the process's own home and `CLAUDE_CONFIG_DIR`. A
  file that began before the process started is an earlier process's and is not used.
- The harness's own id is named `conversationId` here. It is the same value `session`
  returns, under the same name since [D-13](D-13-conversation-id.md).
- `envKeys` returns the variables a caller names, in `env` on each process, from the read that
  gives `sessionId` (#1512). Only named variables are returned: an environment holds secrets.
  On macOS a returned value can still hold the text of the next variable, when that one's name
  is not letters, digits and `_`: `ps` does not mark where a value ends.
  The same holds for `sessionId`. The guide says so.
  When a process's environment could not be read, `env` is empty and no other process's stands
  in for it.
- `listHarnessProcessesAsync` gives the same listing over `readProcessTableAsync` (#1513). The
  two share everything but the reads. An aborted read lists no process and is not `complete`: a
  partial list would pass for "not running". A host's `list` stays synchronous, so asking the
  hosts still blocks.
- A process called `agent` can be Cursor's CLI, Grok Build or neither. The listing stays
  read-only: it leaves such a process out unless its command line names Cursor's folder. With
  `allowExec` it runs the program's `--help` to tell (#1514), as detect-harness's D-02 has a
  caller opt in to running anything. A program is run only when the process shows its
  environment, so not another user's.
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

`conversationId` and not `harnessSessionId`, the name `session`'s result had then: on a
process the two meanings of "session" sit side by side. The value names a conversation, which
outlives the process and can be replaced inside it. #1166 asks `@osdlc/observe` for the same
rename. D-13 then renamed `session`'s result to match.

## Options considered

- **A `processes` field filled by every host's `list` (#1205 as filed).** Every listing would
  pay for a process-table read, and five hosts could only ever leave it absent.
- **One call that lists processes and joins on request (chosen).**
- **A separate package.** The join needs the hosts, and the consumer already depends on this
  package for them.
- **A `listings` option, to pass a listing already read.** Dropped: the call returns each
  host's listing, so a caller needs no second read, and it added a mode where a mark could
  not be used.
- **A check for `TMUX` in the environment** to refuse an inherited mark. It named one
  multiplexer, and refused every Orca terminal when Orca itself was started from tmux.
- **Read each harness's transcript folder for the conversation id.** It gives an id for more
  harnesses, but it guesses which transcript belongs to which process when two run in one
  folder. Only Claude Code keeps a record keyed by pid; the others report an id only when it is
  on the command line.

## Consequences

- `tmuxListAllArgv`'s format has two more fields, and `find` on tmux reads them in the call it
  already makes. `parseTmuxSessions` reads the new format only. The two builders that read a
  session's window name are now `tmuxPaneArgv` and `tmuxLivePaneArgv`, named for what they
  read.
- Reading Claude Code's per-process file depends on an undocumented layout. When it is absent
  or does not parse, the id falls back to the command line, so a change there loses accuracy
  and breaks nothing.
- Not done: matching every pane of a tmux session, a terminal for `herdr-app`, and a mark for
  `cmux`, `otty` and `herdr`. Each is a host declaring one more field.
- `ps` joins arguments with spaces. A row that this could change (a program path with a space,
  a subcommand's name after the program) is settled by the exact arguments on Linux and by
  the exact first argument on macOS, where the rest is still words. There, a subcommand's
  name followed by two or more words and no flag, on a terminal, is read as a prompt. The
  miss it leaves (a two-word prompt) is smaller than the one it closes: a person's
  `claude "update the changelog"` not being seen as work in hand.
- A dead pane is not matched: tmux keeps its terminal's name after the system has given the
  terminal to another process.
- The process table is read by `@osdlc/process-table`, which started as this package's
  reader. `@osdlc/observe` and `@osdlc/repo-cleaner` still have their own, with different
  rules for locale and for a value that holds a space, and can move to it.
- Not done: an id for Codex and Pi from the variable each sets for its child processes
  (`CODEX_THREAD_ID`, `PI_SESSION_ID`). It would be known only while a child runs.

## Evidence

[R-11](../research/harness-processes.md).
