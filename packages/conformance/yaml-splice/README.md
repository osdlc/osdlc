---
last_updated: 2026-12-06
---

# yaml-splice

Edit fields of a YAML mapping in place, on bytes, so every byte outside the edited span stays as
it was. [SPEC.md](SPEC.md) states what the family reads and writes, and where it departs from
the YAML specification.

| Implementation            | Language   | Directory                   |
| ------------------------- | ---------- | --------------------------- |
| `yaml-splice` (reference) | Rust       | `packages/rust/yaml-splice` |
| `@osdlc/yaml-splice`      | TypeScript | `packages/ts/yaml-splice`   |

Both implementations run every section: the crate in `tests/family.rs`, the package in
`tests/conformance.test.ts`. The TypeScript package reads with the npm `yaml` package (v2) and
ports the crate's edit code; it is a second implementation, not a binding.

## Sections

| Section       | What it checks                                      | Inputs                    |
| ------------- | --------------------------------------------------- | ------------------------- |
| `edit`        | Top-level edits: `Set`, `Remove`, `Rename`          | Written by hand           |
| `edit_path`   | Edits by path, through mappings, sequences and flow | Written by hand           |
| `load_accept` | Whether a document loads, or which refusal it gets  | Imported, YAML test suite |
| `load_value`  | The value a document loads to                       | Imported, YAML test suite |

An edit case's `input` is `{source, edits, caseSensitive?}`; `source` is a string, or
`{"hex": …}` for bytes that are not UTF-8. `expect` is `{changed, bytes}`, and `error.kind` is
the refusal in snake_case (`ambiguous_key`, `malformed_yaml`, …). The reference writes every
expected value; only an edit case's name and input are written by hand.

## Imported sections

`load_accept.json` and `load_value.json` are imported from the
[YAML test suite](https://github.com/yaml/yaml-test-suite), release `data-2022-01-17` (commit
`6e6c296ae9c9d2d5c4134b4b64d01b29ac19ff6f`, the head of its `data` branch). The files they come
from are in `upstream/yaml-test-suite/`, with the suite's MIT [LICENSE](upstream/yaml-test-suite/LICENSE):
for each case, `===` (its title), `in.yaml`, `in.json`, `error` and `test.event`.

| Section       | Cases                                                                 | `expect` or `error`                                              |
| ------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `load_accept` | Every case whose stream holds at most one document                    | `{"loads": true}`, or `invalid_yaml` where the suite has `error` |
| `load_value`  | Every valid case with exactly one document and one value in `in.json` | `{"value": <in.json>}`                                           |

The suite has 402 cases. Twenty hold more than one document; yaml-splice reads one, so they are
left out. The other 382 are in `load_accept`: 93 are errors, 256 have a value and are also in
`load_value`, 28 have no `in.json` because their value has a key JSON cannot hold, and 5 hold no
document.

The expected values are the suite's, not the reference's. Two tables in the generator change
that:

- **Departures.** A case where SPEC.md decides differently from the suite expects the family's
  answer. The suite checks syntax, so it accepts documents the spec or this family refuses:
  `2JQS` repeats a key and expects `duplicate_key`, and 15 cases with a sequence or a mapping
  as a key expect `collection_key`. The generator's `DEPARTURES` table lists them.
- **Skips.** A case an implementation fails today carries a `skip` with the reason. The runner
  fails when a skipped case passes, so the skip goes with the fix.

To move to a newer release of the suite, replace `upstream/yaml-test-suite/` with that release's
files and the license, and update the release and commit above. To add an edit case, add its
`name` and `input` to `edit.json` or `edit_path.json`. Then run

```sh
cd packages/rust
cargo run -p yaml-splice --example conformance-write
```

Never write an `expect` or an `error` by hand: the generator writes them.
