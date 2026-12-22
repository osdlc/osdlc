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
 * as a view, such as a repo's structure), `height` in pixels.
 */
import { defineComponent, defineCustomElement, h, onMounted, ref } from 'vue'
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
    const theme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
    onMounted(async () => {
      try {
        links.value = await loadLinks(props.data)
        if (props.graph) {
          graph.value = await loadView<GraphView>(props.data, props.graph)
          if (!graph.value) throw new Error(`no view ${props.graph} in this build`)
        } else if (props.view === 'repos') {
          const v = await loadView<CrossRepoView>(props.data, 'cross-repo')
          if (!v) throw new Error('no cross-repo view in this build')
          graph.value = repoGraph(v)
        } else {
          if (!props.node) throw new Error('a neighbourhood needs a node attribute')
          graph.value = await neighbourhoodGraph(createShardQuery(props.data), props.node)
          if (!graph.value) throw new Error(`no node ${props.node}`)
        }
      } catch (e) {
        error.value = e instanceof Error ? e.message : String(e)
      }
    })
    return () =>
      error.value
        ? h('p', { class: 'sm-graph-error' }, `Graph unavailable: ${error.value}`)
        : graph.value
          ? h(ModelGraph, {
              graph: graph.value,
              links: links.value,
              height: Number(props.height ?? 480),
              theme,
            })
          : h('p', { class: 'sm-graph-loading' }, 'Loading graph…')
  },
})

// Light DOM: graph-canvas positions its canvas and tooltips against the page.
/**
 * Defines `<system-model-graph>` once. Importing this module calls it, so a page needs only the
 * script tag. Under Node, where there is no `customElements`, it does nothing.
 *
 * @experimental
 */
export function defineSystemModelGraph(): void {
  if (typeof customElements === 'undefined' || customElements.get('system-model-graph')) return
  customElements.define('system-model-graph', defineCustomElement(Loader, { shadowRoot: false }))
}

defineSystemModelGraph()
