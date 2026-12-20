// A component's TSDoc sits on its `export` line here: a single-file component has
// no declaration of its own. Everything else is documented where it is declared.

/**
 * A force-directed graph, drawn in 2D (canvas) or 3D (three.js) from
 * pre-resolved node and edge styles. Generic over the node type. Props:
 * `nodes`, `edges`, `nodeStyles`, `edgeStyles`, `mode`, `layout`,
 * `hoverHighlight`, `background`, `theme` and `focusRequest`. Emits
 * `nodeClick`, `nodeDblclick`, `nodeHover`, `backgroundClick` and `dagError`.
 * Exposes the `GraphCanvasHandle` methods. Import `@osdlc/graph-canvas-vue/style.css`
 * once.
 */
export { default as GraphCanvas } from './GraphCanvas.vue'
export type {
  GraphCanvasEdge,
  GraphCanvasHandle,
  GraphCanvasLayout,
  GraphCanvasNode,
  ResolvedEdgeStyle,
  ResolvedNodeStyle,
} from './types.ts'
export {
  assignCategorical,
  categorical,
  ink,
  link,
  neutral,
  recencyColor,
  surface,
  type CategoricalAssignment,
  type Mode,
} from './palette.ts'
