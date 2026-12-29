// The host's own kinds, the `open` listener, and the list that stands in for the canvas.
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import type { ResolvedNodeStyle } from '@osdlc/graph-canvas-vue'
import type { GraphView } from '@osdlc/system-model-views'
import { ModelGraph } from '../src/index.ts'

const Canvas = vi.hoisted(() => ({ name: 'CanvasStub' }))
vi.mock('@osdlc/graph-canvas-vue', async (original) => ({
  ...(await original<typeof import('@osdlc/graph-canvas-vue')>()),
  GraphCanvas: defineComponent({
    ...Canvas,
    props: ['nodes', 'nodeStyles'],
    emits: ['nodeClick', 'nodeHover'],
    setup: () => () => h('div'),
  }),
}))

const node = (id: string, kind: string) => ({ id, kind, label: `the ${id}`, side: 'out' as const })
const graph: GraphView = {
  focus: 'b',
  nodes: [node('a', 'decision'), node('b', 'task'), node('m', 'more')],
  edges: [{ source: 'b', target: 'a', rel: 'related', crossRepo: true }],
}
type Props = InstanceType<typeof ModelGraph>['$props']
const draw = (props: Partial<Props> = {}) => {
  const w = mount(ModelGraph, { props: { graph, ...props } })
  const canvas = w.findComponent(Canvas)
  return {
    w,
    styles: canvas.props('nodeStyles') as Map<string, ResolvedNodeStyle>,
    click: (id: string) =>
      canvas.vm.$emit(
        'nodeClick',
        graph.nodes.find((n) => n.id === id),
      ),
  }
}

describe('kindSlots', () => {
  it('gives 40 slots 40 different looks', () => {
    const kinds = Array.from({ length: 40 }, (_, i) => `kind-${i}`)
    const { styles } = draw({
      graph: { nodes: kinds.map((k) => node(k, k)), edges: [] },
      kindSlots: Object.fromEntries(kinds.map((k, i) => [k, i])),
    })
    expect(new Set([...styles.values()].map((s) => `${s.color} ${s.shape}`)).size).toBe(40)
  })

  it('lists its kinds in the legend, by slot, with their shapes', () => {
    const { w } = draw({ kindSlots: { decision: 9, task: 2 } })
    const legend = w.findAll('.sm-graph-legend span').slice(0, 2)
    expect(legend.map((s) => [s.text(), s.get('i').classes()])).toEqual([
      ['task', ['triangle']],
      ['decision', ['star']],
    ])
  })

  it('leaves the built-in kinds as they were', () => {
    const kinds = ['package', 'library', 'tool', 'capability', 'repo', 'task', 'other']
    const { styles } = draw({ graph: { nodes: kinds.map((k) => node(k, k)), edges: [] } })
    expect(kinds.map((k) => styles.get(k)!.shape)).toEqual([
      'circle',
      'diamond',
      'square',
      'circle',
      'circle',
      'circle',
      'circle',
    ])
  })
})

describe('open', () => {
  it('calls the listener for a clicked node, before its link, and never for "+N more"', () => {
    const onOpen = vi.fn()
    const location = { href: '' }
    vi.stubGlobal('window', { location })
    const { click } = draw({ onOpen, links: { a: '/a/' } })
    click('a')
    click('m')
    vi.unstubAllGlobals()
    expect(onOpen.mock.calls).toEqual([['a']])
    expect(location.href).toBe('')
  })
})

describe('without the canvas', () => {
  it('names the drawing by its size', () => {
    const { w } = draw()
    expect(w.get('[role=img]').attributes('aria-label')).toBe('Graph of 3 nodes and 1 link')
  })

  it('lists every node, the focus first, each with a button that opens it', async () => {
    const onOpen = vi.fn()
    const { w } = draw({ onOpen })
    const rows = w.findAll('.sm-graph-list li')
    expect(rows.map((r) => r.text())).toEqual(['the btask', 'the adecision', 'the m'])
    expect(rows.map((r) => r.find('button').exists())).toEqual([true, true, false])
    await rows[1]!.get('button').trigger('click')
    expect(onOpen.mock.calls).toEqual([['a']])
  })

  it('links a node that has a link, and offers nothing for one that has none', () => {
    const { w } = draw({ links: { a: '/a/' } })
    expect(w.findAll('.sm-graph-list a').map((a) => a.attributes('href'))).toEqual(['/a/'])
    expect(w.find('.sm-graph-list button').exists()).toBe(false)
  })
})

it('names an edge that crosses as the host does', () => {
  expect(draw().w.get('.sm-graph-legend').text()).toContain('crosses repos')
  expect(draw({ crossLabel: 'crosses projects' }).w.get('.sm-graph-legend').text()).toContain(
    'crosses projects',
  )
})
