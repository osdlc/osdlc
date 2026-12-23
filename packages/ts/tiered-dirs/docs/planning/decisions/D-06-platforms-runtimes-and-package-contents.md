---
id: D-06
type: decision
state: accepted
created: 2026-10-18
---

# D-06: Platforms, runtimes and package contents

## Decision

- Node.js is the base target. `engines.node` is `>=22`.
- The code uses `node:os` and `node:path` only. It has no other imports.
- The path tables cover Linux, macOS and Windows. The tests check all three
  by injecting the platform.
- CI runs the package on Linux and macOS, on Node 22, 24 and 26. It also runs
  the tests on a Windows host, on Node 22 and 24, as tier 2: a failure there
  is reported and blocks nothing.
- On win32 the home comes from `USERPROFILE` only. `HOME` is ignored there.
- Bun is not tested. The test-root rule recognises it.
- The package ships compiled ESM and `.d.ts` files under `dist/`, with the
  README, CHANGELOG, licence files, `SECURITY.md` and `CONTRIBUTING.md`. It
  does not ship its TypeScript source or this `docs/` folder. `exports` has
  no `bun` condition and there is no CommonJS build.
- Another runtime or platform is claimed only once a test runs on it.

## Why

- Node refuses to run `.ts` files under `node_modules`, so a package must ship
  JavaScript.
- Rust's `dirs` ignores `HOME` on Windows, and under Cygwin or MSYS `HOME` can
  be a POSIX-style path, so this package ignores it there too. `dirs` asks the
  OS for the profile folder; this package reads `USERPROFILE`, then the OS.
- The Rust crate runs its tests on Windows too.
- Node 20 is past end of life.

## Consequences

- Windows behaviour is checked through the injected platform on every host, and
  on a Windows host by the tier 2 job.
- Dropping Node 22 is a breaking change, made in a minor release on the 0.x
  line.
- In this repository, `vitest.config.ts` maps the package's own name to
  `src/index.ts`, so the examples run before a build. The typecheck resolves
  the name through `exports` to `dist/`, so it needs a build first.
