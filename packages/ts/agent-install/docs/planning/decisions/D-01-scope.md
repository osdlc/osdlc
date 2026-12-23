---
id: D-01
type: decision
state: accepted
created: 2026-12-02
---

# D-01: A package of its own, for the CLI only

Accepted. The owner chose it on 2026-12-02, while planning to move the
`pr-update` GitHub Action to a repository of its own for the Marketplace.

## Context

osdlc/osdlc's `agent-setup` action installs a pinned claude, codex or cursor
CLI with a bash script, `packages/gh-actions/agent-setup/setup.sh`. The
`pr-update`, `claude-pr`, `codex-pr` and `cursor-pr` actions reach that script
as `$GITHUB_ACTION_PATH/../agent-setup/setup.sh`, which works only while they
share a repository. An action published from a repository of its own needs
the install from somewhere else. The actions already run
`npx @osdlc/pr-update@<version>`, so they trust npm.

## Decision

- The install is `@osdlc/agent-install`, a TypeScript library and an
  `agent-install` command, published to npm from `packages/ts/agent-install`.
  The actions run it with `npx --yes @osdlc/agent-install@<exact version>`.
- It is a package of its own, not part of `@osdlc/agent-call`.
- It installs the CLI only. Plugins and marketplaces stay with
  [skillwright](https://github.com/osdlc/skillwright), which a caller runs
  after the install, as `agent-setup` does today.
- It runs on Linux and macOS. It refuses Windows.
- Its CLI parses with `node:util` `parseArgs` and follows the osdlc CLI
  interface standard by hand; its one runtime dependency is
  `@osdlc/command-seam`.

## Why

- **Not in agent-call.** agent-call's README says it does not install the CLIs
  it calls, and it promises two light dependencies. An installer downloads
  files, checks checksums, unpacks tarballs and runs vendor scripts; every
  agent-call user would carry that for no reason. The default versions and
  cursor checksums also change with every CLI release, which would force
  agent-call releases that change nothing about calling an agent. Installing
  happens once, in CI setup; calling happens inside a program.
- **No plugins.** The plugin step only hands arguments to skillwright, whose
  CLI and release format live in another repository. Porting it would tie this
  package's releases to skillwright's. pr-update, the action that prompted
  this package, does not use plugins.
- **Linux and macOS.** claude's installer is a bash script, cursor ships
  tarballs for those two only, and an npm `--prefix` install lays out its
  binaries differently on Windows. `setup.sh` had the same reach.
- **No `@osdlc/cli-tool`.** It brings commander and a required `zod` peer,
  which every `npx` run in CI would download, for a command with one verb and
  five flags. cli-tool's README names `parseArgs` as enough for that.
- **Steps as data.** `planInstall` returns the steps and runs nothing, so
  `--dry-run` and the tests read the same plan the install runs.

## Consequences

- The actions move to the package in a later change, once it is on npm:
  `agent-setup` keeps its inputs and runs the package, then skillwright;
  `pr-update` calls the package directly and no longer needs `../agent-setup`.
- Until then the versions and checksums live in `setup.sh` as well as in
  `src/harnesses.ts`. A change to one changes the other. The
  [guide](../../guide/agent-install.md#moving-to-a-new-version) lists every
  place.
