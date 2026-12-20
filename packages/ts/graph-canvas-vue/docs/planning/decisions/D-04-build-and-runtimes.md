---
id: D-04
type: decision
state: accepted
created: 2026-12-19
---

# D-04: Build, licence and runtimes

## Decision

- The package ships compiled `dist/` with declarations, built as `@osdlc/json-canvas-vue` is: Vite
  writes `index.js`, `palette.js` and `style.css`, and `vue-tsc` writes the declarations. `exports`
  lists `.`, `./palette` and `./style.css`.
- The licence is `MIT OR Apache-2.0`, like every library in this repository.
- Node 22 or later for building, testing and the palette on a server. The component runs in
  evergreen browsers (current Chrome, Edge, Firefox and Safari), with a canvas for 2D and WebGL for
  3D.
- The renderers (`force-graph`, `3d-force-graph`, `three`) are dependencies and stay external to the
  build. Each loads on demand.

## Why

- A `.vue` file cannot be loaded by Node or by most bundlers without a Vue plugin, so shipping
  source would put that on every consumer.
- The unit tests replace the renderers with recorders, since jsdom has no canvas or WebGL. Browsers
  are therefore not tested, and the README says what it supports, not what a suite proves.
