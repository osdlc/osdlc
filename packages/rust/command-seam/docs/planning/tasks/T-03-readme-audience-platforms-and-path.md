---
id: T-03
type: task
state: open
created: 2026-11-28
---

# T-03: README: audience, when not to use, platforms and PATH lookup

## Goal

A reader can tell from the README whether the crate fits, where it runs, and how a bare program name
is found.

## Today

`README.md` opens with what the crate is but does not say who it is for or when not to use it. It
does not state the supported platforms. CI builds and tests the workspace on Linux, macOS and
Windows, process groups are unix-only (`stop_group` has no Windows path; a timeout kills only the
child there), and the crate-root doc-test needs `sh`, which Windows lacks. The `PATH` rule for a
bare program name (an empty or relative entry resolves against `cwd`) appears only in the parity
table (`README.md`, line 105), not in Usage or Behaviour.

## Approach

Add the audience and a when-not-to-use paragraph before the first code block. Add a Platforms
section (Linux and macOS supported; Windows builds and runs without process groups). Make the
crate-root doc-test not need `sh` on Windows. Explain the `PATH` lookup in Usage or Behaviour.

## Acceptance criteria

- [ ] The README has the three additions.
- [ ] The doc-tests pass on Windows in CI.
