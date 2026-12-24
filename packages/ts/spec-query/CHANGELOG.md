# @osdlc/spec-query

## [Unreleased]

## [0.2.2] - 2026-12-23

### Fixed

- e291119: a duplicate key takes its last value even when that value does not parse, so `n=5&n=x` gives the default, as the README says and as a repeated key from a router already did; it gave `5`. A type declared in `types` for a key whose default is a group now decodes: `encode` wrote the key and `decode` ignored it. `decodeEntries` gives the default for an array nested in a repeated key, and no longer overflows the stack on one that holds itself. `diff` no longer reads a hole in a sparse array as equal to any element. `DeepPartial` types a nullable or optional group as partial, as `diff` returns it, and keeps a branded string, `Date`, `Map`, `Set` or function whole, so code that read a key of such a group as always present, or assigned or spread the group as whole, may now need a check. A nullable or optional class instance of any other kind, such as `URL | null`, now reads as partial too, as one that is never null already did. The README now says which values `merge` cannot give back, that `encodeEntries` never writes a `null`, and how to pass `URLSearchParams` to `decodeEntries`.

## 0.2.1

First public release. `@osdlc/spec-query` stores view state as its difference from a defaults object
and puts that difference in a URL: `diff` and `merge` for storage, `encodeEntries`/`decodeEntries`
and `encode`/`decode` for query pairs and strings. The defaults object is the schema. No
dependencies.

### Changed

- `encode` and `encodeEntries` drop a `null` over a non-null default instead of writing `key=~`,
  which `decode` read back as the default. They also drop a `BigInt` and a cyclic value instead of
  overflowing the stack.
- The package ships built ESM from `dist/` only, with types beside it, and resolves only through
  `exports`; the `main` and `types` fields are gone. It declares `engines.node >=22`.
- The licence is now `MIT OR Apache-2.0` (was `MIT`), with `SECURITY.md` and `CONTRIBUTING.md`.

### Fixed

- `decode`, `decodeEntries`, `encode` and `specQueryKeys` no longer read inherited names such as
  `valueOf` as a declared type (it threw `TypeError`); only an own entry of `types` naming a real
  field type counts.
- A `__proto__` key in defaults, a patch or a decoded path is now copied as plain data by `diff`,
  `merge` and the decoders, so the result keeps `Object.prototype` and nothing is polluted.
- `encode` and `encodeEntries` drop a string, or a key, holding a lone surrogate instead of throwing
  `URIError`.
- `diff` and `merge` treat a `Date`, `Map` or class instance as one opaque value instead of an empty
  object: `diff` compares a `Date` by its time and anything else by identity, so two different
  dates, or two different maps, now differ.
- `decode` keeps valid `%XX` escapes around a malformed one (`a%20b%` reads `a b%`) instead of
  leaving the whole text undecoded.
- `diff` tells `NaN` and `Infinity` apart from `null`, in arrays too.
- `diff` returns a fresh copy; mutating the result no longer changes the input.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.2.0] - 2026-10-22 (unpublished)

#### Changed

- Breaking: the package scope changed to `@osdlc`; update the import specifier.

### [0.1.0] - 2026-09-07 (unpublished)

#### Added

- `diff` and `merge` of a value against a defaults object.
- `encode` and `decode` of that difference as a readable query string, and `encodeEntries`,
  `decodeEntries` and `specQueryKeys` for a router that owns percent-encoding.
- `CodecOptions.omit` and `CodecOptions.types`.
