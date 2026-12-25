# @osdlc/agent-install

## [Unreleased]

## [0.1.4] - 2026-12-25

### Changed

- Updated dependencies:
  - @osdlc/command-seam@0.16.3

### Fixed

- 63d0f18: installing claude under a `home` other than the user's, stopping on a signal, relative folders, and the error of a program that did not exit by itself.

  - claude is installed under `home`. Its installer read the user's `HOME` whatever `home` said, so the last step found no CLI under `home`, or an older one. The plan's step is now `env HOME=<home> bash <script> <version>`, and a `runner` factory is asked for `env` where it was asked for `bash`.
  - SIGINT, SIGTERM or SIGHUP sent to the `agent-install` command stops the program it is running, and the command exits 128 plus the signal's number. Before, npm or an installer was left running.
  - A relative `home` or `workDir`, or a relative `HOME`, `RUNNER_TEMP` or `TMPDIR`, starts at the current folder. Before, the steps used it from two folders. `..` and repeated separators in an absolute `workDir` are now normalized in every step, as those in `home` were. `planInstall` refuses an empty `home` or `workDir` as `usage`, and an empty `HOME` means the home folder in the user's record.
  - The error of a program that ran out of time, or that a signal ended, says so before the program's own text.

## [0.1.3] - 2026-12-23

### Changed

- 37917c4: Without `RUNNER_TEMP` or a `workDir`, downloads go to a new folder in the system temp folder that only the current user can open, and it is deleted when the install succeeds. Before, they went to one folder with a fixed name. GitHub Actions runners set `RUNNER_TEMP`, so nothing changes there.

  A plan's `mkdir` step can have `private: true`, which `--dry-run` prints as `mkdir -m 700`. A `workDir` you pass should be a folder only you can write to.
- Updated dependencies:
  - @osdlc/command-seam@0.16.2

## [0.1.2] - 2026-12-23

### Changed

- 50d1339: Corrections to the README, the guide and the TSDoc; the behaviour is unchanged.

  - `AgentInstallError` is thrown for refused options, a failed program and a wrong checksum. A folder, file or link that cannot be made, removed or read throws Node's own error, which the command reports as code `error`, exit 1. The docs called `AgentInstallError` the one error thrown.
  - The TSDoc of `home` and `workDir` asks for absolute paths, and says that for claude `home` must be the folder `$HOME` names, since claude's installer reads that.
  - HTTPS only with TLS 1.2 or later holds for the downloads this package makes, claude's install script and cursor's tarball, not for those that claude's installer and npm make. claude's install script has no checksum.
  - The guide lists the programs each harness needs on the runner: bash and curl for claude, npm for codex, curl and tar for cursor.

## 0.1.1

### Patch Changes

- 85b79ef: `agent-install` reads `RUNNER_TEMP` from the environment its context carries,
  as it reads `GITHUB_PATH` and `GITHUB_OUTPUT`, rather than from the process
  directly. Run as a command the two are the same; an in-process caller of the
  command (a test, the conformance suite) now decides where downloads go.

## 0.1.0

- First version. `agent-install <harness>[@<version>]` installs claude, codex
  or cursor under `~/.local` on Linux or macOS, checks the cursor tarball
  against its SHA-256, runs the CLI's `--version`, and on a GitHub Actions
  runner adds the CLI's folder to `GITHUB_PATH` and writes `cli-path` and
  `version` to `GITHUB_OUTPUT`. `--dry-run` prints the steps; `--json` prints
  one document. The library exports `planInstall`, `runPlan`, `installAgent`
  and `describeStep`. The default versions and cursor checksums are those of
  osdlc/osdlc's `agent-setup` action: claude 2.1.319, codex 0.162.0, cursor
  2026.11.05-86047df.
