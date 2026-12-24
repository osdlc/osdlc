# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- The Rust twin of `@osdlc/agent-install` 0.1: `plan_install`, `run_plan`,
  `install_agent` and `describe_step`, the harness tables (`Harness`,
  `HARNESSES`, `CURSOR_CHECKSUMS`), one `Error` with an `ErrorKind`, and the
  `agent-install` command (`cli` feature, on by default) with the same
  arguments, output and exit codes. Checked against the shared conformance
  suite `packages/conformance/agent-install/suite.json`.

- `process_groups` in `RunOptions` and `CliOptions`: a command-seam
  `ProcessGroups` handle that stops a running install.

### Fixed

- claude is installed under `home`. Its installer read the user's `HOME`
  whatever `home` said, so the last step found no CLI under `home`. The plan's
  step is now `env HOME=<home> bash <script> <version>`.
- SIGINT, SIGTERM or SIGHUP sent to the `agent-install` command stops the
  program it is running, and the command exits 128 plus the signal's number.
  The program was left running.
- A relative home or work folder, `HOME`, `RUNNER_TEMP` or `TMPDIR` starts at
  the current folder. The steps used it from two folders. An empty path is
  refused as `usage`, and an empty `TMPDIR` means `/tmp`.
- The error of a program that ran out of time, or that a signal ended, says so
  before the program's own text.
- An unknown option that holds a space is named whole.

### Security

- Without `RUNNER_TEMP`, downloads go to a new folder in the system temp folder
  that only the current user can open, deleted when the install succeeds.
  `InstallStep::Mkdir` has a `private` field for it.
