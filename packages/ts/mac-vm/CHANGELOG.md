# @osdlc/mac-vm

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.3] - 2026-12-29

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.29.0

## [0.1.2] - 2026-12-28

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.28.0
  - @osdlc/ecosystem@0.2.3

## [0.1.1] - 2026-12-25

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.27.0
  - @osdlc/command-seam@0.16.3
  - @osdlc/ecosystem@0.2.2

## [0.1.0] - 2026-12-23

First public release, as `@osdlc/mac-vm`. It was a private package in another repository and was
never published; the version keeps its number.

The package runs throwaway macOS VMs on Tart for tests that need a real login session, launchd
and restarts: `MacVm` clones, starts, execs in, copies files through shares, reboots, stops and
deletes one VM, and `withVm` and `bootVm` wrap the boot and the cleanup. It touches only VMs whose
names start with `macvm-` and runs only `tart` on the host. The `mac-vm` command has the same
steps.

VM records and `tart run` logs go to `$MAC_VM_STATE_DIR`, else to `~/.local/state/osdlc/mac-vm`
on macOS and Linux, the osdlc family's state home.

Every export is `@experimental`.
