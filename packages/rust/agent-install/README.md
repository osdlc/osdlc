# agent-install

Install a pinned coding-agent CLI (claude, codex or cursor) on Linux or macOS,
in one command, for CI. The Rust twin of
[`@osdlc/agent-install`](https://www.npmjs.com/package/@osdlc/agent-install).

```sh
agent-install claude@2.1.319
```

It installs the CLI under `~/.local`, checks that it answers `--version`, and
prints its path. On a GitHub Actions runner it also puts the CLI's folder on
`PATH` for the later steps. The cursor tarball is checked against its SHA-256
before it is unpacked.

## Install

The crate is not on crates.io yet. Once it is:

```sh
cargo add agent-install
```

For the library alone, without clap and the command:

```sh
cargo add agent-install --no-default-features
```

Rust 1.89 or later. Linux and macOS, on x64 and arm64. It builds on Windows,
where a plan is refused as unsupported, as in the TypeScript package.

## Command line

```sh
agent-install <harness>[@<version>] [--sha256 <hex>] [--dry-run] [--json]
```

| Harness  | Default version      | How it installs | CLI path |
| -------- | -------------------- | --------------- | -------- |
| `claude` | `2.1.319`            | The official installer, `https://claude.ai/install.sh`, given the version | `~/.local/bin/claude` |
| `codex`  | `0.162.0`            | `npm install --global --prefix ~/.local @openai/codex@<version>` | `~/.local/bin/codex` |
| `cursor` | `2026.11.05-86047df` | The build's tarball, checked against its SHA-256, linked as `agent` and `cursor-agent` | `~/.local/bin/agent` |

`--sha256`, `--dry-run`, `--json`, `--version` and `-h`/`--help` do what they
do in the TypeScript command, and print the same text and JSON documents.
Exit codes: `0` installed, `1` the install failed, `2` the command cannot run
as typed. On a GitHub Actions runner (`GITHUB_PATH` and `GITHUB_OUTPUT` set)
it adds `~/.local/bin` to `GITHUB_PATH` and writes `cli-path` and `version` to
`GITHUB_OUTPUT`. Downloads go to `$RUNNER_TEMP/agent-install`; without
`RUNNER_TEMP`, to a new folder in the system temp folder that only you can open,
deleted when the install succeeds. The TypeScript
package's [guide](https://github.com/osdlc/osdlc/blob/main/packages/ts/agent-install/docs/guide/agent-install.md)
covers a workflow step and moving to a new version; it holds for this command
too.

## Library

```rust
use agent_install::{InstallOptions, RunOptions, describe_step, install_agent, plan_install};

fn main() -> Result<(), agent_install::Error> {
    // See what an install would do. Nothing runs.
    let options = InstallOptions::new("cursor").home("/h").platform("linux").arch("x64");
    for step in &plan_install(&options)?.steps {
        println!("{}", describe_step(step));
    }

    // Do it, logging each step and each program's output.
    let mut log = |line: &str| eprintln!("{line}");
    let result = install_agent(
        &InstallOptions::new("codex").version("0.162.0"),
        RunOptions { log: Some(&mut log), ..RunOptions::default() },
    )?;
    println!("{} {}", result.cli_path.display(), result.version_output);
    Ok(())
}
```

| Item | What it is |
|---|---|
| `plan_install(&options)` | The steps an install runs, checked, with nothing run yet: an `InstallPlan`. |
| `run_plan(&plan, run)` | Runs each step in order and returns an `InstallResult`. |
| `install_agent(&options, run)` | `plan_install`, then `run_plan`. |
| `describe_step(&step)` | One step as the line `--dry-run` prints. |
| `Error`, `ErrorKind` | The one error returned: `Usage`, `Unsupported`, `NoChecksum`, `ChecksumMismatch`, `StepFailed` or `Io`. |
| `Harness`, `HARNESSES`, `is_harness` | The harnesses it installs, each with its `default_version`, `version_pattern` and `accepts_version`. |
| `CURSOR_CHECKSUMS`, `cursor_checksum` | The built-in SHA-256 of each cursor build and platform. |
| `InstallPlatform`, `InstallArch` | The platforms and CPUs a cursor build exists for, with `from_name`. |
| `InstallOptions`, `InstallPlan`, `InstallStep`, `InstallResult` | The values; each serializes to the TypeScript package's JSON shape. |
| `RunOptions`, `RunnerFactory` | How a plan runs: a runner factory, a log, a time limit per program. |
| `cli::run`, `cli::CliOptions`, `cli::help_text` | The command, run in process (`cli` feature). |

`InstallOptions` takes `harness`, and optionally `version`, `sha256`, `home`
(default: the user's home), `work_dir` (default: `agent-install` in
`$RUNNER_TEMP`, or a new private folder in the system temp folder), `platform` and `arch` (default:
this machine's, named as Node names them: `darwin`, `win32`, `x64`, `arm64`).
`RunOptions` takes a `runner` factory that makes a
[`command-seam`](../command-seam/) `CommandRunner` for each program, so a test
can pass a `FakeRunner`; a `log` for progress; and a `timeout` for each program
(default: ten minutes). Each program runs in the plan's work folder, in a
process group of its own.

## Modules

| File | What it holds |
|---|---|
| `src/harnesses.rs` | `Harness`, the default versions, the version patterns, the cursor checksums |
| `src/plan.rs` | `InstallOptions`, `InstallPlan`, `InstallStep`, `plan_install`, `describe_step` |
| `src/install.rs` | `RunOptions`, `InstallResult`, `run_plan`, `install_agent` |
| `src/error.rs` | `Error`, `ErrorKind` |
| `src/cli.rs` | The command (`cli` feature) |
| `src/main.rs` | The `agent-install` binary |

## Twin

`@osdlc/agent-install` is the TypeScript implementation and the family's
reference. Both run one conformance suite,
`packages/conformance/agent-install/suite.json` in the repository: the harness
tables, planning across harness, platform, architecture and version, each
step's line, and the command's help, version, usage errors and dry runs.

Every export of the TypeScript package has a counterpart here.

| `@osdlc/agent-install` | This crate |
|---|---|
| `planInstall`, `runPlan`, `installAgent`, `describeStep` | `plan_install`, `run_plan`, `install_agent`, `describe_step` |
| `AgentInstallError` and its `kind` | `Error` and `ErrorKind` |
| `HARNESSES`, `isHarness`, `Harness` | `HARNESSES`, `is_harness`, `Harness` |
| `DEFAULT_VERSIONS`, `VERSION_PATTERNS` | `Harness::default_version`, `Harness::version_pattern` and `accepts_version` |
| `CURSOR_CHECKSUMS` | `CURSOR_CHECKSUMS` (a flat list) and `cursor_checksum` |
| `InstallPlatform`, `InstallArch` | enums of the same names |
| `InstallOptions`, `InstallPlan`, `InstallStep`, `InstallResult`, `RunOptions` | the same names; `RunOptions.timeoutMs` is `timeout` |
| the `agent-install` bin | the `agent-install` bin and `cli::run` |

Rust-only: `InstallPlatform::from_name`, `InstallArch::from_name`,
`cursor_checksum`, `ErrorKind::as_str`, the `InstallOptions` builder methods,
`cli::help_text`, and `ErrorKind::Io`, for a file step that fails (the
TypeScript package lets Node's own error through; both commands report it as
code `error`, exit 1).

Known differences:

- The wording of errors the argument parser reports itself. The TypeScript
  command uses Node's `parseArgs`; this one uses clap and words an unknown
  option, a missing value and a value given to a flag as Node does. Other
  parser errors, such as `--sha256 --json`, keep clap's words. The code
  (`usage`) and exit code (2) are the same.
- Node's `path.join` normalizes `..` and repeated separators in the home
  folder; `Path::join` keeps them. The folder named is the same.
- A home or work folder that is not UTF-8 is refused (`Usage`), since a plan's
  steps hold their arguments as text. A home folder that cannot be found is
  `Unsupported`; Node's `homedir` throws.
- The messages of I/O failures are Rust's (`cannot create /x: Permission
  denied (os error 13)`), not Node's.
- The system temp folder is `std::env::temp_dir` (`TMPDIR`, else `/tmp`);
  Node also reads `TMP` and `TEMP`.

## Stability

0.x, sharing its major and minor version with `@osdlc/agent-install`. A
release that moves a default version or adds a cursor checksum is a minor
release, so a caller that pins this crate also pins the CLI it gets.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT License](LICENSE-MIT), at your option.
