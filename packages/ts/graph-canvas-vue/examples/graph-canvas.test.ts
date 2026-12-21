import {
  assignCategorical,
  categorical,
  GraphCanvas,
  ink,
  link,
  neutral,
  recencyColor,
  surface,
} from '@osdlc/graph-canvas-vue'
import type {
  GraphCanvasEdge,
  GraphCanvasHandle,
  GraphCanvasLayout,
  GraphCanvasNode,
  ResolvedEdgeStyle,
  ResolvedNodeStyle,
} from '@osdlc/graph-canvas-vue'
import { expect, test, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'

// jsdom has no canvas or WebGL, so the renderer is replaced by a recorder.
const received: { graphData?: { nodes: unknown[]; links: unknown[] } } = {}
vi.mock('force-graph', () => {
  const api: Record<string, unknown> = new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (prop === '_destructor') return () => {}
        if (prop === 'graphData')
          return (next?: { nodes: unknown[]; links: unknown[] }) => {
            if (!next) return received.graphData
            received.graphData = next
            return api
          }
        if (prop === 'd3Force') return () => ({ strength: () => ({}), distance: () => ({}) })
        return () => api
      },
    },
  )
  return {
    default: function ForceGraph() {
      return api
    },
  }
})

interface Page extends GraphCanvasNode {
  words: number
}

test('draw three notes and a link, then drive the viewport from a ref', async () => {
  // #region basic
  const nodes: Page[] = [
    { id: 'a', path: 'notes/a.md', title: 'A', type: 'note', words: 120 },
    { id: 'b', path: 'notes/b.md', title: 'B', type: 'note', words: 40 },
    { id: 'c', path: '', title: 'C', type: 'ghost', words: 0 },
  ]
  const edges: GraphCanvasEdge[] = [{ source: 'a', target: 'b' }]

  const nodeStyle: ResolvedNodeStyle = {
    color: '#2a78d6',
    size: 4,
    shape: 'circle',
    icon: null,
    label: 'A note',
    labels: 'hover',
    opacity: 1,
    glow: false,
  }
  const edgeStyle: ResolvedEdgeStyle = {
    color: null, // the palette's default link colour
    width: 1,
    opacity: 0.6,
    curvature: 0,
    particles: 0,
    arrow: true,
    dash: false,
    label: null,
  }
  const layout: GraphCanvasLayout = {
    charge: -40,
    linkDistance: 30,
    velocityDecay: 0.4,
    alphaDecay: 0.0228,
    dagMode: 'off',
  }

  const canvas = ref<GraphCanvasHandle | null>(null)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    render: () =>
      h(GraphCanvas, {
        ref: canvas,
        nodes,
        edges,
        nodeStyles: new Map(nodes.map((n) => [n.id, nodeStyle])),
        edgeStyles: new Map(edges.map((e) => [e, edgeStyle])),
        mode: '2d',
        layout,
        hoverHighlight: true,
        background: '#0e1116',
        theme: 'dark',
        focusRequest: null,
        onNodeClick: (node: GraphCanvasNode) => node.title,
      }),
  })
  app.mount(host)
  // #endregion basic
  await nextTick()
  await vi.waitFor(() => expect(received.graphData?.nodes).toHaveLength(3))
  // The handle is the component's exposed methods; 3D has no zoom level.
  expect(typeof canvas.value?.zoomToFit).toBe('function')
  app.unmount()
  host.remove()
})

test('the palette comes from the package root too, for a page that already loads the component', () => {
  // #region root-palette
  const ground = surface('dark')
  const legend = assignCategorical(new Map([['notes', 3]]), 'dark').legend
  // #endregion root-palette
  expect(ground).toBe('#0e1116')
  expect(legend).toEqual([['notes', categorical('dark')[0]]])
  expect(
    new Set([ink('dark'), link('dark'), neutral('dark'), recencyColor(0.5, 'dark')]).size,
  ).toBe(4)
})
