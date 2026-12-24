# @osdlc/macos-procargs

## [Unreleased]

## [0.1.1] - 2026-12-23

### Fixed

- b29f94d: `env` was `{}` for a process that wrote a shorter title over its arguments, as Node.js does for `process.title`. It is now the environment the process started with.

  Also fixed:

  - `env` is null for a program that ships with macOS and was started with an empty first argument. It held one variable, or was `{}`.
  - The message for `no-ffi` and the docs said that Node.js 26.1 and later have `node:ffi`. Node.js 26.9 and later do. Node.js 26.1 to 26.8 have it only when started with `--experimental-ffi`.
  - The docs say what `argv` and `env` hold after a program writes over its arguments, that options on a script's `#!` line come before the script's path in `argv`, and that `readProcArgs` returns null close to 1 MB of arguments and environment.

## 0.1.0

- First version. `readProcArgs(pid)` reads how a process on macOS was
  started: the executable path, every argument apart and whole, and the
  environment it started with (null when the kernel leaves it out). It makes
  the `sysctl` `KERN_PROCARGS2` call through Node.js's `node:ffi`, so it
  reads on macOS under Node.js 26.1 or later and returns null elsewhere.
  `procArgsSupport()` says whether it can read here and why not.
  `parseProcArgs(bytes)` is the parser alone and runs on any system.
