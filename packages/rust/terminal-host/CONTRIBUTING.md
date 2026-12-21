# Contributing

Changes go through pull requests on the repository that hosts this crate.
Open an issue first for anything larger than a small fix, so we can agree on
the direction before you spend time on it.

A good pull request:

- changes one thing,
- adds or updates a test; tests that spawn programs run real PTYs, so keep
  their waits generous and their bounds loose,
- updates `CHANGELOG.md` under "Unreleased",
- builds and passes `cargo test` on Linux or macOS (the crate is Unix only),
  and with `--features http`; `--features tauri` needs Rust 1.92.

A change to the frame format must update `tests/fixtures/frames.json`
(`UPDATE_FIXTURES=1 cargo test -p terminal-host --test frames`), because
clients in other languages read it.

A change that lets more requests through the `http` adapter's checks needs a
reason in the pull request: which request, why it is safe, and the test that
proves it.

By contributing you agree that your work is licensed under MIT OR Apache-2.0,
the same as the crate.
