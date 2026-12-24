---
id: D-01
type: decision
state: proposed
created: 2026-12-06
---

# D-01: `ps`, `lsof` and `/proc`, with no native code

## Decision

- The package is one read-only reader of the process table,
  written in TypeScript, with `@osdlc/command-seam` as its only dependency.
- It reads in two steps. `readProcessTable` reads every process's pid,
  parent and command line with one `ps` call. `details`, `cwds` and `argv`
  on the result read more about the pids they are given.
- On Linux everything but the table comes from `/proc`: `cmdline`, `environ`,
  `cwd`, `stat`, and `btime` in `/proc/stat`. No second command runs.
- On macOS it runs `ps` (`tty=`, `lstart=`, `comm=`, and `-E` for the
  environment) and `lsof -d cwd`.
- Every command runs under a UTF-8 locale (`en_US.UTF-8` on macOS, `C.UTF-8`
  on Linux) and `TZ=UTC`, set by the package.
- `argv` says what is known exactly. `first` is always the whole first
  argument. `argv` is every argument on Linux and null on macOS. `words` is
  the best there is: `argv`, or `first` and the rest of the row as words.
- `argv` and `details` leave out a process that is no longer the program its
  row shows, so a row and a later read never describe two programs.
- A failed read is a value, never a throw: null for the table, a pid left
  out of a map, a null field.
- `readProcessTableAsync` gives the same results without blocking the event
  loop (added for [#1335](https://github.com/osdlc/osdlc/issues/1335)). Both
  forms share what is read and how it is parsed, and differ only in how a
  command is run. An aborted read is a value too, as any failed read.
- On Linux the async form reads `/proc` with the synchronous calls, a few
  milliseconds at a time, and lets the event loop run in between. `readText`
  and `readLink` stay the same in both forms, and the files of one process are
  read together, so a pid that changes hands between them stays unlikely.
- It knows nothing about what a process is for: no harness, terminal app,
  repository or lock.
- Windows is not read. `readProcessTable` returns null.

## Why

- Five packages here each read the process table their own way:
  `agent-seat`, `observe`, `repo-cleaner`, `workstation-cleaner` and
  `file-lock`. Three of them read command lines or folders with no locale
  set or under the C locale, where macOS `ps` and `lsof` escape every
  non-ASCII byte. Only `agent-seat` asks for the first argument whole
  (`comm=`), so only it reads a program path that holds a space. A fix made
  in one did not reach the others.
- No published package does the job
  ([R-01](../research/prior-art.md)): the ones that are maintained return
  the joined command line, read no environment or folder, are async, or need
  a native build.
- Two steps keep the cost where the caller wants it. The whole table takes
  about 0.05 s on macOS. The environment and folder of every process would
  take longer and mostly fail, since most processes are another user's.
- `/proc` is exact, so Linux uses it wherever it can. `ps -E` on macOS joins
  the environment with spaces, and nothing else reaches it without a system
  call.
- The package sets the locale and time zone because a caller cannot be
  expected to know that `ps` output depends on them.
- A value that says "not known" lets a caller tell "nothing is running" from
  "I could not look", which matters to anything that decides whether work is
  already in hand.

## Not done

- **Every argument on macOS.** The system keeps them apart, and
  `sysctl(KERN_PROCARGS2)` returns them for the caller's own processes. The
  options are a script run by `/usr/bin/perl` making the system call by
  number, `node:ffi`, or a small Rust helper shipped through
  `@osdlc/npm-binary`. R-01 records what was tried. Each adds something to
  rely on, so none is in this version. `ProcessArgv.argv` is null on macOS
  until one is, and is the place the answer will go. The `node:ffi` route is
  now its own package, `@osdlc/macos-procargs`; this package does not call it
  yet.
- **A read of every process's details.** `details`, `cwds` and `argv` take
  pids. `observe` reads every environment and `repo-cleaner` every working
  folder; when they move here, a call with no pids can mean the whole
  machine.
- **Telling a failed read from an empty one.** A `ps` or `lsof` call that
  could not be run leaves every pid out of the map, the same as processes
  that have gone. `repo-cleaner` must not take "could not look" for "nobody
  holds this folder", so it will need the difference; the shape is decided
  when it moves here.
- **Windows.** No caller needs it yet.

## Would reopen this

- A caller that needs every argument on macOS, enough to accept one of the
  three options above.
- A caller on Windows.
- macOS removing `ps -E`, `lsof` or `comm=`.
