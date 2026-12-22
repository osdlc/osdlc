# Node version and platforms

## Decision

- `engines.node` is `>=22`, as for the other libraries in this repository.
- Linux and macOS are supported. Windows is not tested.
- The package is ESM only.

## Why

The tests pass on Node 22 and on the current release. Node 24 was needed by nothing in the code.
`scanVault` uses `path.sep` and follows symbolic links, and no test has run on Windows.
`createVaultIndex` and the helpers use no Node module, so a browser bundle can use them.

## Consequences

- The README does not claim that Bun works. No test runs on Bun.
- A Windows test job is a later change.
