# @osdlc/graph-canvas-vue

## 0.3.0

First public release. `@osdlc/graph-canvas-vue` is a Vue 3 component that draws a force-directed graph in
2D (canvas) or 3D (three.js) from pre-resolved node and edge styles, plus a graph palette read from
`--d-viz-*` custom properties with validated literals as the fallback.

### Added

- `GraphCanvas`, one component driving force-graph (2D) and 3d-force-graph (3D); switching mode
  keeps node positions.
- Types for its inputs and handle: `GraphCanvasNode`, `GraphCanvasEdge`, `GraphCanvasLayout`,
  `ResolvedNodeStyle`, `ResolvedEdgeStyle`, `GraphCanvasHandle`.
- The palette: `categorical`, `neutral`, `surface`, `ink`, `link`, `recencyColor`,
  `assignCategorical`, also importable alone from `@osdlc/graph-canvas-vue/palette`.
- `Mode` (`'light' | 'dark'`) is exported, since the palette signatures use it.
- `dagError` event: `layout.dagMode` is on but the graph has a cycle. Each cycle is reported once
  per dagMode and edge set, and the renderer lays out what it can instead of throwing.
- `ResolvedEdgeStyle.dash` accepts a caller-supplied dash pattern as well as `true`.
- The README documents every prop and event, `GraphCanvasLayout`, and the `--d-viz-*` token
  contract.
- `GraphCanvasNode`, `GraphCanvasEdge` and `link` are experimental; every other export is stable on
  the 0.x line. A test checks the README's Stability section against the `@experimental` tags.

### Changed

- The package ships compiled `dist/` with declarations and supports Node 22 or later and evergreen
  browsers. The built JavaScript does not import CSS: import `@osdlc/graph-canvas-vue/style.css` once.
- The licence is `MIT OR Apache-2.0`.

### Fixed

- Link objects are reused across data updates, so hover and click hit-testing keeps working on long
  sessions.
- The hover highlight shows in 3D and clears when the hover ends after a data update.
- A background click emits a held node click first and does not pair it into a double click.
- A `focusRequest` set before the renderer loads, or during a mode switch, is applied once the node
  has a position.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.2.6] - 2026-10-31 (unpublished)

#### Added

- `dagError` event for cyclic graphs in DAG layout.

#### Fixed

- Link reuse across data updates; 3D hover highlight; background click and focus-request handling.

### [0.2.4] - 2026-09-13 (unpublished)

#### Added

- `ResolvedEdgeStyle.dash` accepts a caller-supplied pattern.

### [0.2.3] - 2026-09-05 (unpublished)

#### Fixed

- Renderer no longer leaks or double-stacks the bloom pass on unmount or mode toggle; overlapping
  2D/3D switches keep the right renderer and node positions; a fast click on a second node no longer
  emits a false `nodeDblclick`; hover state survives prop toggles and data updates; edge `opacity`
  and `label` styles are honoured.

### [0.2.0] - 2026-08-29 (unpublished)

#### Added

- Palette generated from the design-language seeds: eight categorical steps and a sequential ramp.
- Facet-control colours; styling for structural-diagram graphs.

#### Changed

- Breaking: the mode-keyed palette records became functions taking a `fallbackMode`; `recencyColor`
  keeps its `mode` argument.

### [0.1.0] - 2026-08-14 (unpublished)

#### Added

- Initial component and `/palette` export.
