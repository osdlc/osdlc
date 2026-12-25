# @osdlc/process-table

## [Unreleased]

## [0.2.0] - 2026-12-25

### Changed

- 3bd6a93: `readProcessTableAsync`: the process table, and each process's details, working folder and arguments, read without blocking the event loop while `ps` or `lsof` runs. It gives the same results as `readProcessTable`, takes `AsyncCommandRunner`s for `ps` and `lsof`, and an optional `signal` that stops the reads. New types: `AsyncProcessTable` and `AsyncProcessTableOptions`.
- Updated dependencies:
  - @osdlc/command-seam@0.16.3

## [0.1.1] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/command-seam@0.16.1

### Fixed

- 0ede810: `readProcessTable` returned null when `TMPDIR` named a folder that does not exist. `ps` and `lsof` now run in `/` then.

  Also fixed:

  - `details` and `argv` leave out a process that replaced itself with a program whose name only starts the same (`nodemon`, then `node`). They took it for the program in the row.
  - `details` on Linux leaves out a process that has exited and that its parent has not collected yet, unless the table already showed it as exited.
  - `env` keeps the first of two values for a name on Linux, as it does on macOS and as `getenv` does. It kept the last.
  - `env` on macOS keeps a variable named like a property of every object, such as `constructor`, and a value that holds a no-break space before text shaped like `NAME=`.
  - A command line that starts with a no-break space keeps it. It was dropped, so `details` and `argv` left the process out. A line of `ps` output with a Unicode line separator in it is read, not passed over.
  - `argv` on macOS leaves out a process whose first argument is empty, as on Linux.
  - `commandWords` no longer splits at a no-break space or another space outside ASCII, which `ps` prints as part of an argument.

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
