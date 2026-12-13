---
"@osdlc/repo-cleaner": minor
---

Name a process that blocks a worktree by its command line and the app it runs in. Each holder in `evidence.liveProcesses` and `evidence.idleShells` now carries `args`, its command line cut to 120 characters, and `app`, the macOS app or terminal it runs under (`iTerm`, `tmux`), where they can be read. The `live-process` note shows `args` in place of a name that says little by itself, such as Claude Code's version string or `node`, and adds the app: `claude --resume (pid 58265, in iTerm)`. The `live-process` refusal's `processes` carry `args` and `app` too. The default probe reads the process table through `@osdlc/process-table` once a worktree has a process in it; where it cannot, a process is named by its `lsof` name as before. A shell the table does not list now counts as busy, and a table that lists no process counts as unreadable.
