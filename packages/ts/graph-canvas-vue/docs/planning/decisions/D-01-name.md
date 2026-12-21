---
id: D-01
type: decision
state: accepted
created: 2026-12-19
---

# D-01: Name

## Decision

- The package is `@osdlc/graph-canvas-vue` on npm. The owner confirmed the name on 2026-12-19.
- It is the Vue 3 force-graph component and its palette.

## Alternatives

- `@osdlc/graph-canvas-vue` was free on npm on 2026-12-19 and sits in the scope the other packages of
  this repository use. Names under other scopes were free too and were set aside for that reason.
- The unscoped `graph-canvas` is an unrelated D3 package, and `@loradb/lora-graph-canvas` is a React
  library under a source-available licence. Neither is a Vue force graph.

## Why

- The name says what the package draws, and the scope matches the home.

## Consequences

- The README names `vue-force-graph` as the nearest Vue package and says how this one differs
  ([D-02](D-02-api-for-the-first-release.md)).
