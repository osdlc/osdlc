---
name: "@osdlc/markdown-vault-bases"
kind: package
language: ts
layer: "[query](../layers/query.md)"
states: [present, target]
status: published
version: "0.2.1"
registry: "https://www.npmjs.com/package/@osdlc/markdown-vault-bases"
published:
  npm: "0.2.1"
repo_present: "[osdlc/osdlc](../repos/osdlc-osdlc.md)"
path_present: packages/ts/markdown-vault-bases
repo_target: "[osdlc/osdlc](../repos/osdlc-osdlc.md)"
path_target: packages/ts/markdown-vault-bases
tasks:
  - "[13 Switch users](../tasks/13%20Switch%20users.md)"
  - "[15 Query layer](../tasks/15%20Query%20layer.md)"
  - "[16 JSON and SQLite](../tasks/16%20JSON%20and%20SQLite.md)"
  - "[72 Queries span references](../tasks/72%20Queries%20span%20references.md)"
depends:
  - "[path-guard](path-guard.md)"
  - "[markdown-corpus](markdown-corpus.md)"
reads_new:
  - "[corpus-schema-ts](corpus-schema-ts.md)"
edge_notes:
  - edge: reads_new
    to: "[corpus-schema-ts](corpus-schema-ts.md)"
    note: The architecture says the query layer reads the corpus model and corpus-schema.
---

Runs Obsidian Bases (.base) queries over a vault, on top of the corpus model.

## Notes

- It came from sksizer/dev, where it is markdown-vault-query, in
  [osdlc/osdlc#1450](https://github.com/osdlc/osdlc/pull/1450)
  ([D-SM4K](https://github.com/osdlc/osdlc/blob/main/docs/decisions/D-SM4K-markdown-ecosystem-home.md),
  amended).
- Problem F9: two query layers (this and a loader corpus-schema planned).
- The architecture keeps the word db for this layer, and decision D5 (what db means) is open.
- Task 16 adds a build that writes every valid record to JSON files and a SQLite file.
