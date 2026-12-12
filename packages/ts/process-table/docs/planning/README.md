---
last_updated: 2026-12-06
---

# process-table planning

Why `@osdlc/process-table` has the shape it has. The [README](../../README.md)
says how to use the package.

These files are maintained here, in
[osdlc/osdlc](https://github.com/osdlc/osdlc). Open an issue or a pull request
there.

## Layout

| Folder                     | Holds                                           | Ids    |
| -------------------------- | ----------------------------------------------- | ------ |
| [`decisions/`](decisions/) | Choices that shape the package, one per topic   | `D-nn` |
| [`research/`](research/)   | What each source gives, verified or docs-only   | `R-nn` |

Ids are numbers in order of writing, zero-padded to two digits so they sort.
They are never reused. A decision is `proposed`, `accepted` or `superseded`.
A research note marks each statement **Verified** (run and seen) or
**Docs-only** (read, not run).

## Decisions

- [D-01](decisions/D-01-ps-and-proc-no-native-code.md): `ps`, `lsof` and
  `/proc`, with no native code

## Research

- [R-01](research/prior-art.md): Prior art, and what each source of process
  data gives
