/** The canvas's input contracts. Styles arrive pre-resolved — a style engine
 *  (rule matching, palettes, templates) lives with the consumer; the canvas
 *  only paints what these shapes describe.
 *
 *  The two renderers are not equally expressive: GraphCanvas.vue paints the
 *  2D canvas node by node, while the 3D one draws spheres and lines through
 *  three.js. Every field the 3D renderer cannot honour says so on the field
 *  itself — an unannotated field paints in both modes. */

/** Minimal node shape the canvas reads; richer app nodes flow through the
 *  generic parameter unchanged (clicks/hovers emit the consumer's own type).
 *
 *  @experimental The shape may gain required fields in any release. */
export interface GraphCanvasNode {
  id: string
  /** Shown in the hover tip; '' for synthetic nodes. */
  path: string
  title: string
  /** 'ghost' draws the node's shape as a dashed outline, unfilled (2D only). Otherwise
   *  informational: the hover tip shows it when `path` is empty, as "unresolved link" for a
   *  ghost. */
  type: string
}

/** Minimal edge shape: endpoint node ids, both in the graph's nodes. Extra
 *  fields ride along untouched; edge styles are looked up by the edge object's
 *  identity.
 *
 *  @experimental The shape may gain required fields in any release. */
export interface GraphCanvasEdge {
  source: string
  target: string
}

/** Physics + layout knobs, applied live to the running simulation. */
export interface GraphCanvasLayout {
  /** Node repulsion (d3-force many-body strength). Negative pushes nodes apart. */
  charge: number
  /** Target length of a link, in graph units. */
  linkDistance: number
  /** Per-tick velocity damping, 0 to 1. Higher settles sooner. */
  velocityDecay: number
  /** How fast the simulation cools, 0 to 1. Higher stops sooner. */
  alphaDecay: number
  /** force-graph dagMode ('td', 'lr', 'radialout', …); 'off' disables.
   *  A graph with cycles still lays out: the link closing each cycle is
   *  ignored when ranking nodes. */
  dagMode: string
}

/** How one node is painted. Fields marked "2D only" are ignored in 3D. */
export interface ResolvedNodeStyle {
  color: string
  size: number
  /** 2D only — 3D nodes are spheres. */
  shape: 'circle' | 'square' | 'triangle' | 'diamond' | 'star' | 'ring'
  /** Glyph drawn inside the node, in the canvas background colour on a filled node and in
   *  the node's colour on an outlined one. An emoji keeps its own colours. 2D only. */
  icon: string | null
  /** Heading of the hover tip, in both modes. */
  label: string
  /** When `label` is also drawn on the canvas. 2D only. */
  labels: 'auto' | 'always' | 'never' | 'hover'
  /** 2D only — 3D nodes render at one fixed opacity. */
  opacity: number
  /** Shadow bloom behind the node. 2D only; 3D has its own bloom pass. */
  glow: boolean
}

/** How one edge is painted. Fields marked "2D only" are ignored in 3D. */
export interface ResolvedEdgeStyle {
  /** null = the palette's default link colour (`link()` in palette.ts). */
  color: string | null
  width: number
  /** Folded into the alpha of the painted colour, so it holds in both modes —
   *  for a hex, `rgb()` or `hsl()` colour. A syntax the canvas cannot take
   *  apart (a named colour, `oklch()`) is painted exactly as given. The 3D
   *  renderer fades only the line this way: it paints an arrowhead at three
   *  times that alpha, up to opaque, and particles always opaque. */
  opacity: number
  curvature: number
  particles: number
  arrow: boolean
  /** Dashed line. 2D only. `true` is the canvas's own dash; an array is a
   *  caller-supplied pattern, for a surface that encodes a KIND on the line
   *  and needs more than one of them. */
  dash: boolean | readonly number[]
  /** The link's hover tip in both modes. Also drawn at its midpoint in 2D,
   *  once zoomed in or while an endpoint is hovered. */
  label: string | null
}

/**
 * What `<GraphCanvas>` exposes on a template ref.
 *
 * Published as a named type because the component is GENERIC over its node
 * type, and `InstanceType<typeof GraphCanvas>` does not compile for a generic
 * component — a consumer typing its ref that way gets TS2344. Type the ref
 * `Ref<GraphCanvasHandle | null>` instead.
 *
 * Everything except `zoomToFit` is 2D-only: 3d-force-graph moves a camera and
 * has no zoom level to read or set. `zoomLevel()` returning null is the signal
 * to disable a zoom control rather than fake a dolly.
 */
export interface GraphCanvasHandle {
  /** Frame the whole graph. Works in both modes. */
  zoomToFit: () => void
  /** Current 2D zoom factor, or null when there isn't one (3D). */
  zoomLevel: () => number | null
  /** Multiply the 2D zoom. No-op in 3D. */
  zoomBy: (factor: number, ms?: number) => void
  /** Set an absolute 2D zoom factor. No-op in 3D. */
  zoomTo: (level: number, ms?: number) => void
  /** Pan the 2D viewport to graph coordinates. No-op in 3D. */
  centerAt: (x: number, y: number, ms?: number) => void
}
