# @osdlc/agent-install

Install a pinned coding-agent CLI (claude, codex or cursor) on Linux or macOS,
in one command, for CI.

```sh
npx --yes @osdlc/agent-install@0.1.0 claude@2.1.319
```

It installs the CLI under `~/.local`, checks that its `--version` exits 0, and
prints its path. On a GitHub Actions runner it also puts the CLI's folder on
`PATH` for the later steps.

## Why

A workflow that runs a coding agent first has to install it, at a version it
chose, the same way every time. Each CLI installs differently: claude has an
official install script, codex is an npm package, and cursor's install script
always fetches the newest build. Pinning cursor means fetching the build's
tarball yourself and checking it. This package is that install, written once,
so a GitHub Action or a workflow can call it instead of carrying its own copy.

When not to use it:

- On Windows. Install the CLI by its vendor's instructions.
- For plugins, skills or marketplaces. Install the CLI with this package, then
  use [skillwright](https://github.com/osdlc/skillwright).
- To find out which CLIs are already installed. Use
  [`@osdlc/agent-call`](../agent-call/)'s `detectAgents` or
  [`@osdlc/detect-harness`](../detect-harness/).
- To run the agent. Use [`@osdlc/agent-call`](../agent-call/).

## Install

Run it without installing:

```sh
npx --yes @osdlc/agent-install@0.1.0 codex
```

Or add it to a project, for the library:

```sh
npm install @osdlc/agent-install
```

ESM only. Node.js 22 or later. Linux and macOS, on x64 and arm64.

## Command line

```sh
agent-install <harness>[@<version>] [--sha256 <hex>] [--dry-run] [--json]
```

| Harness  | Default version      | How it installs                                                         | CLI path                 |
| -------- | -------------------- | ----------------------------------------------------------------------- | ------------------------ |
| `claude` | `2.1.319`            | The official installer, `https://claude.ai/install.sh`, given the version | `~/.local/bin/claude`    |
| `codex`  | `0.162.0`            | `npm install --global --prefix ~/.local @openai/codex@<version>`        | `~/.local/bin/codex`     |
| `cursor` | `2026.11.05-86047df` | The build's tarball, checked against its SHA-256, linked as `agent` and `cursor-agent` | `~/.local/bin/agent`     |

- `--sha256 <hex>` is the SHA-256 of the cursor tarball. The default cursor
  build has its checksums built in. Any other cursor build needs one: the error
  names the URL to download and check.
- `--dry-run` prints each step as a shell-like line and runs nothing.
- `--json` prints one JSON document on stdout: `kind: "agent-install"` with
  `harness`, `version`, `binDir`, `cliPath` and `versionOutput`; with
  `--dry-run`, `kind: "agent-install-plan"` with the steps; on a failure,
  `kind: "error"` with `code`, `message` and `exit`, and a `hint` when `exit`
  is `2`.
- `--version` prints agent-install's own version.

Without `--json` it prints the CLI's path on stdout. Progress and the
installers' output go to stderr. Exit codes: `0` installed, `1` the install
failed, `2` the command cannot run as typed. SIGINT, SIGTERM or SIGHUP stops the
program that is running and its children, and the exit code is 128 plus the
signal's number, though the `--json` error document's `exit` stays `1`.
A signal that comes while no program runs ends the command at once, by the signal.

On a GitHub Actions runner (`GITHUB_PATH` and `GITHUB_OUTPUT` set), it adds
`~/.local/bin` to `GITHUB_PATH`, and writes `cli-path` and `version` to
`GITHUB_OUTPUT`. Downloads go to `$RUNNER_TEMP/agent-install`; without
`RUNNER_TEMP`, to a new folder in the system temp folder that only you can open,
deleted when the install succeeds.

The [guide](./docs/guide/agent-install.md) has a composite-action step, the
steps each harness runs, and how to move to a new version.

## Library

```ts
import { installAgent, planInstall, describeStep } from '@osdlc/agent-install'

// See what an install would do.
const plan = planInstall({ harness: 'cursor' })
for (const step of plan.steps) console.log(describeStep(step))

// Do it.
const result = await installAgent({ harness: 'codex', version: '0.162.0' })
console.log(result.cliPath, result.versionOutput)
```

| Export                                     | What it is                                                                                     |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `planInstall(options)`                     | The steps an install runs, checked, with nothing run yet: an `InstallPlan`.                    |
| `runPlan(plan, options?)`                  | Runs each step in order and returns an `InstallResult`.                                        |
| `installAgent(options)`                    | `planInstall`, then `runPlan`.                                                                 |
| `describeStep(step)`                       | One step as the line `--dry-run` prints.                                                       |
| `AgentInstallError`                        | The error thrown for refused options, a failed program or a wrong checksum, with a `kind`: `usage`, `unsupported`, `no-checksum`, `checksum-mismatch` or `step-failed`. |
| `HARNESSES`, `isHarness`                   | The harnesses it installs, and a check for one.                                                |
| `DEFAULT_VERSIONS`, `VERSION_PATTERNS`     | The version installed when none is given, and the shape a version must have.                  |
| `CURSOR_CHECKSUMS`                         | The built-in SHA-256 of each cursor build and platform.                                        |

The types are `Harness`, `InstallOptions`, `InstallPlan`, `InstallStep`,
`InstallResult`, `RunOptions`, `AgentInstallErrorKind`, `InstallPlatform` and
`InstallArch`.

`InstallOptions` takes `harness`, and optionally `version`, `sha256`, `home`
(default: the user's home), `workDir` (default: `agent-install` in
`$RUNNER_TEMP`, or a new private folder in the system temp folder), `platform` and `arch` (default:
this machine's). `RunOptions` takes a `runner` factory, which makes a
[`@osdlc/command-seam`](../command-seam/) `AsyncCommandRunner` for each program,
so a test can pass a fake; a `log` for progress; and `timeoutMs` for each
program (default: ten minutes).

A relative `home` or `workDir` starts at the current folder, and an empty path is
refused. claude's installer gets `home` as its `HOME`. Make `workDir` a folder only
you can write to, since what is downloaded there is run. Each program runs in a
process group of its own: a host that wants a signal to stop it calls
[`@osdlc/command-seam`](../command-seam/)'s `installGroupSignalForwarding()`, as
the command does. A folder, file or link that cannot be made,
removed or read throws Node's own error, not an `AgentInstallError`; the command
reports it as code `error`, exit `1`, as it does a `GITHUB_PATH` or
`GITHUB_OUTPUT` file it cannot write to.

## Trust

An install downloads and runs code: claude's install script, the codex npm
package, cursor's tarball. Pin a version, and pin this package's version too,
since it pins the default versions and the cursor checksums. The two downloads
this package makes itself, claude's install script and cursor's tarball, are
HTTPS only, with TLS 1.2 or later. The cursor tarball is checked against its
SHA-256 before it is unpacked; claude's install script is not checked. claude's
installer and npm make and check their own downloads.

## Rust

The [`agent-install`](../../rust/agent-install/) crate is the Rust twin: the
same plans, steps and command, held to this package's behaviour by the shared
suite in [`packages/conformance/agent-install/`](../../conformance/agent-install/).

## Stability

0.x. A release that moves a default version or adds a cursor checksum is a
minor release, so a caller that pins this package also pins the CLI it gets.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
