---
number: 11
title: Link resolver
detail: "after PRs 649, 651"
status: todo
type: functional
milestone: "[m-model](../milestones/m-model.md)"
prs:
  - "[osdlc/osdlc#649](https://github.com/osdlc/osdlc/pull/649)"
  - "[osdlc/osdlc#651](https://github.com/osdlc/osdlc/pull/651)"
---

Teach markdown-link to resolve links.
[osdlc/osdlc#649](https://github.com/osdlc/osdlc/pull/649) and
[#651](https://github.com/osdlc/osdlc/pull/651) have merged, so the Rust crate resolves links
(`LinkIndex`). Left: add a TypeScript resolver taken from vault-graph-core's copy of the Rust one, with shared cases. Can start now.
