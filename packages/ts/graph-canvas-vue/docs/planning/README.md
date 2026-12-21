# graph-canvas planning

Why `@osdlc/graph-canvas-vue` has the shape it has. The [README](../../README.md) says how to use the
package.

These files are maintained in [osdlc/osdlc](https://github.com/osdlc/osdlc). Open an issue or a
pull request there.

## Layout

| Folder                     | Holds                                         | Ids    |
| -------------------------- | --------------------------------------------- | ------ |
| [`decisions/`](decisions/) | Choices that shape the package, one per topic | `D-nn` |

Ids are numbers in order of writing, zero-padded to two digits so they sort. They are never reused.
Each decision has a `state`: `proposed`, `accepted` or `superseded`.

## Decisions

- [D-01](decisions/D-01-name.md): Name
- [D-02](decisions/D-02-api-for-the-first-release.md): The API for the first release
- [D-03](decisions/D-03-version-line-and-stability.md): Version line and stability
- [D-04](decisions/D-04-build-and-runtimes.md): Build, licence and runtimes
- [D-05](decisions/D-05-token-contract.md): The `--d-viz-*` token contract
