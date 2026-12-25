---
"@osdlc/conformance-suites": minor
---

The generator of a family whose reference is a Rust crate is now `cargo run -p <crate> --example <crate>-conformance-write`; it was `--example conformance-write`. Cargo builds every example of a workspace to one directory, so two crates with the same example name wrote the same file, and on Windows the link could fail with `LNK1104`. To upgrade, rename each Rust generator's `[[example]]` and its command in `families.json`.
