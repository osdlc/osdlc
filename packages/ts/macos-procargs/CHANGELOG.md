# @osdlc/macos-procargs

## 0.1.0

- First version. `readProcArgs(pid)` reads how a process on macOS was
  started: the executable path, every argument apart and whole, and the
  environment it started with (null when the kernel leaves it out). It makes
  the `sysctl` `KERN_PROCARGS2` call through Node.js's `node:ffi`, so it
  reads on macOS under Node.js 26.1 or later and returns null elsewhere.
  `procArgsSupport()` says whether it can read here and why not.
  `parseProcArgs(bytes)` is the parser alone and runs on any system.
