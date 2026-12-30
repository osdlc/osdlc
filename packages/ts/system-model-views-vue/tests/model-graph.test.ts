// The host's own kinds, the `open` listener, and the list that stands in for the canvas.
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import type { ResolvedNodeStyle } from '@osdlc/graph-canvas-vue'
import type { GraphView } from '@osdlc/system-model-views'
import { ModelGraph } from '../src/index.ts'

const Canvas = vi.hoisted(() => ({ name: 'CanvasStub' }))
const zoomToFit = vi.hoisted(() => vi.fn())
vi.mock('@osdlc/graph-canvas-vue', async (original) => ({
  ...(await original<typeof import('@osdlc/graph-canvas-vue')>()),
  GraphCanvas: defineComponent({
    ...Canvas,
    props: ['nodes', 'nodeStyles', 'layout'],
    methods: { zoomToFit, zoomLevel: () => 1 },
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
    canvas,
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

  it('draws a host kind named `repo` or `more` as any other', () => {
    const kinds = ['repo', 'more', 'note']
    const { w, styles } = draw({
      graph: { nodes: kinds.map((k) => node(k, k)), edges: [] },
      kindSlots: { repo: 0, more: 1, note: 2 },
      onOpen: vi.fn(),
    })
    expect(kinds.map((k) => styles.get(k)!.shape)).toEqual(['circle', 'square', 'triangle'])
    expect(new Set(kinds.map((k) => styles.get(k)!.size)).size).toBe(1)
    expect(w.findAll('.sm-graph-list button')).toHaveLength(3)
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

it('offers to open only the nodes the host can open', () => {
  const onOpen = vi.fn()
  const { w, click } = draw({ onOpen, canOpen: (id) => id === 'a' })
  click('b')
  expect(onOpen).not.toHaveBeenCalled()
  expect(w.findAll('.sm-graph-list button').map((b) => b.text())).toEqual(['the a'])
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

describe('captions', () => {
  it('draws the caption, and keeps the whole label in the tip and the list', () => {
    const { w, canvas, styles } = draw({ captions: { a: 'A' } })
    expect([styles.get('a')!.label, styles.get('b')!.label]).toEqual(['A', 'the b · task'])
    expect(canvas.props('nodes').map((n: { path: string }) => n.path)).toEqual([
      'the a · decision',
      'b',
      'm',
    ])
    expect(w.get('.sm-graph-list').text()).toContain('the a')
  })
})

describe('layout', () => {
  const link = (source: string, target: string) => ({ source, target, rel: 'related' })
  const dagMode = (edges: GraphView['edges']) =>
    draw({ graph: { ...graph, edges } }).canvas.props('layout').dagMode

  it('draws a neighbourhood in layers, unless its links go round', () => {
    expect(dagMode([link('b', 'a'), link('m', 'b')])).toBe('lr')
    expect(dagMode([link('b', 'a'), link('a', 'm'), link('m', 'b')])).toBe('off')
  })

  it('labels the most linked nodes of a crowded graph and draws them larger', () => {
    const nodes = Array.from({ length: 40 }, (_, i) => node(`n${i}`, 'task'))
    const { styles } = draw({
      graph: { nodes, edges: nodes.slice(0, 39).map((n) => link(n.id, 'n39')) },
    })
    expect(styles.get('n39')).toMatchObject({ labels: 'always' })
    expect(styles.get('n39')!.size).toBeGreaterThan(styles.get('n0')!.size)
    expect([...styles.values()].filter((s) => s.labels === 'always')).toHaveLength(12)
  })

  it('stops framing the graph once a person moves or zooms it', async () => {
    vi.useFakeTimers()
    zoomToFit.mockClear()
    const { w } = draw()
    vi.advanceTimersByTime(1000)
    await w.get('.sm-graph-canvas').trigger('wheel')
    vi.advanceTimersByTime(9000)
    expect(zoomToFit).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })
  it('keeps the view of a person for the same nodes, and frames other ones', async () => {
    vi.useFakeTimers()
    zoomToFit.mockClear()
    const { w } = draw()
    await w.get('.sm-graph-canvas').trigger('wheel')
    await w.setProps({ graph: { ...graph, nodes: [...graph.nodes].reverse(), edges: [] } })
    vi.advanceTimersByTime(9000)
    expect(zoomToFit).not.toHaveBeenCalled()
    await w.setProps({ graph: { ...graph, nodes: [...graph.nodes, node('n', 'note')] } })
    vi.advanceTimersByTime(9000)
    expect(zoomToFit).toHaveBeenCalledTimes(3)
    vi.useRealTimers()
  })
})
