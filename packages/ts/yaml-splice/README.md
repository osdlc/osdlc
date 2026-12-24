# @osdlc/yaml-splice

Edit fields of a YAML mapping in place, on bytes, at the top level or nested
by path. Set, remove or rename a field, and every byte outside the edited span stays as it was:
comments, key order, quoting, a byte-order mark and line endings. It also
reads a YAML document to a value, the way the editor reads it.

It is native TypeScript on the [`yaml`](https://www.npmjs.com/package/yaml)
package (v2), its one dependency. It implements the `yaml-splice` conformance
family's spec, as the Rust crate [`yaml-splice`](https://crates.io/crates/yaml-splice)
does, and both pass the same cases.

## Why

A program that changes one value in a YAML file usually parses the file and
writes it out again. The values come back right, but the text does not:
comments move or vanish, quotes change, keys are reordered, and CRLF becomes
LF. In version control the whole file shows as changed, and the person who
wrote it loses their layout.

This package changes only the bytes of the field you edit. Everything else is
copied from the input. If an edit cannot be made that way, it refuses with a
typed error instead of guessing.

It is for programs that write YAML that people also edit by hand: Markdown
frontmatter, config files, and tools that sync metadata into notes.

When not to use it:

- To build or reformat a whole document. Use `yaml`'s Document API.
- To read YAML 1.1 values (`yes`, `0777` as octal) or tags such as
  `!!timestamp`. The reader follows the YAML 1.2 core schema only.

## Install

```sh
npm install @osdlc/yaml-splice
```

`pnpm add @osdlc/yaml-splice` and `yarn add @osdlc/yaml-splice` work too.

ESM only. Node.js 22 or later.

## Quick start

```ts
import assert from 'node:assert/strict'

import { editYaml } from '@osdlc/yaml-splice'

const source = new TextEncoder().encode("title: 'Draft'  # shown in the header\nstatus: draft\n")

const out = editYaml(source, [
  { Set: { key: 'status', value: 'done' } },
  { Rename: { from: 'title', to: 'name' } },
])

assert.equal(new TextDecoder().decode(out.bytes), "name: 'Draft'  # shown in the header\nstatus: done\n")
assert.equal(out.changed, true)
```

Nested edits go by path, through mappings, sequences and flow collections:

```ts
import assert from 'node:assert/strict'

import { editYaml } from '@osdlc/yaml-splice'

const source = new TextEncoder().encode('server:\n  ports: [80, 443]  # public\n')

const out = editYaml(source, [{ SetPath: { path: ['server', 'ports', 1], value: 8443 } }])

assert.equal(new TextDecoder().decode(out.bytes), 'server:\n  ports: [80, 8443]  # public\n')
```

More in `examples/`: setting values, nested edits by path, removing and
renaming in one batch, matching keys exactly, handling refusals, and reading a
document.

## Reading a document

`parseYaml` reads one document to a value, by the same rules the editor reads
it with:

```ts
import assert from 'node:assert/strict'

import { parseYaml, YamlLoadError } from '@osdlc/yaml-splice'

const value = parseYaml('title: Notes\nversion: 3\nratio: 0.5\ntags: [a, b]\n')

assert.deepEqual(
  value,
  new Map<string, unknown>([
    ['title', 'Notes'],
    ['version', 3n],
    ['ratio', 0.5],
    ['tags', ['a', 'b']],
  ]),
)

assert.throws(
  () => parseYaml('a: 1\na: 2\n'),
  (err) => err instanceof YamlLoadError && err.kind === 'duplicate_key',
)
```

- Integers are `bigint`, exact at any size; floats are `number`.
- A mapping is a `Map` with string keys, in source order. A scalar key reads
  as its text: `1` as `'1'`, `true` as `'true'`, `~` as `''`.
- An alias is a copy of what its anchor holds. An empty document is `null`.
- Refused, with `kind`: `invalid_yaml`, `duplicate_key`, `collection_key` (a
  sequence or a mapping as a key), `key_collision` (two keys of one mapping
  with the same text, such as `1` and `'1'`), `multiple_documents`, and
  `invalid_utf8` for bytes that are not UTF-8. Aliases may expand to at most
  10,000 nodes in all, and collections nest at most 255 levels deep, an
  alias's copy included; past either the document is `invalid_yaml`.

## API

- `editYaml(source, edits, options?)` takes the document as UTF-8 bytes
  (`Uint8Array`) and a list of `FieldEdit`s, and returns an `EditOutcome`:
  the new `bytes` and `changed`. It throws an `EditError` when it refuses.
- `EditOptions` is `{ caseSensitive?: boolean }`. Keys match ignoring case
  unless `caseSensitive` is `true`.
- `FieldEdit` is one edit: `{ Set: { key, value } }`,
  `{ Remove: { key } }` or `{ Rename: { from, to } }`, or the same at a path:
  `{ SetPath: { path, value } }`, `{ RemovePath: { path } }` or
  `{ RenamePath: { path, to } }`. A `path` is an `EditPath`, such as
  `['server', 'port']`.
- `EditPath` is a path: a list of keys (strings) and sequence positions
  (non-negative integers).
- `EditValue` is the value a `Set` writes: `null`, a boolean, a number, a
  `bigint`, a string, an array, a `Map` with string keys, or a plain object.
  A `bigint` is an integer, written exactly; a whole `number` below 1e21 is an
  integer too, and any other finite `number` a float. A `Map` keeps its order;
  a plain object's keys come in JavaScript's order (integer-like keys first).
  Maps and lists are written as block YAML under the key, or in flow style
  inside a flow collection.
- `EditOutcome` holds `bytes` and `changed`. When no value changed, `bytes`
  equals the input and `changed` is `false`, so a caller can skip the write.
- `EditError` is the refusal. Its `code` (an `EditErrorCode`) says why, and
  `name` is the same code. `span`, an `EditSpan`, is the byte range
  `[start, end)` that the refusal is about, when there is one. It counts in the
  document the refused edit ran on: the input for the first edit of a batch,
  and the result of the edits before it for a later one.
- `EditErrorCode` is one of `InvalidEdit`, `InvalidUtf8`, `MalformedYaml`,
  `UnsupportedDocument`, `RootNotMapping`, `AmbiguousKey`, `MissingKey`,
  `KeyConflict`, `UnrenderableValue`, `PathNotFound`, `PathTypeMismatch`,
  `UnsupportedPath` and `InvalidResult`. A minor release may
  add a code, so give a `switch` over it a `default` branch.
- `EditSpan` is `{ start, end }`, in bytes, a BOM included. `RootNotMapping`,
  `AmbiguousKey` and `KeyConflict` carry one, and `UnsupportedDocument`
  carries one for a directive.
- `parseYaml(source)` reads a document (a string, or UTF-8 bytes) to a
  `YamlValue`, or throws a `YamlLoadError`.
- `YamlValue` is what a document reads as: `null`, a boolean, a `bigint`, a
  `number`, a string, an array, or a `Map<string, YamlValue>`.
- `YamlLoadError` is a document the reader refuses. Its `kind`, a
  `LoadErrorKind`, says why.

Any other error either function throws is a bug, not a refusal.

Each export has TSDoc in the source. Your editor shows it.

## Behaviour

- The edits apply in order, and each one sees the result of the ones before
  it. The batch is atomic: if any edit is refused, nothing is returned.
- Keys match case-insensitively by default: `Title` and `title` are the same
  key. Both sides are lowercased and nothing else is normalized. Two existing
  keys that differ only in case make an edit of either one `AmbiguousKey`.
- `Set` on a missing key appends it at the end of the document, after any
  comments there and before a line that is just `...`. The new line ends in a
  line break, also when the document did not. `Remove` of a missing key changes
  nothing.
  `Rename` of a missing key is `MissingKey`; a rename onto an existing key is
  `KeyConflict`.
- A one-segment path is exactly the top-level edit. `SetPath` appends a
  missing key to its mapping, and creates the keys below it that the path
  names. It appends an item one past the end of a sequence (further out is
  `PathNotFound`), and fills the collection below an empty parent (`a:`,
  `a: {}`, `a: []`). A nested append adds no final line break to a document
  that has none. `RemovePath` of an absent last key or item changes nothing; a
  missing parent on a remove or rename is `PathNotFound`. Removing the only
  key of a mapping leaves `{}`, and the only item of a sequence `[]`. A path
  that steps a key into a sequence, an index into a mapping, or anything into
  a scalar is `PathTypeMismatch`. An empty path, a path through an alias or a
  merge key, a removal or a rename of a key that a mapping below the root with a
  `<<` does not hold itself, a path below a key of a flow mapping that is the whole document,
  and an append to a flow collection, or a change or a removal in one, that
  would lose or move a comment are `UnsupportedPath`. A `Set` or `SetPath` that
  replaces a block value keeps the comment on its key's line (`tags: # sorted`)
  and one after its last part, and drops the others inside it. Filling an empty
  `{}` or `[]` drops a comment inside it, or is refused as `UnsupportedPath`
  when it sits in another flow collection.
- Setting a top-level key, or a key of a block mapping, also removes a tag or an
  anchor before the old value. On a sequence item and in a nested flow
  collection the tag or anchor stays, and the new value is read with it, unless
  the item becomes a mapping or a sequence written on the line of its `-`, where
  it would belong to the first key or item. A value
  that would not read back as asked is `InvalidResult`, such as `3` for the item
  `- !!str 2`.
- New lines use the document's first line ending (LF or CRLF). A BOM stays at
  byte zero.
- Values are written as `yaml` writes them at line width 0, except for a few
  strings. One that holds U+FEFF is double-quoted, with it escaped as `\ufeff`.
  One with a line break is written on one line in a flow collection. One with a
  line that starts like a document marker (`---`), or that starts with a line
  break, may be laid out another way as a sequence item.
- The document is read as `parseYaml` reads it, so a duplicate key, a
  collection key or two keys with the same text is `MalformedYaml`.
- `NaN` and `±Infinity` anywhere in a `Set` value are refused as
  `UnrenderableValue` before any byte is written.
- An edit that is not well formed is refused as `InvalidEdit`: a `Set` with
  no `value` (or `value: undefined`), a value of another kind than `EditValue`
  lists (a function, a `Date`, a `Set`, a typed array), a path segment that is
  not a string or a non-negative integer, an unknown tag, a string with a lone
  surrogate (UTF-8 cannot hold one), a value that holds itself, or a `Set`
  value whose collections nest more than 124 deep. So is a `source` that is
  not a `Uint8Array`, or `edits` that are not an array.
- Each edit is checked against what it asked for: the edited document is read
  again, and the addressed key must read back as set, removed or renamed with
  every other value kept. If not, the batch is refused as `InvalidResult`
  instead of returning a damaged document.

## How it compares

- [`yaml`](https://www.npmjs.com/package/yaml) keeps comments through its Document
  API, but writes the whole document out again, so quoting, spacing and
  line endings can change. This package reads with it, and writes only the
  bytes of the edit.
- [`yaml-diff-patch`](https://www.npmjs.com/package/yaml-diff-patch) and
  [`yawn-yaml`](https://www.npmjs.com/package/yawn-yaml) keep comments and most
  formatting, but do not promise that the bytes outside the edit are
  unchanged, and have no typed refusals.
- [`@osdlc/frontmatter-lossless`](https://www.npmjs.com/package/@osdlc/frontmatter-lossless)
  splits a Markdown note into its frontmatter and body. The two compose:
  split the note, edit the YAML bytes here, and put the note back together.

The Rust crate [`yaml-splice`](https://crates.io/crates/yaml-splice) is the
reference implementation of the same spec. The family's cases are in
`packages/conformance/yaml-splice/` in the repository, and this package's tests
run every one of them.

## Stability

The package is 0.x, so any minor release may break the API. Within that, each
export is stable or experimental. A breaking change to a stable export is
listed in the CHANGELOG under "Breaking". Any release may change or remove an
experimental export.

The experimental exports:

- none

## Tested claims

| Claim | Test |
|---|---|
| Every case of the `yaml-splice` family passes, on the source and on the build | `tests/conformance.test.ts`, `tests/corpus-dist.test.ts` |
| Comments, key order and quoting outside the edit are kept | family case `a_changed_value_keeps_comments_key_order_and_quoting` |
| A BOM is kept | family case `a_bom_is_preserved_and_outside_every_span` |
| CRLF and mixed line endings are kept | family cases `crlf_line_endings_survive_outside_the_edited_span`, `mixed_line_endings_are_not_normalized` |
| Some edits change one line and nothing else | `tests/index.test.ts`, "checks on the family edit cases" |
| An edit that changes no value returns the input bytes | `tests/index.test.ts`, "a semantic no-op …" |
| Non-finite numbers are refused before any write | `tests/index.test.ts`, "a non-finite number in a Set value" |
| `EditErrorCode` lists every refusal the Rust crate has, plus `InvalidEdit` | `tests/index.test.ts`, "EditErrorCode" |
| A malformed or too deeply nested edit is `InvalidEdit` | `tests/index.test.ts`, "an edit the editor cannot read" |
| Spans are in UTF-8 bytes, after a BOM | `tests/refusal-mapping.test.ts` |

## Runtimes and platforms

Node.js 22 or later, ESM only. The built package is tested on Node.js 22, 24
and 26. The code is ES2022 plus `TextEncoder` and `TextDecoder`, and its one
dependency, `yaml`, has no runtime dependencies of its own, but other
runtimes, such as Bun, Deno or a browser, are not tested. It has no file system
or platform code. Its tests run on Linux and macOS.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
