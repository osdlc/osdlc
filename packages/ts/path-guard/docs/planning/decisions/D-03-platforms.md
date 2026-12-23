---
id: D-03
type: decision
state: accepted
created: 2026-10-19
---

# D-03: Platforms

## Decision

- Linux, macOS and Windows are supported. CI runs the tests and the smoke
  check on each, on Node 22, 24 and 26.
- Node.js 22 or later (`engines.node` is `>=22`), ESM only. The
  `@osdlc/path-guard/lexical` entry also runs in browsers.
- On Windows the containment layer reads `\` as a separator, a drive or UNC
  share as a root, and folds `..` as text before it follows a link, as Node
  and Windows do. The paths it returns use `\`. `nodeResolver` uses
  `realpathSync.native`. The Rust crate folds `..` the same way on Windows.
- `toRelative` and `isUnder` take POSIX paths on every platform.
- The README lists the Windows limits: names after the root are compared as
  written, and, in 0.2.x, the lexical check does not refuse device names or
  alternate data streams. [D-06](D-06-api-makes-the-filesystem-visible.md)
  changes that for the guard in 0.3.0.

## Why

- A guard that misreads a platform's paths fails open: a symlink out of the
  root goes unseen. Windows support means Windows paths are read the way the
  file system reads them, and a CI job proves it.
- Node on Windows resolves every path with `path.resolve` before the file
  system sees it, so `link/..` is the link's directory there. Following the
  POSIX rule on Windows would judge a different path from the one Node opens.
- `toRelative` and `isUnder` are text checks in the browser-safe entry, which
  loads no `node:` module and cannot ask which platform it is on.

## Consequences

- A known twin difference: the TypeScript guard matches a UNC server and
  share in any case, as Windows does, so `\\SRV\share\v\a` is under
  `\\srv\share\v`. Rust's `Path::starts_with` compares the server and share
  exactly and matches only a drive letter in any case, so Rust refuses that
  path. Rust is the stricter side. The fixture has no case for it, and
  `tests/windows-paths.test.ts` pins the TypeScript behaviour.
- A known twin difference: when a resolver answers a real path that is not
  canonical on a walk that also loops, Rust reports `Unresolvable` and
  TypeScript `escapes`. Both refuse the path.
- The parity fixture pins the POSIX rule. On Windows, a fixture case with a
  `..` on disk is checked against where the file system puts the path instead
  of the fixture's answer, in both twins' suites.
- Device names and alternate data streams are decided in
  [D-06](D-06-api-makes-the-filesystem-visible.md) for 0.3.0: the guard
  refuses them on Windows and warns elsewhere. `lexical` only warns.
