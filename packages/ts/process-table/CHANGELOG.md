# @osdlc/process-table

## 0.1.0

- First version. `readProcessTable()` reads every process on macOS or Linux
  with its parent and command line, and returns a `ProcessTable` whose
  `details`, `cwds` and `argv` read the terminal, start time, environment,
  working folder and exact arguments of the processes they are given. Linux
  is read from `/proc`; macOS through `ps` and `lsof`, under a UTF-8 locale
  and in UTC. Read-only and synchronous; null on Windows and when `ps`
  fails. `commandWords` splits a joined command line, and
  `psProcessTableArgv`, `psDetailsArgv`, `psFirstArgArgv` and `lsofCwdArgv`
  (experimental) are the argument lists it runs, for fakes in tests. The
  reader was `@osdlc/agent-seat`'s.
