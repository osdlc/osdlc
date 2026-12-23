---
id: D-01
type: decision
state: proposed
created: 2026-12-13
---

# D-01: `sysctl` through `node:ffi`, and null where that cannot be done

## Decision

- The package makes one system call, `sysctl` with `KERN_PROCARGS2`, through
  Node.js's `node:ffi`, and parses what it returns. It is TypeScript only: no
  native addon, no helper binary, no child process, no dependency.
- It is its own package. It does not depend on `@osdlc/process-table`, and
  that package does not depend on it yet.
- `readProcArgs(pid)` returns the executable path, every argument and the
  starting environment, or null. Null covers every "not known": a process
  that has gone, another user's process, and a machine or runtime where the
  call cannot be made. It never throws.
- `procArgsSupport()` says whether the call can be made here, with a reason
  when it cannot: `not-macos`, `no-ffi` or `ffi-refused`.
- `engines.node` is `>=22`, as for every library here. The package installs
  and imports everywhere and reads only on macOS under Node.js 26.9 or later,
  or 26.1 to 26.8 started with `--experimental-ffi`.
- `node:ffi` is loaded on the first call, through
  `process.getBuiltinModule`, not with an `import` at the top of the module.
- The parser, `parseProcArgs`, is exported and runs on any system.
- The arguments are found by position: they start at the next multiple of
  8 bytes after the path. The parser does not skip NULs to find them.
- The environment ends at an empty string, or at an entry named `pfz` or
  `stack_guard` that starts on a multiple of 8 bytes.
- A read that fills the whole buffer is null.
- `env` is null when the bytes end where the kernel ends them for an
  environment it leaves out, and an object, which may be empty, when they go
  on. That place is the last argument, or one string later for each empty
  argument at the start.
- When NULs follow the last argument, the environment starts after them,
  unless one of the kernel's own strings stands there. Then it is empty.
- The package does not hide Node.js's warning that `node:ffi` is
  experimental.

## Why

- `@osdlc/process-table` returns `argv: null` on macOS, because `ps` joins
  the arguments. Its D-01 lists three ways to get them: a script run by
  `/usr/bin/perl`, `node:ffi`, or a Rust helper. The owner chose a TypeScript
  version as a package of its own.
- `node:ffi` needs nothing outside Node.js. The perl route rests on macOS
  keeping `/usr/bin/perl` and on two system-call numbers, and starts a
  process. The Rust route is a binary to build, sign and publish for each
  platform.
- A package of its own keeps the experimental dependency out of
  `process-table`, which runs on Node.js 22 and must not print a warning for
  callers who never ask for exact arguments. A caller chooses to add this
  one.
- Null and a support call, not a throw, match `process-table`: a failed read
  is a value. A caller can depend on the package on every platform and fall
  back to `ps` in one `if`.
- `engines.node` stays at `>=22` because a library's range here is never
  wider than a dependency's ([S-package-shape-ts](../../../../../../docs/planning/standards/S-package-shape-ts.md)).
  At `>=26.9`, no library that supports Node.js 22 could depend on this one.
- A top-level `import 'node:ffi'` fails the whole module on Node.js 22 and
  24. Loading it on first use also keeps the warning away from a program
  that imports the package and never reads.
- Position, not skipping: the kernel pads the path to the pointer size
  ([R-01](../research/R-01-kern-procargs2.md)). A reader that skips every NUL
  after the path also skips an empty first argument, and then returns the
  first environment entry as the last argument. Returning the wrong
  arguments without a sign is the failure this package exists to remove.
- The `env` rule follows what the kernel does: it either stops at the end of
  the arguments, as it counts them, or goes on through the environment and its own strings
  ([R-01](../research/R-01-kern-procargs2.md)).
- One string later for each empty first argument: the kernel miscounts there
  ([R-01](../research/R-01-kern-procargs2.md)). Without the rule, the first
  variable of an environment the kernel leaves out reads as the whole of it.
- NULs after the last argument: a program that writes a short title over its
  arguments, as Node.js does for `process.title`, leaves more NULs than it
  has arguments. A reader that stops at the first one returns an empty
  environment for a process that has one.
- The two names: the kernel's own strings follow the environment, and
  nothing but padding marks where they begin. When no padding is needed, a
  reader that waits for an empty string returns the kernel's strings as
  variables, for a process read in its first moments. The kernel always adds
  `pfz` first ([R-01](../research/R-01-kern-procargs2.md)). `stack_guard`,
  which it also always adds, covers a kernel that does not. Two names at one position is
  the smallest rule that finds the boundary.
- A full buffer: the kernel returns the end of data that does not fit, with
  no error, and takes no larger buffer. Null is the only honest answer.
- Hiding a warning changes what the whole program prints. A library should
  not decide that. The README says how the program can.

## Not done

- **Listing processes.** The package reads one pid. A caller gets the pids
  from `ps` or from `@osdlc/process-table`. `sysctl` with `KERN_PROC_ALL`
  would list them, and is not needed while those do.
- **The working folder.** `proc_pidinfo` with `PROC_PIDVNODEPATHINFO` gives
  it, through the same `node:ffi`. `process-table` reads it with `lsof`
  today.
- **Why a read failed.** The kernel returns the same error for "no such
  process" and "another user's process", so there is nothing to pass on.
- **Bun.** `bun:ffi` could make the same call. `parseProcArgs` is exported so
  a Bun caller can use it with their own call.
- **Raw bytes.** Arguments are decoded as UTF-8. No caller has asked for the
  bytes of an argument that is not UTF-8.
- **Filling `argv` in `@osdlc/process-table`.** That package can call this
  one on macOS and keep null as the fallback. It is a change to a published
  library's behaviour, so it is its own decision there.

## Would reopen this

- `node:ffi` leaves Node.js, or changes so that the call cannot be made.
- `node:ffi` becomes stable: the warning and the "experimental" notes go.
- A macOS release changes the layout of the bytes, or the name of the first
  string the kernel adds. The live tests on macOS would fail first: they read
  a process with an empty first argument, one with no environment, one the
  kernel hides the environment of, and eight new processes whose environments
  differ by one byte each.
- A caller needs Bun, or the working folder, or a list of processes, without
  a child process.
