// Mount the components with `createApp`: a graph, a detail panel, an overview and a treemap.
import {
  EntityDetails,
  EntityOverview,
  ModelGraph,
  ModuleTreemap,
} from '@osdlc/system-model-views-vue'
import { defineSystemModelGraph } from '@osdlc/system-model-views-vue/element'
import type { DetailsClient, GraphView, ModuleCell } from '@osdlc/system-model-views'
import { expect, test, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'

// jsdom has no canvas or WebGL, so the renderer is replaced by a stub that counts nodes.
vi.mock('@osdlc/graph-canvas-vue', async (original) => {
  const { defineComponent, h } = await import('vue')
  return {
    ...(await original<typeof import('@osdlc/graph-canvas-vue')>()),
    GraphCanvas: defineComponent({
      props: ['nodes'],
      setup: (props) => () => h('p', `${props.nodes.length} nodes`),
    }),
  }
})

const mountInto = async (component: object, props: Record<string, unknown>) => {
  const el = document.createElement('div')
  createApp(() => h(component, props)).mount(el)
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve))
  return el
}

test('ModelGraph draws a GraphView', async () => {
  const graph: GraphView = {
    focus: 'pkg:npm/a',
    nodes: [
      { id: 'pkg:npm/a', kind: 'package', label: 'a', side: 'focus' },
      { id: 'pkg:npm/b', kind: 'package', label: 'b', side: 'out' },
    ],
    edges: [{ source: 'pkg:npm/a', target: 'pkg:npm/b', rel: 'depends_on' }],
  }
  const el = await mountInto(ModelGraph, { graph, links: { 'pkg:npm/b': '/b/' }, height: 300 })
  expect(el.textContent).toContain('2 nodes')
})

test('ModuleTreemap draws a module tree', async () => {
  const root: ModuleCell = {
    name: 'a',
    path: 'a',
    kind: 'dir',
    logic: 10,
    files: 1,
    children: [
      { name: 'x.ts', path: 'a/x.ts', kind: 'module', logic: 10, files: 1, language: 'TypeScript' },
    ],
  }
  const el = await mountInto(ModuleTreemap, { root, theme: 'dark' })
  expect(el.querySelector('svg')).not.toBeNull()
})

test('EntityDetails and EntityOverview read a DetailsClient', async () => {
  const asked: string[] = []
  const client: DetailsClient = {
    entity: async (id) => (asked.push(id), undefined),
    level: async () => undefined,
  }
  await mountInto(EntityDetails, { client, id: 'pkg:npm/a', theme: 'dark' })
  await mountInto(EntityOverview, { client, id: 'pkg:npm/b', theme: 'dark' })
  expect(asked).toEqual(['pkg:npm/a', 'pkg:npm/b'])
})

test('defineSystemModelGraph defines the custom element once', () => {
  defineSystemModelGraph()
  defineSystemModelGraph()
  expect(customElements.get('system-model-graph')).toBeDefined()
})
