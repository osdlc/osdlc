# @osdlc/yaml-splice

## [Unreleased]

## [0.5.2] - 2026-12-25

### Fixed

- b3f1896: comments that an edit lost, edits that were refused for no reason, and text that was read or written wrongly. The Rust crate `yaml-splice` has the same fixes, and both run the same new cases.

  - A `Set` or `SetPath` over a block value keeps the comment on the key's own line, `tags: # sorted` or `text: | # why`. It was dropped.
  - A `SetPath` inside a flow collection that replaces a value holding a comment is refused as `UnsupportedPath`. The comment was dropped. A `#` in a quoted string of a nested flow collection no longer keeps the collection from being removed.
  - `SetPath` works on a sequence item that is a block scalar, on an anchored item that starts a sequence at its key's own column, on a key in a flow collection that has no value (`{a, b: 1}`), and after a non-ASCII anchor name. They were refused, or indented too far.
  - A key whose value is only an anchor or a tag (`a: &x`, `a: !!null # note`), and a mapping that ends in `? key`, can be set and removed, and the comment and the last line break stay.
  - An anchor or a tag on a sequence item is dropped when the item becomes a mapping or a sequence on the same line. It ended up on the first key.
  - Removing or renaming a key that a flow mapping with a `<<` does not hold itself is refused, as in a block mapping below the root.
  - A NUL in a document is `invalid_yaml`. It was read as text.
  - An alias of an anchor that a node inside the anchored one defines again (`&x [&x 1]`, then `*x`) reads as the inner node, the later of the two. It read as the outer one.
  - A string with U+FEFF anywhere in it is written double-quoted, not only one that starts with it, and a string with a line break is written on one line inside a flow collection. The second was refused.
  - `changed` is `false` when a value differs but is written as the bytes that are there.
  - A new key goes in the right column after a first key with an anchor, a tag or a `?`, and a string such as `---` can be set in a flow collection. Both were refused.

### Security

- f475888: a document whose collections nest more than 255 levels deep, an alias's copy included, is refused as `invalid_yaml` (`MalformedYaml` for an edit), and an edit that would write one as `InvalidResult`. A short text such as `- - - …` ran out of stack, and a very long path threw a `RangeError`. The Rust crate `yaml-splice` has the same limit for documents.

## [0.5.1] - 2026-12-23

### Fixed

- 53ebf47: how `!!float` digits are read, and edits that were written wrong or threw a `TypeError` instead of an `EditError`. The README and TSDoc are corrected too.

  - `!!float` on plain digits reads as a float: `!!float 3` is `3`, as the crate reads it, and as a key its text is the number's (`!!float 03` is `'3'`). It read as a string, so a `Set` to `'3'` changed nothing. On a sequence item or inside a flow collection the tag stays, so a string of digits set there is now refused as `InvalidResult`; it was written after the tag, where it reads as a float.
  - A `Date`, a `Set`, a `RegExp`, a typed array, a boxed string or another built-in object in a value, and an object with a `Symbol.toStringTag`, is refused as `InvalidEdit`. A built-in was written as `{}`, or as a mapping of its indices. The types already ruled these out.
  - A hole in a sparse array is refused as `InvalidEdit`, in the edits, a path or a value. It threw a `TypeError` or gave another code.
  - A path segment with no string form, such as `Object.create(null)`, is refused as `InvalidEdit`. It threw a `TypeError`.
  - The messages of a nested `AmbiguousKey` and of a sequence with an empty item no longer say what is not so: a nested key was called top-level, and anchored and tagged items are edited.

## 0.5.0

### Minor Changes

- b5bc2cd: The package is now native TypeScript, on the npm `yaml` package (v2), its one dependency. It no longer runs the Rust crate built to WebAssembly. It is the second implementation of the `yaml-splice` conformance family, beside the crate, and passes every case of the family's four sections. A document is read as the family's SPEC.md says, which is how the crate reads from 0.5.
  
  New:
  
  - `parseYaml(source)` reads one document (a string, or UTF-8 bytes) to a `YamlValue`: integers as `bigint`, floats as `number`, a mapping as a `Map` with string keys in source order, an empty document as `null`. A refused document throws a `YamlLoadError` whose `kind` (a `LoadErrorKind`) is `invalid_yaml`, `duplicate_key`, `collection_key`, `key_collision`, `multiple_documents` or `invalid_utf8`.
  - `editYaml(source, edits, options?)` takes `EditOptions`, `{ caseSensitive?: boolean }`, to match keys exactly. The default still matches them ignoring case.
  - An `EditValue` may be a `bigint`, written exactly at any size, or a `Map`, written in its order.
  - Paths go through block sequences and flow collections (`SetPath` on `['ports', 1]`, on `['servers', 0, 'host']`, inside `{a: 1}` or `[x, y]`). 0.4 refused them as `UnsupportedPath`.
  
  Breaking:
  
  - A document with a duplicate key, a sequence or mapping as a key, or two keys of one mapping with the same text (such as `1` and `'1'`) is refused as `MalformedYaml`. 0.4 kept the last of two duplicates and read a collection key as `[…]`.
  - Integers too wide for 64 bits are read exactly. 0.4 read them as the nearest float.
  - Aliases may expand to at most 10,000 nodes in all; past that the document is `MalformedYaml`.
  - `MalformedYaml` no longer carries a `span`. `RootNotMapping`, `AmbiguousKey` and `KeyConflict` carry one as before, and `UnsupportedDocument` for a directive.
  - A source that is not a `Uint8Array`, a string with a lone surrogate, and a value that holds itself are refused as `InvalidEdit`. 0.4 threw a `TypeError` for the first and the last.
  - The package no longer claims Bun: it is tested on Node.js 22 and 24 only.
  
  Removed, with nothing in their place: the WebAssembly module and its glue (`dist/wasm/`), and with them the `RuntimeError` a crashed module threw. Any error `editYaml` or `parseYaml` throws other than `EditError` or `YamlLoadError` is a bug.

## 0.4.0

### Minor Changes

- 0e47e68: Nested edits through block mappings: `FieldEdit` gains `SetPath`, `RemovePath` and `RenamePath`, each addressing a field by a `path` of keys (and, for later releases, sequence indices). New `EditErrorCode`s `PathNotFound`, `PathTypeMismatch` and `UnsupportedPath`. A path across a sequence or a flow collection is refused as `UnsupportedPath` for now.

## 0.3.1

### Patch Changes

- fcfea06: A mapping passed as a `Set` value now keeps its key order. It was written with its keys sorted. A key or value that starts with U+FEFF is now written double-quoted, with U+FEFF escaped. Written plain at the start of a document, it was read back as a byte-order mark and dropped. A `Remove` that would move such a line to the start of a document is now refused as `InvalidResult`.

## 0.3.0

### Minor Changes

- b835ae4: An `EditError` with no span (including one whose wasm span was malformed) no longer carries a `span` property set to `undefined`; the key is absent, as the type and its `exactOptionalPropertyTypes` contract say.
  The bundled wasm carries the yaml-splice crate's fixes: `splice_keys` with a key named twice writes it once (the last edit wins) instead of corrupting the output, a replaced collection in a CRLF block keeps CRLF, and a signed hex or octal scalar (`-0x1F`, `+0o7`) reads as a string, as yaml@2 does. A plain `0x`/`0o` scalar too wide for a 64-bit integer (`0xFFFFFFFFFFFFFFFF`) now reads as a number, as yaml@2 reads it, instead of a string; such a top-level key is therefore no longer addressable as a string key.

## 0.2.1

### Patch Changes

- fb712e0: Make every package follow the same conventions. The published manifests and READMEs change; the runtime code and the `dist/` files do not.
  
  - `author` is `sksizer` in every manifest (`@osdlc/typed-gh` had none).
  - `engines.node` is no wider than any dependency's. `@osdlc/typed-gh` and `@osdlc/code-host` now declare `^22.22.2 || ^24.15.0 || >=26.0.0`, the range of `@osdlc/typed-git` and its dependency `hosted-git-info`. `@osdlc/cli-tool` and `@osdlc/trust-repo` declare `>=22`, not `>=22.18`: a `dist/` install needs no TypeScript stripping.
  - `@osdlc/tsconfig` and `@osdlc/prettier-config` are ESM with `sideEffects: false`, and ship SECURITY.md and CONTRIBUTING.md. `@osdlc/prettier-config` has an `exports` map (`.` is `index.json`) in place of `main`.
  - Every README has `## Install` and `## Licence` sections, and every CHANGELOG starts `# @osdlc/<name>`.
  - `@osdlc/color` and `@osdlc/markdown-contract` no longer set a coverage threshold.
  - `@osdlc/yaml-splice` reaches its WebAssembly glue through a `#wasm` entry in `imports`. The shipped `dist/` files are the same.

## 0.2.0

### Minor Changes

- 2f3fc7c: A malformed edit is now refused as the new `EditErrorCode` `InvalidEdit`, and an error that is not a refusal is passed through instead of being reported as `InvalidResult`.
  
  - `InvalidEdit`: a `Set` with no `value` (or `value: undefined`), an unknown tag, or a `Set` value nested more than 124 levels deep (the JSON decoder's recursion limit). These were reported as `InvalidResult`, which says the edit would damage the document, when the edit itself was bad.
  - **Breaking:** `editYaml` rethrows any error without a known code unchanged. Before, it wrapped it in `EditError('InvalidResult', …)`. A Rust panic in the WebAssembly module (`RuntimeError: unreachable`) now reaches the caller as a `RuntimeError`, so a crashed module no longer looks like a normal refusal. Code that catches only `EditError` now sees these errors propagate.

## 0.1.4

### Patch Changes

- fa792c7: The first release on npm. Versions 0.1.0 to 0.1.3 were used only during development and were never published. It edits top-level fields of a YAML mapping in place, on bytes: set, remove or rename a field, and every byte outside the edited span stays as it was, including comments, key order, quoting, a BOM and line endings. It runs the `yaml-splice` Rust crate through WebAssembly, so it has no runtime dependencies and no native code.
  
  - `editYaml(source, edits)` applies a batch of `FieldEdit`s (`Set`, `Remove`, `Rename`) in order and returns an `EditOutcome` (`bytes` and `changed`). The batch is atomic: a refused edit throws an `EditError` with an `EditErrorCode` and, where known, an `EditSpan`, and nothing is returned.
  - Keys match case-insensitively.
  
  Fixed since the last development version:
  
  - `Set` on a quoted value with a comment after it (`title: 'Draft'  # note`) no longer deletes the comment.
  - `Set` on a block scalar (`|` or `>`) no longer joins the next key onto the new value's line, and `Remove` on one no longer deletes the next line too.
  - A comment indented less than a block scalar is kept: `Set` no longer joins it onto the new value's line, and `Remove` no longer deletes it.
  - An empty block scalar (`a: |`, also with a tag or an anchor) can now be set and removed. Both were refused.
  - When a new value is written as a block, the old value's trailing comment moves to the block's header line instead of becoming part of the value.
  - A keep-chomped (`|+`) value keeps its trailing line breaks: setting `"kept\n\n"` no longer writes `"kept\n"`.
  - `editYaml` checks each edit against what it asked for. It throws `EditError('InvalidResult', …)` when an edit would change the value or order of a key it does not address, or when the addressed key would not read back as set, removed or renamed. Before, it returned that document. A `.nan` value in another key no longer counts as a change.
  
  All seven exports are stable. Node.js 22 or later and Bun; no browser or bundler build yet. Shipped as compiled JavaScript with type declarations. Tested on Linux and macOS. Licensed `MIT OR Apache-2.0`.

## History before the first public release

These versions were developed in a private repository before the package moved here, and
were never published. They are rebuilt from the git history.

### [0.1.3] - 2026-09-07 (unpublished)

#### Fixed

- `editYaml` refuses `NaN`, `Infinity` and `-Infinity` anywhere in a `Set` value, nested values
  included, with `EditError('UnrenderableValue', …)` before any byte is written. Before, they
  were written as YAML `null`.

### [0.1.2] - 2026-09-06 (unpublished)

#### Fixed

- The built entry (`dist/`) loads under Node. It imported the WebAssembly glue from a path the
  build did not create.

### [0.1.1] - 2026-07-21 (unpublished)

#### Fixed

- `EditError.span` is a truly optional property, so it type-checks under a consumer's
  `exactOptionalPropertyTypes`.

### [0.1.0] - 2026-07-21 (unpublished)

#### Added

- `editYaml(source, edits)`: set, remove or rename top-level fields of a YAML mapping without
  reserializing it, with the types `FieldEdit`, `EditValue`, `EditOutcome`, `EditError`,
  `EditErrorCode` and `EditSpan`.
