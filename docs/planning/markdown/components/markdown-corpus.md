---
name: "@osdlc/markdown-corpus"
kind: package
language: ts
layer: "[corpus-model](../layers/corpus-model.md)"
states: [present, target]
status: published
version: "0.3.1"
registry: "https://www.npmjs.com/package/@osdlc/markdown-corpus"
published:
  npm: "0.3.1"
repo_present: "[osdlc/osdlc](../repos/osdlc-osdlc.md)"
path_present: packages/ts/markdown-corpus
repo_target: "[osdlc/osdlc](../repos/osdlc-osdlc.md)"
path_target: packages/ts/markdown-corpus
twin: "[markdown-corpus-rs](markdown-corpus-rs.md)"
tasks:
  - "[12 One TS model](../tasks/12%20One%20TS%20model.md)"
  - "[13 Switch users](../tasks/13%20Switch%20users.md)"
  - "[14 Validator](../tasks/14%20Validator.md)"
  - "[15 Query layer](../tasks/15%20Query%20layer.md)"
  - "[72 Queries span references](../tasks/72%20Queries%20span%20references.md)"
  - "[32 Rust validator](../tasks/32%20Rust%20validator.md)"
depends:
  - "[frontmatter-lossless](frontmatter-lossless.md)"
  - "[markdown-link](markdown-link.md)"
  - "[markdown-tags](markdown-tags.md)"
edge_notes:
  - edge: depends
    to: "[markdown-link](markdown-link.md)"
    note: "Task 12 puts it on markdown-link's resolver too."
---

The TypeScript corpus model, the twin of the Rust crate. Today it is dev's markdown-vault under a new
name. The plan is to merge vault-graph-core into it, on markdown-link's resolver.

## Notes

- Decision D3 names it markdown-corpus.
- It came to osdlc in [osdlc/osdlc#1355](https://github.com/osdlc/osdlc/pull/1355), with a
  conformance family that records where it differs from the crate.
