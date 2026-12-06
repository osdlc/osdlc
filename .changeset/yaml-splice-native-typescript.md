---
"@osdlc/yaml-splice": minor
---

The package is now native TypeScript, on the npm `yaml` package (v2), its one dependency. It no longer runs the Rust crate built to WebAssembly. It is the second implementation of the `yaml-splice` conformance family, beside the crate, and passes every case of the family's four sections. A document is read as the family's SPEC.md says, which is how the crate reads from 0.5.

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
