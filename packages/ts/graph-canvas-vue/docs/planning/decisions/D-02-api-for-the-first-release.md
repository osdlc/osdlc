---
id: D-02
type: decision
state: accepted
created: 2026-12-19
---

# D-02: The API for the first release

## Decision

The first public release keeps the API the package already had. The owner confirmed it on
2026-12-19.

| Change | Why |
| --- | --- |
| `Mode` is exported. | It appears in the signature of every palette function, so a caller needs to name it. |
| `link` stays public. | The component uses it for edges with no colour, and a caller drawing its own legend needs the same one. |
| Nothing is renamed. | `recencyColor` takes `mode` where its siblings take `fallbackMode`; they mean different things (see the README), and a rename would hide that. |
| `GraphCanvasNode`, `GraphCanvasEdge` and `link` are `@experimental`. | Callers outside the first apps have not used them, so the shapes may still change. |
| Every prop and the `GraphCanvasLayout` fields are documented. | They were partly undocumented. |

Every other export is stable on the 0.x line. Fields that only the 2D renderer honours say so in
their TSDoc; no field is 3D-only.

## Alternatives considered

- `vue-force-graph` (MIT) wraps force-graph as separate 2D, 3D, VR and AR components. It has no mode
  switch that keeps positions, no pre-resolved style maps and no token-driven palette, and its npm
  page has no README to check it against. It stays the nearest alternative and the README says so.
- `@loradb/lora-graph-canvas` is React, under BUSL-1.1.
- Using `force-graph` and `3d-force-graph` directly is what this package does underneath; the value
  here is one component for both.

## Why

- No version was published, so changing an export breaks no installed program.
