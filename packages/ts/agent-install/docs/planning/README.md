---
last_updated: 2026-12-02
---

# agent-install planning

Why `@osdlc/agent-install` has the shape it has. The [README](../../README.md)
says how to use the package. This folder says why it is shaped as it is.

These files are maintained here, in [osdlc/osdlc](https://github.com/osdlc/osdlc). Open an issue
or a pull request there.

## Layout

| Folder                     | Holds                                         | Ids    |
| -------------------------- | --------------------------------------------- | ------ |
| [`decisions/`](decisions/) | Choices that shape the package, one per topic | `D-nn` |

Ids are numbers in order of writing, zero-padded to two digits so they sort. They are never
reused. Each decision has a `state`: `proposed`, `accepted` or `superseded`. A proposed decision
waits for the owner's sign-off.

## Decisions

- [D-01](decisions/D-01-scope.md): A package of its own, for the CLI only
