---
id: D-03
type: decision
state: accepted
created: 2026-12-08
---

# D-03: The 0.24 API shape

## Decision

- **clap derive.** A tool parses with clap 4's derive API. clap keeps parsing,
  `--help`, `--version`, did-you-mean and routing. The crate adds a global
  `--json` (`GlobalArgs`) and the `HasGlobals` trait that exposes it.
- **An output seam.** A command writes through `Io`, two `dyn Write` streams,
  never `println!`. Results go to stdout and diagnostics to stderr.
- **An injectable context.** `Context` carries the streams, the working
  directory, the environment and whether stdout is a terminal.
  `Context::from_process` reads the real ones; a test builds its own.
- **An exit table.** 0, 1 and 2 are universal (`Exit`). 22 to 25 are the
  failure classes. 10 to 63 is the band for a tool's own outcomes. A command
  returns its exit code; only `run_main` turns it into an `ExitCode`.
- **Classified failures.** A `Failure` has a stable `kind`, and the kind's
  `FailureClass` gives its exit code. `CommandError` adds usage errors, a
  tool's own coded errors and output errors. An `io::Error` does not convert
  with `?`.
- **Versioned `--json` documents.** A `Report` serializes to a document with
  `schemaVersion` and `kind`. A failure under `--json` prints an
  `ErrorDocument` on stdout.
- **`help` and `schema` built-ins.** A tool adds `HelpArgs` and `SchemaArgs`
  variants and registers each command's document in `CommandDocs`. Output
  schemas come from the payload types through schemars 1.x, in the draft
  2020-12 dialect.
- **A testing module.** `testing::run_app` runs an app in process with
  `RunOptions` and returns an `AppRun`.

## Why

- clap is the common Rust parser, and a tool built on it keeps its help and
  error text. The crate adds only what makes osdlc tools agree with each
  other and with the TypeScript twin.
- With the seam and the context, a test runs a command in process with no
  child process and no access to the developer's `HOME`.
- A fixed exit table lets a script tell "fix the command line" from "look at
  the state" from "try again later" without learning each tool.
- Versioned documents let an agent read a tool's output and check it against
  the schema the tool publishes.
- schemars 1.x writes draft 2020-12 itself, so the crate no longer rewrites
  draft 2019-09 output, and callers are not held on schemars 0.8.

## Consequences

- A tool that does not use clap derive cannot use `run`, `help_report` or
  `schema_report`.
- A payload type derives `JsonSchema` from schemars 1.x.
- Colour, terminal width, `--version --json` and the TypeScript twin's other
  later features are not ported yet. The README's "What is ported" table lists
  them.
