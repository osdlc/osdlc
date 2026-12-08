---
id: T-04
type: task
state: done
created: 2026-11-28
---

# T-04: Add examples for the help, schema and testing items

## Goal

Every stable item has a runnable example.

## Today

`examples/greeter.rs` is the only example.

## Approach

Add `examples/help_and_schema.rs` and `examples/testing.rs`, and take README snippets from them.

## Acceptance criteria

- [x] Each stable item appears in an example that builds in CI.

## Done

- `examples/help_and_schema.rs` is a tool with `help` and `schema` commands.
- `examples/testing.rs` runs an app in process with `run_app` and
  `RunOptions`, compares it with the same app run as a process through
  `AppRun::new`, and uses the stable parts `run` is made of: `CapturedIo`,
  `Context`, `safe`, `safe_line`, `render_error`, `envelope_json`, the exit
  table, the `CommandError` variants, `settle` and `exit_code`. With
  `examples/greeter.rs` (`run_main`, `DynReport`, `Outcome`, `Failure`), every
  stable item appears in an example.
- The README shows the three examples. `tests/readme.rs` checks that each
  README block is its example file, word for word.
- CI builds the examples: `cargo clippy --all-targets` and `cargo test` build
  them.
