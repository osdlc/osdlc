# markdown-blocks planning

Why `@osdlc/markdown-blocks` has the shape it has. The [README](../../README.md)
says how to use the package, and its [guide](../guide/markdown-blocks.md) gives
the details. This folder says why. The Rust twin, `packages/rust/markdown-blocks`,
shares these decisions.

## Layout

| Folder                     | Holds                                         | Ids    |
| -------------------------- | --------------------------------------------- | ------ |
| [`decisions/`](decisions/) | Choices that shape the package, one per topic | `D-nn` |

Ids are numbers in order of writing, zero-padded to two digits so they sort.
They are never reused. Each decision has a `state`: `accepted` or
`superseded`. A superseded decision names the one that replaces it.

## Decisions

- [D-01](decisions/D-01-own-block-phase.md): Our own block phase, not a
  wrapper over a markdown parser
