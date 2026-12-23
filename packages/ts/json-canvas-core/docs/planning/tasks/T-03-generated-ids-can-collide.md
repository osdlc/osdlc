---
id: T-03
type: task
state: done
created: 2026-11-22
---

# T-03: Generated ids can collide

## Goal

A node or edge id made by the engine is unique on the canvas it is made for.

## Today

Done. `createNode`, `createEdge` and `duplicateNodes` check a generated id against the canvas. Ids
still come from `Math.random`, up to 12 hex digits. Before, a collision made `createNode` and
`createEdge` fail with `ID_ALREADY_EXISTS` and gave `duplicateNodes` two nodes with one id. It was
unlikely, and so was an empty id.

## Approach

- [x] Add a suffix to a generated id until it is not on the canvas and not empty. A new draw each time
      would not end with a source that repeats itself. A stronger source such as `crypto.randomUUID`
      is not needed for this, and the build config declares no runtime globals on purpose
      (`types: []`).
- [x] Keep `generateId` internal, as [D-02](../decisions/D-02-api-for-the-first-release.md) records.

## Acceptance criteria

- [x] A test with a stubbed generator that repeats an id gets a different id the second time.
- [x] No operation can produce two nodes with one id.
