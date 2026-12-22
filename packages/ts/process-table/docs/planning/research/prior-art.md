---
id: R-01
type: research
state: current
created: 2026-12-06
---

# Prior art, and what each source of process data gives

Source: checks on macOS 26 with Node 24, examined 2026-12-06. A stand-in
process was started with an argument holding two spaces, an argument and a
folder holding non-ASCII letters, an empty argument, and an environment value
holding a space and an `=`. `ps-list` and `systeminformation` were installed
in a scratch folder and run against it. The other libraries were read (their
README and source), not run. The Linux statements were run in a container
(Debian 12, Node 24, procps `ps`).

The question: is there a library that returns, for chosen processes, the
exact arguments, the environment, the working folder, the terminal and the
start time, synchronously and without a native build?

## Libraries

- **Verified.** [`ps-list`](https://www.npmjs.com/package/ps-list) returns
  one row per process with the command line as one joined string. It runs
  `ps` under `LC_ALL=C`, so a non-ASCII byte comes back escaped. It is async
  and reads no environment, folder or terminal.
- **Verified.** [`systeminformation`](https://www.npmjs.com/package/systeminformation)
  `processes()` returns the command line joined, and under the C locale the
  stand-in's arguments were lost. It is async, reads no environment or
  folder, and is 883 KB unpacked.
- **Docs-only.** `find-process`, `pidtree` and `pidusage` answer narrower
  questions (find by name or port, list a tree, CPU and memory). None
  returns the environment, the folder or the arguments apart.
- **Docs-only.** `pid-cwd`, `ps-node` and `process-list` have had no release
  in years. `process-list` is a native addon.
- **Docs-only.** A native addon is ruled out here by `file-lock`'s D-01: it
  is a build step and a platform matrix that every consumer pays for.
- **Docs-only.** The Rust crate `sysinfo` reads the arguments apart, the
  environment and the folder. It reads no terminal, gives the start time in
  whole seconds, drops an empty argument, and needs Rust 1.95 where this
  repository builds with 1.89. It would also mean shipping a binary.

No library fits. The package reads the sources itself.

## Linux

- **Verified.** `/proc/<pid>/cmdline` holds the arguments separated by NUL,
  with a NUL after the last, so an argument with a space or an empty
  argument is exact.
- **Verified.** `/proc/<pid>/environ` holds `NAME=value` entries separated by
  NUL. It can be read for the caller's own processes.
- **Verified.** `/proc/<pid>/cwd` is a link to the working folder, readable
  for the caller's own processes.
- **Verified.** The 22nd field of `/proc/<pid>/stat` is the start time in
  clock ticks since boot (100 a second), and `btime` in `/proc/stat` is the
  boot time in seconds since the epoch. The second field is the program's
  name in brackets and can hold a space or a bracket, so fields are counted
  from the last `)`.
- **Verified.** `ps -A -ww -o pid=,ppid=,tty=,args=` prints the terminal as
  `pts/0`, or `?` for none.

Added 2026-12-22, run on Ubuntu 24.04 with Node 22 and procps 4.0.4 unless
marked otherwise:

- **Verified.** Under `C.UTF-8` `ps` prints a no-break space as it is, a tab, a
  control character or a Unicode line separator as `?`, and a line break as a
  space.
- **Verified.** The `ps` that prints the table is a row of it.
- **Verified.** `environ` keeps what the process was started with, whatever it
  sets later, and both of two values for a name. `cmdline` is empty for a
  process that has exited and that its parent has not collected.
- **Verified.** `cwd` of a deleted folder reads as the old path followed by
  ` (deleted)`. A start counted from `btime` read about 0.3 s early on this
  machine, since `btime` is in whole seconds.
- **Docs-only.** `btime` moves when the system clock is set (the comment on
  `getboottime64` in the kernel's `timekeeping.c`).

None of this was run on macOS. There the package takes `ps` to print its own
row too, and it keeps a no-break space or a Unicode line separator if `ps`
prints one.

## macOS

- **Verified.** `ps -A -ww -o pid=,ppid=,args=` prints every process in about
  0.05 s for 780 processes. Adding `tty=` makes it about 0.18 s.
- **Verified.** `args=` joins the arguments with spaces. `comm=` prints the
  first argument whole.
- **Verified.** `ps -x -E -ww -o pid=,args= -p <pids>` prints the command
  line followed by the environment, joined by spaces, for the caller's own
  processes. It prints no environment for another user's process, nor for a
  program that ships with the system: `/bin/sleep` and `/usr/bin/perl`
  started by the caller showed none.
- **Verified.** Under the C locale `ps` prints a non-ASCII byte as `M-x` and
  `lsof` prints it as `\xNN`. Under `en_US.UTF-8` both print it as it is.
- **Verified.** `lstart=` prints the start to the second, in the time zone
  of `TZ`.
- **Verified.** `lsof -a -d cwd -p <pids> -Fpn` prints the working folder of
  each of the caller's own processes, and nothing for another user's
  (pid 1).

## Every argument on macOS

The kernel keeps the arguments apart, and `sysctl` with `KERN_PROCARGS2`
returns them for the caller's own processes. Node.js cannot make that call
without help. Three ways were looked at:

- **Verified.** One script run by `/usr/bin/perl`, making the system calls
  by number (`sysctl` for `KERN_PROC_ALL` and `KERN_PROCARGS2`, and
  `proc_pidinfo` with `PROC_PIDVNODEPATHINFO` for the folder), read exact
  arguments, environment and folder for 716 processes in about 20 ms. It
  rests on macOS keeping `/usr/bin/perl` and on the numbers of two system
  calls (202 and 336) staying the same.
- **Verified.** `node:ffi` made the same calls. It is experimental and needs
  Node 26.1 or later.
- **Docs-only.** A small Rust helper, shipped per platform through
  `@osdlc/npm-binary`, would make them with no such dependency, at the cost
  of a binary to build and publish.

None is in the package ([D-01](../decisions/D-01-ps-and-proc-no-native-code.md)).

## Limits of every source

- Another user's arguments beyond what `ps` prints, environment and folder
  need root, on both systems.
- macOS shows no environment for a program that ships with the system.
