# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.16.6](https://github.com/osdlc/osdlc/compare/command-seam/v0.16.5...command-seam/v0.16.6) - 2026-12-29

### Added

- *(command-seam)* run a command as a future, stopped when it is dropped

### Other

- Merge main, with the command-seam additions under Unreleased

### Added

- `run_in_background` and `run_in_background_observed`: a run as a future, for
  any async runtime. Dropping it stops the command.
- `OutputLines`, an observer that hands a closure whole lines of output.
- `RunObserver::should_stop_late`, asked once the child has exited while
  something in its process group still holds a pipe.

## [0.16.5](https://github.com/osdlc/osdlc/compare/command-seam/v0.16.4...command-seam/v0.16.5) - 2026-12-28

### Added

- *(command-seam)* ProgramRunner, a runner whose first argument is the program

### Other

- Answer the review: a child test that is inert by hand, and what a ProgramRunner failure says

### Added

- `ProgramRunner`, a `CommandRunner` whose first argument is the program, for a
  host that runs programs known only at each call.

## [0.16.4](https://github.com/osdlc/osdlc/compare/command-seam/v0.16.3...command-seam/v0.16.4) - 2026-12-25

### Other

- a locked working directory, deleted current directory and PowerShell words read as the docs say

### Fixed

- A working directory without search permission is `SpawnProblem::BadCwd` and
  `CommandFailureKind::BadCwd`, with the message "The working directory cannot
  be entered: permission denied.", as in the TypeScript package. It was
  `NotExecutable`, which blamed the program.
- `which` and `which_absolute` find a program by an absolute path, and `which`
  one on an absolute `PATH` entry, when the process's current directory was
  deleted, as a spawn does. They found nothing.
- `which` with a relative `cwd` returns an absolute path. It returned one
  relative to the current directory, which a spawn with that `cwd` reads from
  the wrong folder.
- `which` finds nothing for a relative name that ends in `/.`, such as
  `bin/tool/.`, as it already did for one that ends in `/`.
- `command_string` for PowerShell quotes a word with one leading `-` and a `.`,
  such as `-Dmaven.test.skip=true`, which PowerShell split into two arguments.
- A `StreamRunner` run ended by a signal from elsewhere no longer sets
  `output_incomplete`, as a captured run does not.
- `fake_never_exited` sets `output_incomplete` for a timeout and the output cap,
  as the real runner does.
- Off unix, an observer's `input_failed` is told when the child exits before it
  has read all of its input. The runner looked once, too early to see it.

## [0.16.3](https://github.com/osdlc/osdlc/compare/command-seam/v0.16.2...command-seam/v0.16.3) - 2026-12-21

### Other

- update Cargo.toml dependencies

## [0.16.2](https://github.com/osdlc/osdlc/compare/command-seam/v0.16.1...command-seam/v0.16.2) - 2026-12-13

### Other

- update Cargo.toml dependencies

## [0.16.1](https://github.com/osdlc/osdlc/compare/command-seam/v0.16.0...command-seam/v0.16.1) - 2026-12-06

### Other

- a streamed runner and command_string
- watch a run with run_observed, and find a binary on absolute PATH entries

### Added

- `CommandRunner::run_observed` with a `RunObserver`: the child's pid once it
  started, each piece of output as it is read, a stdin write that failed, and a
  `should_stop` that stops that run alone (reason `Abort`). The default runs
  `run` and reports nothing; `SpawnRunner` watches. `OutputStream` names the
  stream. For a caller that shows progress or tracks running children, such as
  the Rust `osdlc-agent-call`.
- `which_absolute`, the TypeScript `which`'s `absolutePathOnly`: a bare name is
  looked up on the absolute `PATH` entries only.
- `StreamRunner` and `SpawnStreamRunner`, the TypeScript `streamRunner`: a
  run whose child inherits this process's stdin, stdout and stderr, for a
  program a person must see and answer, such as the interactive session the
  Rust `agent-seat` opens in the caller's own terminal.
- `command_string` with `CommandShell::Posix` and `CommandShell::PowerShell`,
  the TypeScript `commandString` without its `cmd` shell: one command line for
  a host that hands a shell a line, optionally run from a directory.

## [0.16.0](https://github.com/osdlc/osdlc/compare/command-seam/v0.15.0...command-seam/v0.16.0) - 2026-11-30

### Other

- No code change. The version moves to 0.16.0 so it keeps the major.minor of its TypeScript twin, `@osdlc/command-seam`, which went to 0.16.0 in the release of [#1016](https://github.com/osdlc/osdlc/pull/1016).

## [0.15.0] - 2026-11-27

First release on crates.io. The Rust twin of `@osdlc/command-seam`, numbered with
it: 0.15.0 matches the TypeScript package's 0.15 line.

### Added

- `CommandRunner`, the trait callers take instead of spawning directly, with
  `SpawnRunner` over `std::process`: no shell, captured stdout and stderr,
  stdin, an environment that is inherited, extended or replaced, a timeout, and
  a cap on output per stream.
- A failed run is a value (`CommandResult`, with `timed_out()` and the
  `StopReason`); `run_checked` turns a non-zero exit, a missing program, a
  timeout or cut-off output into a typed error.
- On unix, one `poll` loop reads both pipes without threads, and
  `RunOptions::process_group` runs a child in its own group that a timeout stops
  with SIGTERM, then SIGKILL. `signal-hook` forwards SIGINT, SIGTERM and SIGHUP
  on request. Other platforms read each pipe on its own thread.
- `testing::FakeRunner`, a recording fake that answers by command line.
- `which` for finding a program on `PATH`, and `shell_quote` and `shell_join`,
  which write the same text as the TypeScript package.
