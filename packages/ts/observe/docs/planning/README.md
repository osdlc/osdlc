---
last_updated: 2026-12-06
---

# observe planning

Why `@osdlc/observe` has the shape it has. The [README](../../README.md) says
how to use the package. This folder says why.

These files are maintained here, in
[osdlc/osdlc](https://github.com/osdlc/osdlc). Open an issue or a pull request
there.

## Layout

| Folder                     | Holds                                         | Ids    |
| -------------------------- | --------------------------------------------- | ------ |
| [`decisions/`](decisions/) | Choices that shape the package, one per topic | `D-nn` |

Ids are numbers in order of writing, zero-padded to two digits so they sort.
They are never reused. Each decision has a `state`: `proposed` (under review,
not built yet), `accepted` or `superseded`. A proposed decision waits for the
maintainer's sign-off. A superseded decision names the one that replaces it.

## Decisions

- [D-01](decisions/D-01-name-and-scope.md): Name and scope
- [D-02](decisions/D-02-version-line-and-stability.md): Version line and
  stability
- [D-03](decisions/D-03-wire-names.md): Wire names
- [D-04](decisions/D-04-closed-unions.md): The unions are closed
- [D-05](decisions/D-05-zod-is-a-peer-dependency.md): zod is a peer dependency
- [D-06](decisions/D-06-machine-id-and-its-inputs.md): Machine id and its
  inputs
- [D-07](decisions/D-07-helper-types-for-model-types.md): Helper types for
  model types
- [D-08](decisions/D-08-platforms.md): Platforms
- [D-09](decisions/D-09-the-redactor-lives-here.md): The redactor lives here
- [D-10](decisions/D-10-hook-envelope.md): The hook envelope
- [D-11](decisions/D-11-meta-transcript-index-and-folder-names.md): Session
  meta, a transcript index and safe folder names (proposed; stable exports)
- [D-12](decisions/D-12-conversation-id.md): The harness's own id is
  `conversationId`, and the old key is not read
