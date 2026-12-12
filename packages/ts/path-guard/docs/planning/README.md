---
last_updated: 2026-11-19
---

# path-guard planning

Why `@osdlc/path-guard` has the shape it has, and the words it uses with a
fixed meaning. The [README](../../README.md) says how to use the package.

These files are maintained here, in
[osdlc/osdlc](https://github.com/osdlc/osdlc). Open an issue or a pull request
there. The Rust crate [`path-guard`](../../../../rust/path-guard/docs/planning/README.md)
shares them.

## Layout

| Folder                     | Holds                                         | Ids     |
| -------------------------- | --------------------------------------------- | ------- |
| [`decisions/`](decisions/) | Choices that shape the package, one per topic | `D-nn`  |
| [`tasks/`](tasks/)         | Work, open or done                            | `T-nn`  |
| [`terms/`](terms/)         | Words the docs use with a fixed meaning       | `TM-nn` |

Ids are numbers in order of writing, zero-padded to two digits so they sort.
They are never reused. Entries link to each other with relative links.

Each entry has a `state`. A decision is `proposed`, `accepted` or
`superseded`. A proposed decision waits for the owner's sign-off, and a
superseded decision names the one that replaces it. A task is `open` or
`done`. A term is `accepted`, or `superseded` once it no longer describes the
package.

## Decisions

- [D-01](decisions/D-01-package-name.md): Package name
- [D-02](decisions/D-02-version-line-and-stability.md): Version line and
  stability
- [D-03](decisions/D-03-platforms.md): Platforms
- [D-04](decisions/D-04-error-kind-growth.md): How `PathErrorKind` grows
- [D-05](decisions/D-05-kept-names-for-0-2.md): `isInside` and
  `realpathOrSelf` keep their names for 0.2.x (superseded by D-06)
- [D-06](decisions/D-06-api-makes-the-filesystem-visible.md): The 0.3.0 API
  makes the filesystem visible

## Open tasks

- [T-04](tasks/T-04-rust-0-3-0-api.md): Rust 0.3.0 API
- [T-05](tasks/T-05-ts-0-3-0-api.md): TypeScript 0.3.0 API
- [T-06](tasks/T-06-parity-fixture-0-3-0.md): Parity fixture for 0.3.0
- [T-07](tasks/T-07-terms-for-0-3-0.md): Terms for 0.3.0
- [T-08](tasks/T-08-windows-verbatim-and-device-roots.md): The twins agree on
  verbatim UNC and device roots

## Done tasks

- [T-01](tasks/T-01-browser-safe-lexical-entry.md): A browser-safe
  `./lexical` entry point
- [T-02](tasks/T-02-rust-windows-dot-dot-fold.md): The Rust crate folds `..`
  as text on Windows
- [T-03](tasks/T-03-is-inside-sibling-prefix-test.md): Test that `isInside`
  rejects a sibling-prefix directory

## Terms

- [TM-01](terms/TM-01-relative-path.md): Relative path
- [TM-02](terms/TM-02-lexical.md): Lexical
- [TM-03](terms/TM-03-path-containment.md): Path containment
- [TM-04](terms/TM-04-escape.md): Escape
- [TM-05](terms/TM-05-separator-folding.md): Separator folding
- [TM-06](terms/TM-06-segment.md): Segment
- [TM-07](terms/TM-07-real-path.md): Real path
- [TM-08](terms/TM-08-path-resolver.md): Path resolver
- [TM-09](terms/TM-09-unresolvable-path.md): Unresolvable path
- [TM-10](terms/TM-10-guard.md): Guard
- [TM-11](terms/TM-11-reserved-name.md): Reserved name
- [TM-12](terms/TM-12-path-warning.md): Path warning
- [TM-13](terms/TM-13-alternate-data-stream.md): Alternate data stream
