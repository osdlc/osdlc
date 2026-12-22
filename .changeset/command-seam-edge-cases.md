---
'@osdlc/command-seam': patch
---

Fixes for cases that did not match the documentation:

- The async runners keep the exit code of a child that passes `maxOutputBytes` and exits before the kill lands, with `outputIncomplete: true`, as the sync runner does. They used to report `neverExited: true` and `reason: 'output'`. `ran` and `runChecked` go by the exit code, so check `outputIncomplete` when the output must be whole.
- `commandString` for PowerShell quotes a word with one leading `-` and a `.`, such as `-Dmaven.test.skip=true`, which PowerShell split into two arguments.
- `commandString` no longer reads `process` when `shell` is given, so it works in a browser.
- A runner with `absolutePathOnly`, and `which`, no longer throw when the host's own working directory was deleted.
- `tryMethods`, `tryMethodsAsync` and `methodFacade` accept a frozen client object. They used to throw a `TypeError` for a method of its own.
- With `installGroupSignalForwarding`, a second signal that ends the host sets `forwardedSignal()` and `forwardedExitCode()` when the first one was left to the host's own listener, and later group runs are refused.
- `kill('SIGIOT')` and other signal aliases on a managed process report `reason: 'abort'`, not `'signal'`.
- An already-aborted run of a missing binary no longer keeps the host alive for a second.
- With `absolutePathOnly`, a NUL byte in `argv` or `env` throws when the binary is missing too.
- A `parse` or `onSpawn` that throws a value with no string form gives a result, not a throw.
- `isCommandFailed` is `false` for an error that throws when it is read, such as a revoked proxy, and `catchFailed` and `mapFailed` throw that error on.
- The error for a missing `cwd` names a path that holds `$&` or `$$` as it is.
