---
id: T-02
type: task
state: done
created: 2026-11-22
---

# T-02: Hit testing follows paint order

## Goal

`CanvasViewModel.findNodeAtPoint` returns the node a renderer shows on top.

## Today

Done. `findNodeAtPoint` tests the nodes in the order `sortNodesForRendering` gives, last first.
Before, it tested the canvas array from the last node to the first, so a group that came late in the
array could win over a node drawn on top of it.

## Approach

- [x] Test the nodes in the order `sortNodesForRendering` gives, last first.
- [x] Keep the result for a canvas with no groups unchanged.

## Acceptance criteria

- [x] A test with a group after a node it contains finds the node at a point on both.
- [x] The existing view model tests still pass.
