---
id: R-01
type: research
state: current
created: 2026-12-13
---

# What `KERN_PROCARGS2` returns, and what `node:ffi` needs

Source: checks on macOS 26.6 (arm64) with Node.js 26.13, examined 2026-12-13,
with Node.js 22.16 and 24.13 and Bun 1.4 for the statements about them. The
kernel statements marked Docs-only are from Apple's published xnu source,
`bsd/kern/kern_sysctl.c` and `bsd/kern/kern_exec.c` on the `main` branch of
<https://github.com/apple-oss-distributions/xnu>, read the same day. The
Node.js statements marked Docs-only are from `doc/api/ffi.md` and
`doc/api/cli.md` in <https://github.com/nodejs/node>.

Added 2026-12-23, without a Mac: the statements marked **Verified on Linux**,
and the Docs-only ones on empty first arguments, `#!` options, what start-up
clears, and libuv. The first were run on Linux x64, with official Node.js
builds. Where they needed `sysctl`, a stand-in library answered in its place.
The others are from the `main` branches of xnu, `Libc`, `libmalloc` and
`libpthread` in <https://github.com/apple-oss-distributions>, and the `v1.x`
branch of <https://github.com/libuv/libuv>. `tests/live.test.ts` has tests
for a `#!` option, a title, and an empty first argument of a program that
ships with macOS; none of the three has run on a Mac yet.

The question: can TypeScript alone read a macOS process's exact arguments,
and what exactly does the kernel return?

## The call

- **Verified.** `sysctl` with the name `{CTL_KERN (1), KERN_PROCARGS2 (49),
  pid}` fills a buffer with the data below and returns 0. `sysctl` with
  `{CTL_KERN, KERN_ARGMAX (8)}` gives the kernel's limit on the arguments and
  the environment together: 1,048,576 bytes here.
- **Verified.** The data can be larger than that limit, since it also holds
  the count, the padded path and the kernel's own strings. The kernel took a
  buffer 4 bytes larger than the limit and refused one 7 bytes larger. For a process started
  with one argument 384 bytes short of the limit, the call returned 0, filled
  the whole buffer, and the buffer began partway through that argument: the
  kernel keeps the end of the data, not the start. A call that asks for the
  size alone reported 1,048,740 bytes. So a read that fills the buffer cannot
  be trusted.
- **Verified.** It returns -1 for a pid with no process, for an exited
  process its parent has not collected, for pid 0, and for another user's
  process. Of 583 processes of the calling user, 576 were read; all 244 of
  other users were refused.
- **Docs-only.** `sysctl_procargsx` fails with `EINVAL` for a pid it cannot
  find, and for a process of another user unless the caller is root. So the
  error number does not tell the two apart.
- **Verified.** One read, parsed, takes 7 microseconds for a process with one
  variable and 44 for one with 94 variables (9 KB); the time grows with the
  environment. Reading all 850 processes of the machine took 18 ms.

## The bytes

- **Verified.** The first four bytes are the count of arguments, a 32-bit
  integer in the machine's byte order. **Docs-only.** `sysctl_procargsx`
  writes it first: "Put processes argc as the first word in the copyout
  buffer".
- **Verified.** Then the executable path, ending in a NUL, followed by NULs
  up to a multiple of 8 bytes counted from the path's start. Paths of 9, 10,
  13, 22 and 42 bytes were followed by their NUL and 6, 5, 2, 1 and 5 more.
  **Docs-only.** `exec_extract_strings` pads it: "Adjust space reserved for
  the path name by however much padding it needs", in a loop that runs
  `while (imgp->ip_strspace % new_ptr_size != 0)`, where the pointer size is
  8 for a 64-bit process. macOS has run no 32-bit process since 10.15.
- **Verified.** Then each argument, ending in a NUL. An empty argument is one
  NUL. A process started with an empty first argument has that NUL directly
  after the padding, so a reader that skips every NUL after the path reads
  the second argument as the first, and takes the first environment entry as
  the last argument.
- **Verified.** Then each environment entry as `NAME=value`, ending in a
  NUL, then NULs up to a multiple of 8 bytes: none when the arguments and
  environment already end on one. **Docs-only.** `exec_extract_strings`:
  "Align the tail of the combined argv+envv area", then "Note where the envv
  ends and applev begins".
- **Verified.** Then strings the kernel adds for its own use. Read at once
  after the start, a process had `pfz=`, `stack_guard=`, `malloc_entropy=`,
  `ptr_munge=`, `main_stack=`, `executable_file=`, `dyld_file=`,
  `executable_cdhash=`, `executable_boothash=`, `th_port=` and
  `security_config=`. Half a second later the first three were NULs: they
  are cleared as the program starts up. A process started
  with no environment has these strings too.
- **Docs-only.** Start-up clears `stack_guard=` and `malloc_entropy=` whole,
  names included (`__guard_setup` in Apple's Libc, `__malloc_init` in
  libmalloc), and only the value of `ptr_munge=` (`parse_ptr_munge_params` in
  libpthread). So with no environment, the first string after the cleared
  ones is `ptr_munge=`, or `MallocNanoZone=1` where the kernel added that.
  The parser knows these names, the two that follow, and the three that are
  cleared, for a process still starting up.
- **Docs-only.** `exec_add_apple_strings` adds `pfz=` first, always, and
  `stack_guard=` always. Between them it adds `MallocNanoZone=1` when the
  starter asked for it with a spawn flag.
- So the environment ends at an empty string, except in one case: a process
  read before its start-up has cleared `pfz=`, whose arguments and
  environment end on a multiple of 8 bytes. Then `pfz=` follows the last
  variable with nothing between. **Verified:** a reader that stops only at an
  empty string returned eleven kernel strings as variables for such a
  process, among them its stack guard value. The parser stops at an entry
  that starts on a multiple of 8 bytes and is named `pfz` or `stack_guard`.
  A variable of the process's own with one of those names, at such a place,
  would end the environment early.
- **Verified.** For a program that ships with macOS (`/bin/sleep`, `/bin/sh`,
  `/usr/bin/perl`), started by the caller with an environment, the data ends
  at the last argument: no environment and none of the kernel's strings.
  **Docs-only.** `sysctl_procargsx` leaves the environment out unless the
  target is the calling process, is not `cs_restricted`, System Integrity
  Protection is off, or the caller has a private entitlement. When it leaves
  it out: "Adjust argslen and copy_end to make the copyout range extend to
  the end of argv".
- **Docs-only.** To find the end of argv then, `sysctl_procargsx` walks the
  strings: first the path with every NUL after it, "The bare executable path
  may have multiple null bytes after it for alignment", then as many strings
  as there are arguments. An empty first argument is one of those NULs, so
  the walk ends one string late, after the first environment entry. Each
  further empty argument at the start adds one. The parser allows for it.
- So data that ends there means "environment left out", and
  data that goes on means the environment is there, even when it is empty.
  This is an inference from the two statements above; the kernel has no flag
  for it.

## What the fields mean

- **Verified.** The path is the one the starter gave: `./tool` for a program
  started as `./tool`, with a link in it not followed.
- **Docs-only.** Options on a `#!` line are split at white space, and each is
  an argument between the interpreter and the script path
  (`exec_extract_strings`).
- **Verified.** For a script with a `#!` line the path is the interpreter's,
  and the arguments are the interpreter, the script path, then the script's
  arguments. A script beginning `#!/usr/bin/env node` reads as `node`, the
  script, and its arguments once `env` has started `node`.
- **Verified.** The environment is the one at start. A Node.js process that
  set one variable, changed one and deleted one still read as it started.
- A program can write over its arguments. **Docs-only.** libuv, which Node.js
  runs on, does so on macOS for `process.title`: `uv_set_process_title` in
  `src/unix/proctitle.c` copies the title over the arguments and fills the
  rest of their space with NULs. The kernel still has the count from the
  start, so the title and empty strings make up the count, and the NULs left
  over stand before the environment. **Verified on Linux**, where the same
  code runs: a Node.js process with six arguments that set the title
  `claude` had the title, 107 NULs, then its environment untouched.
- **Verified.** Node.js itself shows other arguments than the kernel has:
  `process.argv[1]` is made absolute, and the kernel keeps `tests/smoke.mjs`
  as typed.

## `node:ffi`

- **Docs-only.** `node:ffi` was added in Node.js 26.1.0, is "Stability: 1 -
  Experimental", and is only in builds with FFI support.
- **Verified on Linux.** Node.js 26.1.0, 26.4.0, 26.5.0, 26.7.0, 26.8.0 and
  26.8.2 have it only when started with `--experimental-ffi`. Node.js 26.9.0,
  26.10.0, 26.11.0, 26.12.0, 26.13.0 and 26.15.1 have it with no flag. The
  package's call to `sysctl` returned the stand-in's bytes on each of them.
- **Verified.** On Node.js 26.13, `process.getBuiltinModule('node:ffi')`
  returns the module with no flag, and Node.js prints
  `ExperimentalWarning: FFI is an experimental feature and might change at
  any time` once. With `--no-experimental-ffi`, and on Node.js 22.16 and
  24.13, it returns undefined. Bun 1.4 returns undefined too.
- **Verified.** `dlopen(null, …)` opens the running program, which has
  `sysctl` loaded, so no library path is needed. A typed array passed for a
  `pointer` argument passes the address of its bytes, and a
  `BigUint64Array` of one entry serves as the `size_t *`.
- **Verified.** Under `--permission` the module loads and `dlopen` throws
  `ERR_ACCESS_DENIED`, "Use --allow-ffi to manage permissions". With
  `--allow-ffi` the read works.
- **Verified.** The open library does not keep the process running: a script
  that read and returned exited on its own.

## Not checked

- A process started with the spawn flag that adds `MallocNanoZone=1`. It
  comes after `pfz=`, so the parser stops before it, or takes it for the
  kernel's when it is the first string after a run of NULs. So a process
  that wrote a title over its arguments, and whose own first variable is
  exactly `MallocNanoZone=1`, reads as having no environment.
- A Mac with System Integrity Protection off.
- An Intel Mac, and a macOS before 26.
- Running as root.
- A process running under Rosetta.
