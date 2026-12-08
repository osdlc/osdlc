---
name: "@osdlc/corpus-site"
kind: package
language: ts
layer: "[render](../layers/render.md)"
states: [present, target]
status: published
version: "0.1.1"
registry: "https://www.npmjs.com/package/@osdlc/corpus-site"
published:
  npm: "0.1.1"
repo_present: "[osdlc/osdlc](../repos/osdlc-osdlc.md)"
path_present: packages/ts/corpus-site
repo_target: "[osdlc/osdlc](../repos/osdlc-osdlc.md)"
path_target: packages/ts/corpus-site
depends:
  - "[corpus-schema-ts](corpus-schema-ts.md)"
  - "[frontmatter-lossless](frontmatter-lossless.md)"
  - "[markdown-render](markdown-render.md)"
---

An Astro integration that publishes a corpus-schema corpus as a static site: a page per type and per
record, with filters and search in the browser.

## Notes

- Field metadata comes from a typed config, and the data is also written as static JSON for small
  apps.
- The plan does not mention it.
