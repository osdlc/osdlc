---
id: T-02
type: task
state: open
created: 2026-11-28
---

# T-02: Run the process-group tests on macOS

## Goal

The process-group behaviour is tested on macOS as well as Linux.

## Today

`tests/process_group.rs` starts with `#![cfg(target_os = "linux")]` because it reads `/proc`, so
nothing checks on macOS that a timed-out group is stopped with SIGTERM and then SIGKILL.

## Approach

Replace the `/proc` reads with a portable check (for example `kill(pid, 0)` or `ps`), and drop the
Linux-only attribute.

## Acceptance criteria

- [ ] `cargo test -p command-seam --test process_group` runs and passes on Linux and macOS in CI.
