# cli-tool

What a standalone CLI prints when something goes wrong, and how it prints
outside text: the failure table (a failure kind to its class and exit code),
`safe` and `safe_line`, which remove terminal controls, `reveal` and
`reveal_line`, which show hidden characters as escapes, the error line for an
error and for a classified failure, and the JSON error document.

| Implementation | Language | Directory |
|---|---|---|
| `@osdlc/cli-tool` (reference) | TypeScript | `packages/ts/cli-tool` |
| `osdlc-cli-tool` | Rust | `packages/rust/osdlc-cli-tool` |

`suite.json` holds the cases. Each section's `description` says what a case
gives and takes. Write a new case's `input` by hand, then run

```sh
pnpm --filter @osdlc/cli-tool conformance:write
```

to write its `expect`. Never write that by hand.

| Section | Function (TypeScript / Rust) |
|---|---|
| `failure_table` | `FAILURE_EXIT`, `EXIT_FAILURE`, `exitCodeFor` / `FailureClass::of_kind`, `exit_code` |
| `safe` | `safe` / `safe` |
| `safe_line` | `safeLine` / `safe_line` |
| `reveal` | `reveal` / `reveal` |
| `reveal_line` | `revealLine` / `reveal_line` |
| `render_error` | `renderError` / `render_error` |
| `render_failure` | `renderFailure` / `Failure::render` |
| `error_document` | `errorDocument` and `JSON.stringify(doc, null, 2)` / `ErrorDocument::new` and `to_json` |

A case may set `skip: { "<language>": "<reason>" }` for an implementation
that fails it today. That implementation's test fails when the case passes,
so the skip goes with the fix. The reference skips nothing.

## Not in the suite

- The command model, prompts, adapters and other TypeScript-only features.
  The Rust README lists them.
- clap's parsing, help and usage errors on the Rust side, and `defineCli` on
  the TypeScript side: each parses its own way.
- Text that is not valid Unicode. A JavaScript string can hold a lone
  surrogate, and a Rust `&str` cannot.
