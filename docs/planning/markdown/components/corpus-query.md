---
name: "@osdlc/corpus-query"
kind: package
language: ts
layer: "[query](../layers/query.md)"
states: [present, target]
status: published
version: "0.1.7"
registry: "https://www.npmjs.com/package/@osdlc/corpus-query"
published:
  npm: "0.1.7"
repo_present: "[osdlc/osdlc](../repos/osdlc-osdlc.md)"
path_present: packages/ts/corpus-query
repo_target: "[osdlc/osdlc](../repos/osdlc-osdlc.md)"
path_target: packages/ts/corpus-query
depends:
  - "[corpus-schema-ts](corpus-schema-ts.md)"
---

Queries one corpus-schema corpus: describes its types, finds records by filter and full-text search,
reads a record with its references and backlinks, and walks references.

## Notes

- One core behind a TypeScript API, a `corpus-query` command, a REST server and an MCP server.
- The plan does not mention it. It stands beside the planned query layer.
