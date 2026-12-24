---
name: "@osdlc/etag-write"
kind: package
language: ts
layer: "[files](../layers/files.md)"
states: [present, target]
status: published
version: "0.3.1"
registry: "https://www.npmjs.com/package/@osdlc/etag-write"
published:
  npm: "0.3.1"
repo_present: "[osdlc/osdlc](../repos/osdlc-osdlc.md)"
path_present: packages/ts/etag-write
repo_target: "[osdlc/osdlc](../repos/osdlc-osdlc.md)"
path_target: packages/ts/etag-write
twin: "[etag-write-rs](etag-write-rs.md)"
---

Writes a file atomically and refuses to overwrite it if someone else changed it since it was read.
Used to save notes without losing edits.

## Notes

- It shares the etag-write conformance family with the Rust crate (packages/conformance/etag-write).
