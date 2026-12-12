---
last_updated: 2026-12-06
---

# harness-knowledge

Compiled, cited facts about coding-agent harnesses and the lookup that picks
a value by harness, subject, version, platform and model.

| Implementation | Language | Directory |
|---|---|---|
| `@osdlc/harness-knowledge` (reference) | TypeScript | `packages/ts/harness-knowledge` |
| `harness-knowledge` | Rust | `packages/rust/harness-knowledge` |

`suite.json` holds the cases. Each section's `description` says what a case
gives and takes. Write a new case's `input` by hand, then run

```sh
pnpm --filter '@osdlc/harness-knowledge...' run build
pnpm --filter @osdlc/harness-knowledge conformance:write
```

to write its `expect` or `error`. Never write those by hand. The generator
reads the TypeScript build, so build first.

| Section | Function (TypeScript / Rust) |
|---|---|
| `lookup` | `lookup(loadKnowledge(), …)` / `lookup(load_knowledge(), …)` |
| `lookup_in` | `lookup` / `lookup` over the knowledge file in the case |
| `fact` | `fact` / `fact` |
| `harness_ids` | `slugFor`, `idFor` / `slug_for`, `id_for` |
| `credential_env` | `credentialEnv` / `credential_env` |
| `config_dir_env` | `configDirEnv` / `config_dir_env` |
| `valid_version` | `validVersion` (internal) / `versions::valid_version` |
| `compare_versions` | `compareVersions` (internal) / `versions::compare_versions` |
| `is_calendar_date` | `isCalendarDate` (internal) / `versions::is_calendar_date` |

## The shipped data

`lookup`, `fact`, `credential_env` and `config_dir_env` read the file each
implementation ships: the TypeScript package's build, and the Rust crate's
committed copy of it. A case therefore pins a value of the corpus. A corpus
change that changes one fails the TypeScript test until the generator is run
again, and fails the Rust test until the crate's copy is refreshed (the
TypeScript build does that; see the crate's README).

`basis` is written without `https://github.com/<repo>/blob/<commit>/<corpus
path>/`, so the suite does not change with the commit the data was compiled
at. `lookup_in` writes it as the case's file has it.

## Error kinds

- `invalid_version`: a version the harness's versioning refuses. The
  TypeScript package throws a plain `Error`; its runner maps a message ending
  `is not a <versioning> version` to this kind.
- `ambiguous_value`: two equally narrow values fit (`AmbiguousValue`).

Both compare the message too.

## Not in the suite

- The data file's own checks (it validates against its schema, every value
  names a known harness and subject and is found by lookup): each package
  tests them on the file it ships.
- The Rust crate's copy against the TypeScript build: the crate's
  `tests/data.rs` and the `harness-reference` workflow.
- `DATA_DIR`: deprecated in TypeScript, absent in Rust.
