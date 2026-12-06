---
id: D-08
type: decision
state: accepted
created: 2026-12-06
supersedes: D-03-committed-wasm.md
---

# D-08: A native TypeScript implementation, held to the family's suite

Supersedes [D-03](D-03-committed-wasm.md), the WebAssembly parts of
[D-04](D-04-platforms-runtimes-and-package-contents.md), the "binding, not a
second implementation" point of [D-01](D-01-name-and-scope.md), and the
"no option for exact matching" point of [D-05](D-05-case-insensitive-keys.md).

## Context

Up to 0.4 this package was the `yaml-splice` Rust crate built to WebAssembly
(D-03). Its tests ran the crate's own fixture corpus, so the two could not
drift apart, but only because there was one implementation.

The crate's 0.5 reads YAML by a written spec: the `yaml-splice` conformance
family's [SPEC.md](../../../../../conformance/yaml-splice/SPEC.md), with its
cases in `packages/conformance/yaml-splice/` (the YAML test suite's documents,
and the edit cases). The npm `yaml` package (v2) reads every one of those
documents as the spec says, with a thin layer for the checks it leaves to its
caller (unique keys, scalar keys, distinct key text, aliases).

## Decision

- The package is native TypeScript. It reads with `yaml` v2, its one
  dependency, and its editor is a port of the crate's edit, splice, path,
  flow and render code. It is a second implementation of the family, listed
  in `packages/conformance/families.json`, not a binding.
- Its tests run every case of every section of the family, on the source
  (`tests/conformance.test.ts`) and on the built package
  (`tests/corpus-dist.test.ts`). A case it fails carries a `skip.ts` with the
  reason, and the run fails when a skipped case passes.
- The crate stays the reference: it writes every expected value. The two
  implementations share the major and minor version.
- `editYaml` takes `{ caseSensitive }`, which the family's cases need, and
  the package exports `parseYaml`, the reader the load sections run.
- `wasm/`, the `#wasm` import, the `build:wasm` script, the
  `yaml-splice-wasm` crate and the CI step that compared a rebuild with the
  committed bytes are removed.
- From D-04: Node.js 22 or later, ESM only, `dist/` only in the tarball,
  tested on Node 22 and 24. The `wasm-bindgen --target nodejs` glue, its
  `fs` read of the `.wasm` and the `dist/wasm/` copy are gone. Bun, Deno and
  browsers are not tested, so the README no longer claims Bun.

## Why

- One spec, two native implementations held to the same suite. A difference
  between them is a failing case, found in either repository's tests, rather
  than a property of one shared binary. The spec, not the crate's code, says
  what a document means.
- The WebAssembly build tied the package to Node's `fs`, a pinned
  `wasm-bindgen` and `wasm-opt`, and a byte-for-byte check that every crate
  version bump broke. A TypeScript build needs none of that.
- `yaml` is already the most used JavaScript YAML reader, and the spec takes
  its `stringify` as the way a value is written, so the package writes with
  the same rules it reads by.

## Consequences

- A change to how YAML is edited goes into both implementations, with a case
  in the family: the crate's generator writes its expected value, and both
  test suites run it.
- The package's behaviour follows the spec, so 0.5 changes what callers get
  from 0.4 (see the CHANGELOG): duplicate, collection and colliding keys are
  refused, integers are `bigint`, and `parseYaml` is new.
- The package now has a runtime dependency, `yaml`, on a caret range from the
  workspace catalog.
