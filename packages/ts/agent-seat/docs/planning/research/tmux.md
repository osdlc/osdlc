---
id: R-01
type: research
state: current
created: 2026-09-25
---

# tmux: driving a session for a dispatcher

Source: live checks against the installed tmux 3.6a binary, examined 2026-09-25. No tmux server
was running before the checks; a probe session was created and torn down afterward, confirmed
gone with `tmux ls`.

## Session creation

- **Verified.** `tmux new-session -d -s <name> -c <dir> -P -F '#{session_id} #{pane_id}' -- cat`
  creates a detached session running `cat` and prints its session id and pane id, for example
  `$0 %0`.

## Tagging and discovery

- **Verified.** `tmux set-option -t <session> @sd_task T-TEST` and `@sd_worktree <dir>` attach
  arbitrary key-value tags to a session.
- **Verified.** `tmux list-panes -a -F '...'` with a format string built from `#{session_name}`,
  `#{pane_id}`, `#{pane_current_path}`, `#{pane_pid}`, `#{pane_current_command}`,
  `dead=#{pane_dead}`, `task=#{@sd_task}` and `wt=#{@sd_worktree}` lists every pane on the
  server with the tags inlined.
- **Verified.** `tmux list-panes -a -f '#{==:#{@sd_task},T-TEST}' -F '#{pane_id}'` filters
  server-side by tag value and returns only the matching pane id.

## Sending input

- **Verified.** Two delivery paths both worked against a plain `cat` pane:
  - `load-buffer -b sdp -` (buffer content from stdin), then
    `paste-buffer -p -d -b sdp -t <session>`, then a separate `send-keys Enter`.
  - `send-keys -l 'text'`, then a separate `send-keys Enter`.
- **Verified.** Embedded newlines inside a pasted buffer are delivered as newlines, not as a
  submit. This differs from Orca, which always wraps a send in bracketed paste before its own
  separate Enter (see [`orca.md`](orca.md)) — a tmux pane running a TUI that
  does not itself request bracketed paste would instead see each embedded newline as its own
  Enter.
- **Not tested.** Neither path was run against Claude Code's own TUI, so paste/Enter timing and
  how it reacts to bracketed vs. unbracketed paste there are unconfirmed.

## Reading output

- **Verified.** `tmux capture-pane -p -t <session> -S -200` returns the last 200 lines of
  scrollback as plain text.
- **Not tested / no app-aware primitive exists.** tmux has no idle signal comparable to Orca's
  app-aware `terminal wait --for tui-idle`, which distinguishes "waiting for input" from "still
  computing quietly". tmux does have a coarser building block: the `monitor-silence <interval>`
  window option plus the `alert-silence` hook (verified in the tmux man page) fires on output
  quiescence alone, with no idea whether the pane is actually idle or just quiet. An "is this
  session idle" check would still have to be a heuristic — either built on repeated `capture-pane`
  snapshots, or on top of `monitor-silence`/`alert-silence` — see Open questions.

## Presence checks

- **Verified.** `tmux has-session -t <name>` exits 0 when the session exists, 1 when it does not.

## Naming rules

- **Verified.** tmux silently rewrites `.` and `:` in a session name to `_`. `bad.name` became
  `bad_name`. A later attempt to create `bad:name` then failed with `duplicate session: bad_name`,
  because it collided with the already-rewritten name.
- **Inferred.** Session names should stick to `[A-Za-z0-9_-]` to avoid silent rewrites and the
  name collisions they cause.

## Listing every session (added 2026-12-05)

Checked on tmux 3.8 against a throwaway server (`TMUX_TMPDIR` set to a fresh directory); see
`tests/tmux-live.test.ts`.

- **Verified.** A session holds user options: `set-option -t <name> @agent-seat-session <value>`
  stores a value, and it can be set in the same invocation as `new-session` after a `;` word.
- **Verified.** `tmux list-sessions -F '#{session_name}\t#{pane_dead}\t#{@agent-seat-session}\t#{session_path}'`
  prints one line per session on the server. An unset option prints as empty.
- **Verified.** `session_path` is the folder the session was opened in (`-c`), as given, and
  stays when the program changes folder or the pane is dead. `pane_current_path` is the
  resolved current folder (`/private/tmp/x` for `/tmp/x` on macOS) and empty for a dead pane.
- Verified (tmux 3.4, 2026-12-25): `rename-window` expands formats in the new name, and a
  `#(command)` in one runs that command. `##` stands for a plain `#`. A trailing `;` must be given
  as `\;`. `new-session -s` with a name in use fails with `duplicate session: <name>`, and the
  commands chained after it with `;` do not run.
- **Verified.** `#{window_name}` in that format is the name of the session's current window.
  tmux names a window after the program in it (`sleep`, `zsh`) until `rename-window` gives it
  another, which then stays. `rename-window` refuses a name holding a tab (`invalid window
  name`), so the name is safe as a tab-separated field.
- **Verified (tmux 3.8).** A program can also name its window, with the escape sequence
  `ESC k <name> ESC \` when `allow-rename` is on. A tab in that name is dropped: `foo<tab>bar`
  became `foobar`. The parser does not rely on it: it takes the path from the first tab that
  is followed by `/`.
- **Verified.** `tmux -u display-message -p -t '=<name>:' '#{window_name}'` prints that name for
  one session. With `-t '=<name>'` (no colon) it printed an empty line and exited 0, also for a
  session that exists. For a session that does not exist the colon form prints an empty line
  and exits 0.
- **Verified (tmux 3.8).** `tmux -u has-session -t '=<name>' \; display-message -p -t '=<name>:'
  '#{window_name}'` does both in one call: it prints the name and exits 0 for a session that
  exists, and prints `can't find session: <name>` and exits 1 for one that does not. `find`
  runs this, so the title costs no call of its own.
- **Verified (CI, Linux).** Right after `new-session -c <dir>`, `pane_current_path` can still
  be the server's own folder: the new process has not changed folder yet. `list` therefore
  reads `session_path`.
- **Verified.** Under `LANG=C` or an empty environment, tmux printed `_` for each tab of the
  format and for each non-ASCII character of a path (`probe_0__/private/tmp/w_rk`). With `-u`
  (`tmux -u list-sessions …`) the tabs and the path came out whole in both.
- **Verified.** With no server, the command exits 1 and stderr says `no server running on <socket>`
  or `error connecting to <socket> (No such file or directory)`.
- **Inferred.** The value is stored base64url so an id with a tab, a newline or a `#` cannot break
  the line format.

## Open questions

- How to detect idle vs. busy without polling `capture-pane` on a timer.
- Whether any of this needs to survive a reboot. tmux has no cold-restore step of its own — a killed
  tmux server loses scrollback outright, so any resumable state has to come from the engine's own
  session file (see the per-harness research, kept outside this package), not from tmux.

## Relevance to us

tmux gives find/tag/send/read primitives comparable to Orca's terminal CLI, with no app
dependency, but no idle detection and no cross-reboot persistence. It is a candidate second host
adapter alongside Orca; see the "Recommended shape" section of
[`orca.md`](orca.md) for how a host module should expose these.
