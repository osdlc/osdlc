---
name: "@osdlc/markdown-contract"
kind: package
language: ts
layer: "[note-parts](../layers/note-parts.md)"
states: [present, target]
status: published
version: "0.10.4"
registry: "https://www.npmjs.com/package/@osdlc/markdown-contract"
published:
  npm: "0.10.4"
repo_present: "[osdlc/osdlc](../repos/osdlc-osdlc.md)"
path_present: packages/ts/markdown-contract
repo_target: "[osdlc/osdlc](../repos/osdlc-osdlc.md)"
path_target: packages/ts/markdown-contract
twin: "[markdown-contract-rs](markdown-contract-rs.md)"
tasks:
  - "[56 Contract spec](../tasks/56%20Contract%20spec.md)"
  - "[57 Body contract](../tasks/57%20Body%20contract.md)"
  - "[105 Contract frontmatter](../tasks/105%20Contract%20frontmatter.md)"
depends:
  - "[gfm-table](gfm-table.md)"
---

Checks the structure of one document against a contract: its frontmatter, heading sections, tables,
lists and code blocks. Then reads it as a typed model.

## Notes

- Its shared test cases still live inside the package. The architecture plans a shared conformance
  family for it.
- It also depends on @osdlc/cli-tool, a general library with no record here.
