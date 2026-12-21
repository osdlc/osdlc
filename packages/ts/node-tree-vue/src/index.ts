/**
 * @osdlc/node-tree-vue — a lazily-expanding tree over an opaque, paged node
 * source, plus the scoped fan-out its root level rides. The transport is
 * injected — the package knows no host. `README.md` describes the main exports.
 */
export {
  defineNodeSource,
  useNodeTree,
  type NodeAddress,
  type NodeCount,
  type NodeListContext,
  type NodePage,
  type NodeSource,
  type TreeNode,
  type TreeRow,
  type TreeRowRole,
  type UseNodeTree,
  type UseNodeTreeOptions,
} from './useNodeTree.ts'
export {
  defineScopedCommand,
  resolveFanOutStrategy,
  scopeSignature,
  setFanOutPolicy,
  useScopedRead,
  type FanOutPolicy,
  type FanOutStrategy,
  type ScopedCommand,
  type ScopedReadAllContext,
  type ScopedReadContext,
  type ScopedReadFailure,
  type ScopedReadResult,
  type ScopedRow,
  type ScopeTarget,
  type UseScopedRead,
  type UseScopedReadOptions,
} from './useScopedRead.ts'
export { useMarkerRollup, type MarkerRollup, type MarkerRollupOptions } from './useMarkerRollup.ts'
export { nextMarked, previousMarked, reveal, type RevealPane, type RevealTarget } from './reveal.ts'
export {
  compareKindThenLabel,
  defineStaticSource,
  entriesFromPaths,
  entriesFromTree,
  parentOfPath,
  type NestedNode,
  type StaticEntry,
  type StaticSource,
  type StaticSourceOptions,
} from './defineStaticSource.ts'
/**
 * The pane: draws the rows `useNodeTree` produces, with layout, indentation,
 * disclosure, selection and roving-tabindex keyboard navigation. It is
 * controlled: rows and selection come in as props and every gesture leaves as
 * an event.
 */
export { default as NodeTreePane } from './NodeTreePane.vue'
/**
 * A marker for the `row-meta` slot: a dot for a row's own marker, a ring and a
 * count for a folder's roll-up.
 *
 * @experimental
 */
export { default as NodeTreeMarker } from './NodeTreeMarker.vue'
