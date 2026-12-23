# markdown-vault-bases planning

Why `@osdlc/markdown-vault-bases` has the shape it has, and the work still open on it. The
[README](../../README.md) says how to use the package.

These files are maintained in [osdlc/osdlc](https://github.com/osdlc/osdlc). Open an issue or a
pull request there.

## Layout

| Folder                     | Holds                                         | Ids    |
| -------------------------- | --------------------------------------------- | ------ |
| [`decisions/`](decisions/) | Choices that shape the package, one per topic | `D-nn` |
| [`tasks/`](tasks/)         | Work, open or done                            | `T-nn` |

Ids are numbers in order of writing, zero-padded to two digits so they sort. They are never
reused. Each entry has a `state`. A decision is `proposed`, `accepted` or `superseded`; a proposed
decision waits for the owner's sign-off. A task is `open` or `done`.

## Decisions

- [D-01](decisions/D-01-alternatives.md): Alternatives, and why this package continues (proposed)
- [D-02](decisions/D-02-bases-behaviour.md): Which Obsidian Bases behaviour the package follows

## Open tasks

- [T-01](tasks/T-01-embedded-base-fences.md): `extractEmbeddedBases` matches fences too loosely
- [T-02](tasks/T-02-windows.md): Test on Windows
- [T-03](tasks/T-03-newer-bases-behaviour.md): Compare with Obsidian releases after 1.13
