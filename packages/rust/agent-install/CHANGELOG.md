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
