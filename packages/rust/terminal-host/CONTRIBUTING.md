# Contributing

Changes go through pull requests on the repository that hosts this crate.
For anything larger than a small fix, open an issue first. Then we can agree on
the direction before you spend time on it.

A good pull request:

- changes one thing,
- adds or updates a test (tests that spawn programs run real PTYs, so keep
  their waits generous and their bounds loose),
- has a title that reads as a changelog line: the release writes `CHANGELOG.md` from the titles,
  except for a new version set by hand (see `packages/README.md` in the repository),
- builds and passes `cargo test` on Linux or macOS (the crate is Unix only),
  and with `--features http` (`--features tauri` needs Rust 1.92).

If you change the frame format, update `tests/fixtures/frames.json`
(`UPDATE_FIXTURES=1 cargo test -p terminal-host --test frames`). Clients in
other languages read this file.

If a change lets more requests through the checks of the `http` adapter, give
a reason in the pull request. State which request, why it is safe, and which
test proves it.

By contributing you agree that your work is licensed under MIT OR Apache-2.0,
the same as the crate.
