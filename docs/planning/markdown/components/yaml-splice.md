---
name: "@osdlc/yaml-splice"
kind: package
language: ts
layer: "[formats](../layers/formats.md)"
states: [present, target]
status: published
version: "0.4.0"
registry: "https://www.npmjs.com/package/@osdlc/yaml-splice"
published:
  npm: "0.4.0"
repo_present: "[osdlc/osdlc](../repos/osdlc-osdlc.md)"
path_present: packages/ts/yaml-splice
repo_target: "[osdlc/osdlc](../repos/osdlc-osdlc.md)"
path_target: packages/ts/yaml-splice
---

Edits YAML fields in place and keeps every other byte, comments included. From 0.5 it is native
TypeScript, read through the npm `yaml` package; before that it was the Rust crate built to
WebAssembly.

## Notes

- A general library, not one the plan owns: config-layers depends on it
  ([D-SM4K](https://github.com/osdlc/osdlc/blob/main/docs/decisions/D-SM4K-markdown-ecosystem-home.md)).
- It is a twin of the Rust crate: both implement the yaml-splice conformance family
  (`packages/conformance/yaml-splice/`) and run all its cases, the YAML test suite included.
- It edits any YAML mapping, not only frontmatter. Frontmatter is its main use today:
  frontmatter-lossless splits the note, and yaml-splice edits the YAML part.
