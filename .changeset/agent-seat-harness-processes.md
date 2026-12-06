---
'@osdlc/agent-seat': minor
---

`listHarnessProcesses` lists every harness process on the machine, whatever started it, and says which pane each one runs in.

`listHarnessProcesses(opts)` reads the process table and returns each Claude Code, Codex, Cursor, OpenCode and Pi process with its `harness`, `pid`, `ppid`, working folder, terminal, the harness's own `conversationId` where it can be read, and the `sessionId` it was opened for when this package opened it. A harness a person started in a plain terminal is listed too, so a supervisor can see that work is already in hand. `complete` is false when the process table could not be read, and on Windows. It only reads: nothing sends to, focuses or closes a process.

With `hosts`, each host is listed once and joined: a process in a listed pane has `host` and `handle`, and each listed session has `processes`, every harness process in its pane (an empty list when the pane holds none, absent when the host gives nothing to match by). `FoundSession` gains `pid` and `tty`, the join keys: `tmux` reports both, `wezterm` the `tty`, `herdr-app` the foreground `pid`. `Host.paneEnv` names a variable a host sets in each pane to its handle; `orca` declares `ORCA_TERMINAL_HANDLE`.

The conversation id comes from the file Claude Code keeps per process (it follows `/clear`), else from an id on the command line.

`tmuxListAllArgv` prints two more fields (the pane's process and terminal) and `parseTmuxSessions` reads that format. `tmuxPaneArgv` and `tmuxLivePaneArgv` replace `tmuxWindowNameArgv` and `tmuxSessionTitleArgv`: they print the pane's process and terminal as well as the window name.

The process listing is experimental: placing a process in a host's pane has been run on macOS only, and Claude Code's per-process file is not documented.
