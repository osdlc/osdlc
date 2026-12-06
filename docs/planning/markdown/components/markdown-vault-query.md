---
name: "@osdlc/markdown-vault-query"
kind: package
language: ts
layer: "[query](../layers/query.md)"
states: [present, target]
status: unpublished
repo_present: "[sksizer/dev](../repos/sksizer-dev.md)"
path_present: packages/ts/markdown-vault-query
repo_target: "[osdlc/osdlc](../repos/osdlc-osdlc.md)"
path_target: packages/ts/markdown-vault-query
tasks:
  - "[13 Switch users](../tasks/13%20Switch%20users.md)"
  - "[15 Query layer](../tasks/15%20Query%20layer.md)"
  - "[16 JSON and SQLite](../tasks/16%20JSON%20and%20SQLite.md)"
  - "[72 Queries span references](../tasks/72%20Queries%20span%20references.md)"
depends:
  - "[path-guard](path-guard.md)"
depends_new:
  - "[markdown-corpus](markdown-corpus.md)"
depends_going:
  - "[markdown-vault](markdown-vault.md)"
reads_new:
  - "[corpus-schema-ts](corpus-schema-ts.md)"
edge_notes:
  - edge: depends_new
    to: "[markdown-corpus](markdown-corpus.md)"
    note: "Task 15: the query layer sits on the corpus model."
  - edge: reads_new
    to: "[corpus-schema-ts](corpus-schema-ts.md)"
    note: The architecture says the query layer reads the corpus model and corpus-schema.
---

Runs Obsidian Bases (.base) queries over a vault. In the target it becomes the one query layer, on
top of the corpus model.

## Notes

- Version 0.2.1 in dev; not on npm.
- Open [osdlc/osdlc#1015](https://github.com/osdlc/osdlc/pull/1015) moves it to osdlc/osdlc for its
  first release. The name is being reconsidered, so the target name here is unchanged.
- Problem F9: two query layers (this and a loader corpus-schema planned).
- It stays in sksizer/dev for now (decision D19). Task 15 puts it on top of the corpus model. It
  also planned to move it to osdlc. Its target name is not decided; the architecture keeps the word
  db for this layer, and decision D5 (what db means) is open.
- Task 16 adds a build that writes every valid record to JSON files and a SQLite file.
