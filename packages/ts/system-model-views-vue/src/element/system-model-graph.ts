/**
 * `<system-model-graph>`: {@link ModelGraph} as a custom element, for a host that is not
 * Vue, such as a static markdown page. It reads the read API's resources from `data`
 * (static shards today, a server later) and draws one of three views:
 *
 *   <system-model-graph data="/system-model-data/" node="pkg:npm/x?repo=…"></system-model-graph>
 *   <system-model-graph data="/system-model-data/" view="repos"></system-model-graph>
 *   <system-model-graph data="/system-model-data/" graph="structure-dev"></system-model-graph>
 *
 * Attributes: `data` (base URL), `node` (focus id, for a neighbourhood), `view`
 * (`neighbourhood`, the default, or `repos`), `graph` (a {@link GraphView} the host wrote
 * as a view, such as a repo's structure), `height` in pixels (480 when it is not a positive
 * number). The colours are dark while `<html>` has `data-theme="dark"`, and light otherwise;
 * where the page sets the renderer's `--d-viz-*` tokens, those decide.
 */
import { defineComponent, defineCustomElement, h, onBeforeUnmount, ref, watch } from 'vue'
import ModelGraph from '../components/ModelGraph.vue'
import '@osdlc/graph-canvas-vue/style.css'
import {
  createShardQuery,
  loadLinks,
  loadView,
  neighbourhoodGraph,
  repoGraph,
  type CrossRepoView,
  type GraphView,
} from '@osdlc/system-model-views'

const pageTheme = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')

/** Pixels from the attribute: `480` or `480px`. */
const pixels = (height: string | undefined) => {
  const n = Number(height?.trim().replace(/px$/i, ''))
  return n > 0 && Number.isFinite(n) ? n : 480
}

const Loader = defineComponent({
  props: {
    data: { type: String, required: true },
    node: String,
    view: String,
    graph: String,
    height: String,
  },
  setup(props) {
    const graph = ref<GraphView>()
    const links = ref<Record<string, string>>({})
    const error = ref('')
    const theme = ref<'light' | 'dark'>(pageTheme())
    const themes = new MutationObserver(() => (theme.value = pageTheme()))
    themes.observe(document.documentElement, { attributeFilter: ['data-theme'] })
    onBeforeUnmount(() => themes.disconnect())
    let seq = 0
    watch(
      () => [props.data, props.node, props.view, props.graph] as const,
      async ([data, node, view, name]) => {
        const mine = ++seq
        try {
          // An empty one is the site's root.
          if (data === undefined) throw new Error('the element needs a data attribute')
          let g: GraphView | undefined
          const l = await loadLinks(data)
          if (name) {
            g = await loadView<GraphView>(data, name)
            if (!g) throw new Error(`no view ${name} in this build`)
          } else if (view === 'repos') {
            const v = await loadView<CrossRepoView>(data, 'cross-repo')
            if (!v) throw new Error('no cross-repo view in this build')
            g = repoGraph(v)
          } else {
            if (!node) throw new Error('a neighbourhood needs a node attribute')
            g = await neighbourhoodGraph(createShardQuery(data), node)
            if (!g) throw new Error(`no node ${node}`)
          }
          if (mine !== seq) return
          links.value = l
          graph.value = g
          error.value = ''
        } catch (e) {
          if (mine !== seq) return
          graph.value = undefined
          error.value = e instanceof Error ? e.message : String(e)
        }
      },
      { immediate: true },
    )
    return () =>
      error.value
        ? h('p', { class: 'sm-graph-error' }, `Graph unavailable: ${error.value}`)
        : graph.value
          ? h(ModelGraph, {
              graph: graph.value,
              links: links.value,
              height: pixels(props.height),
              theme: theme.value,
            })
          : h('p', { class: 'sm-graph-loading' }, 'Loading graph…')
  },
})

/**
 * Defines `<system-model-graph>` once. Importing this module calls it, so a page needs only the
 * script tag. Under Node, where there is no `customElements`, it does nothing.
 *
 * @experimental
 */
export function defineSystemModelGraph(): void {
  if (typeof customElements === 'undefined' || customElements.get('system-model-graph')) return
  // Light DOM: graph-canvas positions its canvas and tooltips against the page.
  customElements.define('system-model-graph', defineCustomElement(Loader, { shadowRoot: false }))
}

defineSystemModelGraph()
