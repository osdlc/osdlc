# S-conformance-suites: Conformance suites for library families

**Status: in force, migration in progress.** `pnpm run check:conformance`
checks every family listed in `packages/conformance/families.json`. The
families in the migration table below that have not moved keep their current
fixtures until they do.

## Purpose

Some libraries here are written more than once, in different languages, and
must behave the same: `tiered-dirs` in Rust and TypeScript, for example. The
sdlc app is moving from TypeScript to Rust, so there will be more of them,
and a third language may follow. This standard says how such a set of
libraries shares one set of test cases, so that every implementation is held
to the same behaviour by the same data.

## Terms

- **Family.** A set of libraries, one per language, that do the same job.
  The `gfm-table` family is `@osdlc/gfm-table` and `gfm-pipe-table`. A
  family with a `SPEC.md` may have one implementation so far: its suite holds
  the cases the next implementation must pass. `corpus-schema` is one.
- **Implementation.** One library in a family.
- **Reference implementation.** The implementation whose behaviour is right
  when two disagree. Its generator writes the expected values in the suite.
- **Conformance suite.** The shared cases every implementation runs: inputs
  and the result each must give.
- **Specification.** What the family must do. For most families this is the
  family README plus the suite. A family with a file format or an on-disk
  protocol states it in a `SPEC.md`.
- **Binding.** A build of one implementation for another runtime, such as
  `@osdlc/tradecraft-wasm`, a crate built to WebAssembly. A binding is not an
  implementation and has no suite of its own.

## Rule

### Home and registry

- Each family has a directory `packages/conformance/<family>/`, named after
  the family, not after any one implementation:

  ```
  packages/conformance/<family>/
    README.md    what the family covers, its implementations, the reference
    SPEC.md      only where there is a format or protocol to state
    suite.json   or one <section>.json per section
  ```

- `packages/conformance/families.json` lists every family:

  ```json
  {
    "gfm-table": {
      "reference": "ts",
      "generator": "pnpm --filter @osdlc/gfm-table conformance:write",
      "implementations": [
        {
          "language": "ts",
          "dir": "packages/ts/gfm-table",
          "name": "@osdlc/gfm-table"
        },
        {
          "language": "rust",
          "dir": "packages/rust/gfm-pipe-table",
          "name": "gfm-pipe-table"
        }
      ]
    }
  }
  ```

  CI reads it to decide what a change affects. A change under any
  implementation's directory or the family's suite runs every implementation's
  tests.

  A family may also list `readers`: libraries that run some of the family's
  cases without implementing it, such as `@osdlc/markdown-render` reading the
  markdown-tags suite. A reader has the same `language`, `dir` and `name`
  fields. It is not an implementation: its version is not compared and it
  cannot be the reference. CI runs a reader's tests when its family's suite
  changes; a change to the reader alone runs only the reader.

### The reference and its generator

- Each family names one reference implementation. It is TypeScript by
  default, because the TypeScript libraries came first and the app is moving
  away from them. A family whose Rust crate came first may name Rust:
  `frontmatter-lossless`, `markdown-link`, `markdown-tags`.
- Inputs may be written by hand. Expected values are written only by the
  reference's generator, never by hand.
- The generator is committed in the reference implementation's `tests/`. It
  runs with one command, recorded in `families.json`:
  `pnpm --filter <package> conformance:write` for a TypeScript reference,
  `cargo run -p <crate> --example <crate>-conformance-write` for a Rust one.
  The crate's name is in the example's because Cargo builds every example of
  the workspace to one directory: two of the same name overwrite each other,
  and on Windows the link can fail.
- Running the generator twice writes the same bytes.

### Imported suites

A family that implements a published specification may hold that
specification's own test suite, so the family is checked against the
specification and not only against its reference. `yaml-splice` imports the
YAML test suite.

- The upstream files are copied, unchanged, into
  `packages/conformance/<family>/upstream/<name>/`, with the upstream
  license. Copy only the files the generator reads.
- The family README names the upstream suite, its URL, and the release and
  commit copied, and says how to move to a newer one.
- The reference's generator transcribes the upstream files into section
  files, like any other section. The expected values are upstream's, not the
  reference's: an imported case is how the reference is checked.
- Where the family decides differently from upstream on purpose, the case is
  a departure. `SPEC.md` states the departure and why, and the generator
  holds the list and writes the family's answer for those cases. A departure
  is a decision about the specification, never a way past a bug.
- A case an implementation fails today carries a `skip` with the reason,
  written by the generator from its list. The implementation's test fails
  when a skipped case passes, so the skip is removed with the fix.
- A family with an imported suite has a `SPEC.md`, which says which
  specification it follows and which source decides what.

### Suite format

A suite file is JSON:

```json
{
  "family": "gfm-table",
  "reference": "ts",
  "referenceVersion": "0.4.0",
  "sections": {
    "split_row": {
      "description": "Split one table row into cells.",
      "cases": [
        {
          "name": "an escaped pipe stays in its cell",
          "input": { "line": "| a \\| b | c |" },
          "expect": { "cells": ["a \\| b", "c"] }
        },
        {
          "name": "a cap of 0 is refused",
          "input": { "maxColumnWidth": 0 },
          "error": { "kind": "invalid_max_column_width" }
        }
      ]
    }
  }
}
```

- A case has `name`, `input`, and either `expect` or `error`.
- `error.kind` is a string that every implementation reports with the same
  spelling, in snake_case. A case compares the message only if it sets
  `error.message`. `error` holds nothing else.
- A case may set `platforms`, a list of `unix` and `windows`, or
  `skip: { "<language>": "<reason>" }`. A skip without a reason is an error.
- A value that JSON cannot hold exactly is written as a tagged string:
  `"NaN"`, `"Infinity"`, `"-0"`, or `{ "hex": "..." }` for bytes that are
  not UTF-8.
- An offset says its unit in the section's `description`: UTF-8 bytes,
  UTF-16 units or characters. Each implementation converts to its own.
- Floats compare exactly, unless a case sets `tolerance`. A case that sets
  it says why in its `name` or the section `description`.
- A suite over about 1 MB is split into one file per section.

### Every implementation runs every case

- Each implementation has one test that loads the family's suite by path
  and runs every section and case.
- The test fails on a section it does not know and on a case it does not
  run, so nothing is skipped silently.
- An implementation-only feature has no suite cases. The implementation's
  README lists it.

### Versions

Implementations share the major and minor version. One may skip versions to
catch up, as `packages/README.md` describes. A suite records
`referenceVersion`, and an implementation that passes it conforms to that
version.

## Enforcement

The `conformance-suites` command from
[`@osdlc/conformance-suites`](../../../packages/ts/conformance-suites/README.md), run by
`pnpm run check:conformance` (`conformance-suites check`), checks:

- every family in `families.json` names its reference among its
  implementations, the generator command above, and at least one
  implementation, each under `packages/ts/` or `packages/rust/` as its
  language says;
- every family has its directory, README and suite files, and every
  implementation directory exists. A family with one implementation also has
  a `SPEC.md`;
- every suite file has the shape above;
- each implementation's `tests/` names the family's suite path;
- each reader exists, is not also an implementation, sits under `packages/ts/` or
  `packages/rust/` as its language says, and its `tests/` names the family's
  suite path;
- the implementations share major.minor;
- every `packages/ts/*` and `packages/rust/*` library whose tests read a suite
  is listed for that family, and no library's tests read the other
  language's fixtures directly.

`conformance-suites check --regenerate` also runs each family's generator
and fails if a suite changes, which catches a change to the reference whose
expected values were not regenerated. It first builds each TypeScript
reference and the workspace libraries it depends on, since a generator
imports them through their `dist/`. CI runs it for the TypeScript
references in `ts-packages-ci.yml`, which `packages-ci.yml` calls, and for
the Rust references in `rust-ci.yml`.

## Exemptions

Two lists in `packages/conformance/config.json`, which shrink to nothing as
migration finishes:

- `catchingUp` names a family whose implementations do not share
  major.minor yet, with the work that brings them level. A pending
  changeset (`.changeset/*.md`) that takes the TypeScript package level
  counts: the family passes on `main` and on the release pull request that
  applies the changeset, and needs no entry. A changeset that pulls a
  family that is level now apart fails, unless the same pull request bumps
  the crate too or adds a `catchingUp` entry.
- `unmigrated` names a library whose tests still read the other language's
  fixtures, until its family moves here.

The check fails when an entry in either list is no longer needed; a
`catchingUp` entry is stale once the versions agree after the pending
changesets.

A third list, `skipScan`, names a library whose tests are not scanned for
suite paths and the other language's fixtures, with the reason. A library that
`families.json` lists must still name its suite. `@osdlc/conformance-suites`
is on it: its own tests hold suite paths as test data.

Two more, `notFamilies` and `noSuiteYet`, exempt a name that is in both
`packages/ts/` and `packages/rust/` and is not a registered family. The first
is for a binding, the second for a real pair with no shared cases yet. Any
other such name must be in `families.json` or `unmigrated`.

## Migration

Each family's suite moves to `packages/conformance/<family>/`. Its generator
is committed, its file takes the format above, and both tests point at the
new path. The README's "Twin libraries" section becomes "Library families"
and points here.

| Family               | Implementations             | Fixture today                                                                       | Reference |
| -------------------- | --------------------------- | ----------------------------------------------------------------------------------- | --------- |
| agent-call           | TS, Rust `osdlc-agent-call` | moved: `conformance/agent-call/`, one file per section                              | TS        |
| agent-observe        | TS, Rust `agent-observe`    | moved: `conformance/agent-observe/suite.json`                                       | TS        |
| agent-router         | TS, Rust                    | moved: `conformance/agent-router/`, one file per section                            | TS        |
| cli-tool             | TS, Rust `osdlc-cli-tool`   | moved: `conformance/cli-tool/suite.json`                                            | TS        |
| code-host            | TS, Rust                    | `rust/code-host/tests/fixtures/parity.json`                                         | TS        |
| color                | TS, Rust `srgb-color`       | `rust/srgb-color/tests/fixtures/parity.json`                                        | TS        |
| command-seam         | TS, Rust                    | `rust/command-seam/tests/fixtures/parity.json`                                      | TS        |
| config-layers        | TS, Rust                    | moved: `conformance/config-layers/suite.json`                                       | TS        |
| corpus-schema        | TS                          | moved: `conformance/corpus-schema/suite.json`                                       | TS        |
| detect-harness       | TS, Rust                    | moved: `conformance/detect-harness/suite.json`                                      | TS        |
| etag-write           | TS, Rust                    | moved: `conformance/etag-write/suite.json`                                          | TS        |
| fenced-lock          | TS, Rust                    | `rust/fenced-lock/tests/fixtures/parity.json`                                       | TS        |
| file-lock            | TS, Rust `osdlc-file-lock`  | moved: `conformance/file-lock/suite.json`                                           | TS        |
| frontmatter-lossless | Rust, TS                    | moved: `conformance/frontmatter-lossless/suite.json`                                | Rust      |
| gfm-table            | TS, Rust `gfm-pipe-table`   | moved: `conformance/gfm-table/suite.json`                                           | TS        |
| harness-knowledge    | TS, Rust                    | moved: `conformance/harness-knowledge/suite.json`                                   | TS        |
| intersect            | TS, Rust `glob-intersect`   | moved: `conformance/intersect/suite.json`                                           | TS        |
| manifest-graph       | TS, Rust                    | `rust/manifest-graph/tests/fixtures/parity.json`                                    | TS        |
| markdown-contract    | TS, Rust                    | moved: `conformance/markdown-contract/suite.json`                                   | TS        |
| markdown-link        | Rust, TS                    | moved: `conformance/markdown-link/suite.json`                                       | Rust      |
| markdown-tags        | Rust, TS                    | moved: `conformance/markdown-tags/suite.json`                                       | Rust      |
| path-guard           | TS, Rust                    | moved: `conformance/path-guard/suite.json`                                          | TS        |
| pr-update            | TS, Rust                    | `rust/pr-update/tests/fixtures/parity.json`                                         | TS        |
| ref-lease            | TS, Rust                    | moved: `conformance/ref-lease/suite.json`                                           | TS        |
| repo-cleaner         | TS, Rust                    | `rust/repo-cleaner/tests/fixtures/parity.json`                                      | TS        |
| system-model         | TS, Rust                    | `rust/system-model/tests/fixtures/parity.json`                                      | TS        |
| tiered-dirs          | TS, Rust                    | moved: `conformance/tiered-dirs/suite.json`                                         | TS        |
| trust-repo           | TS, Rust                    | `rust/trust-repo/tests/fixtures/parity.json`                                        | TS        |
| typed-gh             | TS, Rust                    | moved: `conformance/typed-gh/suite.json`                                            | TS        |
| typed-git            | TS, Rust                    | moved: `conformance/typed-git/`, one file per section                               | TS        |
| yaml-splice          | Rust, TS                    | moved: `conformance/yaml-splice/`, one file per section, two imported               | Rust      |

Paths are under `packages/`. Many of these families exist only on local
`rust-twin/*` branches so far.
The `markdown-contract` corpus was the input set for both implementations and
moved as one section of its suite.
