// A component's TSDoc sits on its `export` line here: a single-file component has
// no declaration of its own.

/**
 * Draws a `GraphView` with the graph renderer. Props: `graph`, `links`, `height` and
 * `theme`. Import `@osdlc/graph-canvas-vue/style.css` and `@osdlc/system-model-views-vue/style.css`
 * once.
 *
 * @experimental
 */
export { default as ModelGraph } from './components/ModelGraph.vue'

/**
 * The detail panel for one selected element: the rollup of its level with a treemap of its
 * modules, and for a package its full view too. Props: `client`, `id`, `hrefOf` and
 * `theme`, the colours of the treemap. Emits `select`.
 *
 * @experimental
 */
export { default as EntityDetails } from './components/EntityDetails.vue'

/**
 * The overview page for one element, from a `DetailsClient`. Props: `client`, `id`,
 * `hrefOf` and `theme`, the colours of the treemap. Emits `select`.
 *
 * @experimental
 */
export { default as EntityOverview } from './components/EntityOverview.vue'

/**
 * Draws a `ModuleCell` as a treemap. Props: `root`, `width`, `height` and `theme`. Emits
 * `select` with the id of a clicked package or repo.
 *
 * @experimental
 */
export { default as ModuleTreemap } from './components/ModuleTreemap.vue'
