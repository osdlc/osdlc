---
id: T-03
type: task
state: done
created: 2026-11-28
---

# T-03: README: audience, when not to use, platforms and alternatives

## Goal

A reader can tell whether the crate fits and where it runs.

## Today

`README.md` has `## Existing crates considered` but no audience, no when-not-to-use section and no
supported platforms. CI tests the workspace on Linux, macOS and Windows. The alternatives table does
not mention command-line frameworks that bundle similar groundwork (`ctl-core`, `agcli`).

## Approach

Add the audience, a when-not-to-use section and a Platforms section, and extend the table.

## Acceptance criteria

- [x] The README has the three additions and the table covers those crates.

## Done

- The README says who the crate is for, under its opening paragraphs.
- `## When not to use it` names the cases: no clap derive, output only for
  people, a need for colour, completion or config, JSON-only answers, and
  services or libraries.
- `## Platforms` says CI tests Linux, macOS and Windows, and the minimum Rust
  version.
- The table of existing crates has rows for `ctl-core` and `agcli`, checked on
  crates.io on 2026-12-08.
