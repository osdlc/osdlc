# macos-procargs planning

Why `@osdlc/macos-procargs` has the shape it has. The
[README](../../README.md) says how to use the package.

These files are maintained here, in
[osdlc/osdlc](https://github.com/osdlc/osdlc). Open an issue or a pull request
there.

## Layout

| Folder                     | Holds                                           | Ids    |
| -------------------------- | ----------------------------------------------- | ------ |
| [`decisions/`](decisions/) | Choices that shape the package, one per topic   | `D-nn` |
| [`research/`](research/)   | What the kernel returns, verified or docs-only  | `R-nn` |

Ids are numbers in order of writing, zero-padded to two digits so they sort.
They are never reused. A decision is `proposed`, `accepted` or `superseded`.
A research note marks each statement **Verified** (run and seen) or
**Docs-only** (read, not run).

## Decisions

- [D-01](decisions/D-01-node-ffi-and-null-elsewhere.md): `sysctl` through
  `node:ffi`, and null where that cannot be done

## Research

- [R-01](research/R-01-kern-procargs2.md): What `KERN_PROCARGS2` returns, and
  what `node:ffi` needs
