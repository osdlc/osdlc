import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type App, createApp, h, nextTick, shallowReactive } from 'vue'
import GraphCanvas from '../src/GraphCanvas.vue'
import type {
  GraphCanvasEdge,
  GraphCanvasNode,
  ResolvedEdgeStyle,
  ResolvedNodeStyle,
} from '../src/types.ts'

/**
 * The component's renderer seam, pinned on a real (jsdom) mount.
 *
 * Both force-graph modules are replaced by a chainable recorder, so every
 * accessor the component hands the renderer — `linkColor`, `nodeCanvasObject`,
 * `onNodeClick`, … — is callable here with the exact arguments the real
 * renderer would pass. That is what makes painting and hover state testable
 * without a canvas or a GPU.
 *
 * A module factory can also be HELD open, which is how the in-flight-import
 * races get a deterministic resolution order: a run whose chunk lands last is
 * the one the component must recognise as superseded. The factories are
 * re-registered per test (`vi.doMock`) so a hold is armed and spent inside one
 * test and no test depends on another having run first.
 */

function deferred() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

type Hold = ReturnType<typeof deferred> | null

/** Per-test holds on each renderer chunk, keyed by what it loads. */
const holds: { fg2d: Hold; fg3d: Hold; bloom: Hold } = { fg2d: null, fg3d: null, bloom: null }

/**
 * How many times each chunk's factory has finished. A test that releases a
 * hold waits on this: a factory still running when the next test re-registers
 * its mock can hand that test the REAL module.
 */
const landed = { fg2d: 0, fg3d: 0, bloom: 0 }

interface Instance {
  kind: '2d' | '3d'
  el: HTMLElement
  calls: Map<string, any>
  /** How many times each setter was called: re-setting an accessor is how a
   *  host asks three-forcegraph to re-digest it. */
  sets: Map<string, number>
  /** Post-processing passes added to THIS instance's composer (3D only). */
  passes: unknown[]
  /** How often the simulation was started again without reheating it (3D only). */
  restarts: number
}

const instances: Instance[] = []
const live = () => instances[instances.length - 1]!

function makeInstance(kind: '2d' | '3d', el: HTMLElement): any {
  const rec: Instance = { kind, el, calls: new Map(), sets: new Map(), passes: [], restarts: 0 }
  let data: { nodes: any[]; links: any[] } = { nodes: [], links: [] }
  const composer = { addPass: (pass: unknown) => rec.passes.push(pass) }
  const force = { strength: () => force, distance: () => force }
  const api: any = new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop !== 'string') return undefined
        // 2D force-graph has no composer: the component's own capability check
        // only means something if the fake tells the same truth.
        if (prop === 'postProcessingComposer') return kind === '3d' ? () => composer : undefined
        if (prop === '_destructor') return () => {}
        // The scene holds lights as well as the graph object. 2D has none.
        if (prop === 'scene') {
          if (kind === '2d') return undefined
          return () => ({ children: [{}, { resetCountdown: () => rec.restarts++ }] })
        }
        // What three-forcegraph does since 1.44.2, so 3D must not rely on it.
        if (prop === 'd3ReheatSimulation' && kind === '3d') {
          return () => {
            throw new TypeError('state.resetCountdown is not a function')
          }
        }
        if (prop === 'graphData') {
          return (next?: any) => {
            if (next === undefined) return data
            data = next
            rec.calls.set('graphData', next)
            return api
          }
        }
        if (prop === 'd3Force') return () => force
        return (...args: any[]) => {
          rec.calls.set(prop, args.length > 1 ? args : args[0])
          rec.sets.set(prop, (rec.sets.get(prop) ?? 0) + 1)
          return api
        }
      },
    },
  )
  instances.push(rec)
  return api
}

beforeEach(() => {
  holds.fg2d = null
  holds.fg3d = null
  holds.bloom = null
  landed.fg2d = 0
  landed.fg3d = 0
  landed.bloom = 0
  vi.doMock('force-graph', async () => {
    if (holds.fg2d) await holds.fg2d.promise
    landed.fg2d++
    return {
      default: function ForceGraph(el: HTMLElement) {
        return makeInstance('2d', el)
      },
    }
  })
  vi.doMock('3d-force-graph', async () => {
    if (holds.fg3d) await holds.fg3d.promise
    landed.fg3d++
    return {
      default: function ForceGraph3D(el: HTMLElement) {
        return makeInstance('3d', el)
      },
    }
  })
  vi.doMock('three/addons/postprocessing/UnrealBloomPass.js', async () => {
    if (holds.bloom) await holds.bloom.promise
    landed.bloom++
    return {
      UnrealBloomPass: function UnrealBloomPass() {
        return { pass: true }
      },
    }
  })
})

;(globalThis as any).ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
}
// The palette rasterises tokens through a 1x1 canvas; jsdom has no 2D context,
// and saying so plainly keeps every colour on the validated literal fallback.
HTMLCanvasElement.prototype.getContext = (() => null) as any

const nodeStyle = (label: string): ResolvedNodeStyle => ({
  color: '#2a78d6',
  size: 4,
  shape: 'circle',
  icon: null,
  label,
  labels: 'never',
  opacity: 1,
  glow: false,
})

const edgeStyle = (): ResolvedEdgeStyle => ({
  color: '#ff0000',
  width: 1,
  opacity: 1,
  curvature: 0,
  particles: 0,
  arrow: false,
  dash: false,
  label: null,
})

let mounted: { app: App; host: HTMLElement } | null = null

/** Three nodes, one a-b edge: `b` is a's neighbour and `c` is not. */
function mount(over: Record<string, unknown> = {}, onError?: (error: unknown) => void) {
  const nodes: GraphCanvasNode[] = [
    { id: 'a', path: 'a.md', title: 'A', type: 'note' },
    { id: 'b', path: 'b.md', title: 'B', type: 'note' },
    { id: 'c', path: 'c.md', title: 'C', type: 'note' },
  ]
  const edges: GraphCanvasEdge[] = [{ source: 'a', target: 'b' }]
  const state = shallowReactive<Record<string, any>>({
    nodes,
    edges,
    nodeStyles: new Map(nodes.map((n) => [n.id, nodeStyle(n.title)])),
    edgeStyles: new Map<object, ResolvedEdgeStyle>([[edges[0]!, edgeStyle()]]),
    mode: '2d',
    layout: { charge: -80, linkDistance: 40, velocityDecay: 0.3, alphaDecay: 0.02, dagMode: 'off' },
    hoverHighlight: true,
    background: '#0e1116',
    theme: 'dark',
    focusRequest: null,
    ...over,
  })
  const events: [string, ...any[]][] = []
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    render: () =>
      h(GraphCanvas as any, {
        nodes: state.nodes,
        edges: state.edges,
        nodeStyles: state.nodeStyles,
        edgeStyles: state.edgeStyles,
        mode: state.mode,
        layout: state.layout,
        hoverHighlight: state.hoverHighlight,
        background: state.background,
        theme: state.theme,
        focusRequest: state.focusRequest,
        onNodeClick: (n: any, e: any) => events.push(['nodeClick', n, e]),
        onNodeDblclick: (n: any, e: any) => events.push(['nodeDblclick', n, e]),
        onNodeHover: (n: any) => events.push(['nodeHover', n]),
        onBackgroundClick: () => events.push(['backgroundClick']),
        onDagError: (ids: string[]) => events.push(['dagError', ids]),
      }),
  })
  if (onError) app.config.errorHandler = onError
  app.mount(host)
  mounted = { app, host }
  return {
    state,
    events,
    host,
    container: () => host.querySelector('.graph-canvas') as HTMLElement,
    unmount: () => {
      app.unmount()
      host.remove()
      mounted = null
    },
  }
}

/** Drain Vue's scheduler and the microtask queue the dynamic imports ride. */
async function flush(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    // A macrotask hop, not just a microtask drain: a mocked dynamic import
    // settles a tick behind the promise queue.
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()
  }
}

/**
 * Poll until `probe` returns something truthy, and return it. A bounded
 * ceiling throws naming what never arrived, so a slow lazy import fails as
 * that rather than as a confusing assertion further down.
 */
async function waitFor<T>(what: string, probe: () => T | null | undefined | false): Promise<T> {
  const until = Date.now() + 2000
  for (;;) {
    const value = probe()
    if (value) return value
    if (Date.now() > until) throw new Error(`never arrived: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
    await nextTick()
  }
}

/** The live instance once it is `kind` and has been handed its graph data. */
const ready = (kind: '2d' | '3d') =>
  waitFor(`a ${kind} renderer with graph data`, () => {
    const inst = instances.at(-1)
    return inst?.kind === kind && inst.calls.has('graphData') ? inst : null
  })

/** Moves the clock past the time new graph data takes to reach the simulation. */
function settle() {
  const now = Date.now() + 5000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
}

/** A canvas context that records what was painted, not how it looked. */
function fakeCtx() {
  const fills: number[] = []
  const texts: string[] = []
  const textColors: string[] = []
  const ctx: any = {
    globalAlpha: 1,
    shadowColor: '',
    shadowBlur: 0,
    lineWidth: 0,
    strokeStyle: '',
    fillStyle: '',
    font: '',
    textAlign: '',
    textBaseline: '',
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    arc() {},
    setLineDash() {},
    stroke() {},
    fill() {
      fills.push(ctx.globalAlpha)
    },
    fillText(text: string) {
      texts.push(text)
      textColors.push(ctx.fillStyle)
    },
    strokeText() {},
    measureText: () => ({ width: 8 }),
  }
  return { ctx: ctx as CanvasRenderingContext2D, fills, texts, textColors }
}

/** The alpha a node's body is filled at — 0.12 is the dimmed-out value. */
function fillAlpha(paint: any, node: unknown): number {
  const { ctx, fills } = fakeCtx()
  paint(node, ctx, 1)
  return fills[0]!
}

afterEach(() => {
  // Let go of anything still held, so a failed assertion cannot strand a
  // pending import in the next test.
  holds.fg2d?.release()
  holds.fg3d?.release()
  holds.bloom?.release()
  vi.useRealTimers()
  vi.restoreAllMocks()
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
  instances.length = 0
})

describe('in-flight renderer imports', () => {
  it('builds no renderer for a component that unmounted while the chunk was loading', async () => {
    holds.fg2d = deferred()
    const view = mount()
    await flush()
    // The hold keeps the import open: nothing has been constructed yet.
    expect(instances).toHaveLength(0)

    view.unmount()
    holds.fg2d.release()
    await waitFor('the held 2D chunk to land', () => landed.fg2d > 0)
    await flush()

    // The run has to notice it no longer owns anything. Building here both
    // throws (the container ref is null) and leaks a renderer nobody destroys.
    expect(instances).toHaveLength(0)
  })

  it('lets the run that finished last win, not the one that resolved last', async () => {
    holds.fg3d = deferred()
    const view = mount({ mode: '2d' })
    await waitFor('the first 2D renderer', () => instances.length === 1)
    expect(instances).toHaveLength(1)

    view.state.mode = '3d' // run A — blocked on the held 3d chunk
    await flush()
    view.state.mode = '2d' // run B — force-graph is cached, so it finishes
    await waitFor('run B’s 2D renderer', () => instances.length === 2 && live().kind === '2d')
    expect(live().kind).toBe('2d')
    const winner = live()

    holds.fg3d.release() // run A's chunk finally lands
    await waitFor('the held 3D chunk to land', () => landed.fg3d > 0)
    await flush()

    expect(instances.filter((i) => i.kind === '3d')).toHaveLength(0)
    expect(live()).toBe(winner)
    expect(view.container().children).toHaveLength(1)
    expect(view.container().children[0]).toBe(winner.el)
  })

  it('does not let a stale bloom import stack a pass on a newer 3D renderer', async () => {
    holds.bloom = deferred()
    const view = mount({ mode: '3d' })
    await ready('3d')
    // The first 3D instance starts the bloom import; the hold keeps it open.
    view.state.mode = '2d'
    await ready('2d')
    view.state.mode = '3d'
    await ready('3d')
    const current = live()
    expect(current.kind).toBe('3d')

    holds.bloom.release()
    await waitFor('the bloom pass on the live renderer', () => current.passes.length > 0)
    await flush() // and nothing more than that one

    // Both continuations run. Only the one whose instance is still live may
    // attach — the other would double the bloom on the current renderer.
    expect(current.passes).toHaveLength(1)
    expect(instances.reduce((n, i) => n + i.passes.length, 0)).toBe(1)
  })
})

describe('painting and events', () => {
  it('carries an edge style opacity into the colour the renderer paints', async () => {
    mount()
    await ready('2d')
    const linkColor = live().calls.get('linkColor')
    const link = live().calls.get('graphData').links[0]

    expect(linkColor(link)).toBe('#ff0000') // fully opaque: untouched

    link.style = { ...link.style, opacity: 0.5 }
    expect(linkColor(link)).toBe('rgba(255,0,0,0.500)')

    // A style naming no colour falls back to the theme's link colour, which is
    // itself an rgba() — the two alphas compose rather than one replacing it.
    link.style = { ...link.style, color: null, opacity: 0.5 }
    expect(linkColor(link)).toBe('rgba(150,165,185,0.450)')
  })

  it('composes the opacity onto every colour syntax it claims to rewrite', async () => {
    mount()
    await ready('2d')
    const linkColor = live().calls.get('linkColor')
    const link = live().calls.get('graphData').links[0]
    const paint = (color: string | null, opacity: number) => {
      link.style = { ...link.style, color, opacity }
      return linkColor(link)
    }

    // Percentage alpha is CSS-legal in the modern slash syntax. Reading it as
    // a bare number drops the colour's own alpha instead of composing with it.
    expect(paint('rgb(255 0 0 / 50%)', 0.5)).toBe('rgba(255,0,0,0.250)')
    expect(paint('hsl(120 50% 50%)', 0.5)).toBe('hsla(120,50%,50%,0.500)')
    expect(paint('hsla(120, 50%, 50%, 0.4)', 0.5)).toBe('hsla(120,50%,50%,0.200)')
    // Nothing this cannot take apart may be rewritten: a colour whose alpha is
    // unreadable must keep it rather than have it silently replaced.
    expect(paint('oklch(0.7 0.1 200)', 0.5)).toBe('oklch(0.7 0.1 200)')
    expect(paint('red', 0.5)).toBe('red')
    expect(paint('rgb(255 0 0 / var(--a))', 0.5)).toBe('rgb(255 0 0 / var(--a))')
  })

  it('writes the space syntax’s own channel forms as the comma syntax takes them', async () => {
    mount()
    await ready('2d')
    const linkColor = live().calls.get('linkColor')
    const link = live().calls.get('graphData').links[0]
    const paint = (color: string) => {
      link.style = { ...link.style, color, opacity: 0.5 }
      return linkColor(link)
    }

    // `hsla(120,50,50,0.5)` is not a colour: the comma syntax wants
    // percentages there, and a canvas ignores a colour it cannot read.
    expect(paint('hsl(120 50 50)')).toBe('hsla(120,50%,50%,0.500)')
    expect(paint('hsl(0.5turn 50% 50%)')).toBe('hsla(180,50%,50%,0.500)')
    expect(paint('hsl(-90deg 50% 50%)')).toBe('hsla(270,50%,50%,0.500)')
    expect(paint('hsl(100grad 1e-7% 50%)')).toBe('hsla(90,0%,50%,0.500)')
    expect(paint('hsl(none 0% 50%)')).toBe('hsla(0,0%,50%,0.500)')
    expect(paint('rgb(none 128 255)')).toBe('rgba(0,128,255,0.500)')
    expect(paint('rgb(100% 0 50%)')).toBe('rgba(255,0,127.5,0.500)')
    // A channel that is not a plain value leaves the whole colour alone.
    expect(paint('rgb(r 0 0)')).toBe('rgb(r 0 0)')
    expect(paint('rgb(0x10 0 0)')).toBe('rgb(0x10 0 0)')
  })

  it('draws no node or link that has no style, instead of throwing on it', async () => {
    const edges: GraphCanvasEdge[] = [
      { source: 'a', target: 'b' },
      { source: 'a', target: 'b' }, // no style of its own
      { source: 'b', target: 'c' }, // styled, but `c` is not
    ]
    for (const mode of ['2d', '3d'] as const) {
      const view = mount({
        mode,
        edges,
        nodeStyles: new Map(['a', 'b'].map((id) => [id, nodeStyle(id)])),
        edgeStyles: new Map<object, ResolvedEdgeStyle>([
          [edges[0]!, edgeStyle()],
          [edges[2]!, edgeStyle()],
        ]),
      })
      const inst = await ready(mode)
      const { nodes, links } = inst.calls.get('graphData')

      // Once it has digested the data, neither renderer calls another accessor
      // for what these answer false on…
      expect(nodes.map(inst.calls.get('nodeVisibility'))).toEqual([true, true, false])
      expect(links.map(inst.calls.get('linkVisibility'))).toEqual([true, false, false])
      // …but one that has just lost its style can still be asked for its hover
      // tip, and in 3D for the line and arrow it had…
      expect(inst.calls.get('nodeLabel')(nodes[2])).toContain('C')
      expect(inst.calls.get('linkLabel')(links[1])).toBe('')
      for (const accessor of ['linkDirectionalArrowLength', 'linkWidth', 'linkCurvature']) {
        expect(inst.calls.get(accessor)(links[1])).toBe(0)
      }
      if (mode === '3d') expect(inst.calls.get('nodeVal')(nodes[2])).toBeGreaterThan(0)
      // …and the 2D particle count, which it takes for every link.
      inst.calls.get('onNodeHover')(nodes[0])
      expect(links.map(inst.calls.get('linkDirectionalParticles'))).toEqual([2, 0, 0])
      view.unmount()
    }
  })

  it('does not count a node as a neighbour over an edge that is not drawn', async () => {
    const edges: GraphCanvasEdge[] = [
      { source: 'a', target: 'b' },
      { source: 'a', target: 'c' }, // no style
    ]
    mount({
      edges,
      edgeStyles: new Map<object, ResolvedEdgeStyle>([[edges[0]!, edgeStyle()]]),
    })
    const inst = await ready('2d')
    const { nodes } = inst.calls.get('graphData')
    inst.calls.get('onNodeHover')(nodes[0])
    expect(nodes.map((n: any) => fillAlpha(inst.calls.get('nodeCanvasObject'), n))).toEqual([
      1, 1, 0.12,
    ])
  })

  it('paints a node’s icon in the label ink, not in the colour of the body under it', async () => {
    // A see-through background must not make the icon see-through.
    mount({ background: 'transparent' })
    const inst = await ready('2d')
    const node = inst.calls.get('graphData').nodes[0]
    const iconColor = (style: Partial<ResolvedNodeStyle>) => {
      node.style = { ...nodeStyle('A'), icon: '★', ...style }
      const { ctx, texts, textColors } = fakeCtx()
      inst.calls.get('nodeCanvasObject')(node, ctx, 1)
      expect(texts).toEqual(['★'])
      return textColors[0]
    }

    expect(iconColor({ shape: 'circle' })).toBe('#d6dde8')
    expect(iconColor({ shape: 'ring' })).toBe('#d6dde8')
  })

  it('leaves the 3D renderer’s global link opacity out of the per-edge alpha', async () => {
    mount({ mode: '3d' })
    await ready('3d')
    // three-forcegraph paints a link at `linkOpacity * colorAlpha(color)`. The
    // per-edge opacity already rides in that alpha, so anything below 1 here
    // dims every edge a second time.
    expect(live().calls.get('linkOpacity')).toBe(1)
  })

  it('renders an edge style label on the canvas and in the link tooltip', async () => {
    mount()
    await ready('2d')
    const inst = live()
    const nodes = inst.calls.get('graphData').nodes
    const link = inst.calls.get('graphData').links[0]
    // force-graph swaps the endpoint ids for the node objects once it binds.
    Object.assign(nodes[0], { x: 0, y: 0 })
    Object.assign(nodes[1], { x: 10, y: 0 })
    link.source = nodes[0]
    link.target = nodes[1]
    link.style = { ...link.style, label: '7' }

    expect(inst.calls.get('linkLabel')(link)).toContain('7')
    expect(inst.calls.get('linkCanvasObjectMode')(link)).toBe('after')
    const { ctx, texts } = fakeCtx()
    inst.calls.get('linkCanvasObject')(link, ctx, 3)
    expect(texts).toContain('7')
  })

  it('holds edge labels back until the view is zoomed in, as node labels are', async () => {
    mount()
    await ready('2d')
    const inst = live()
    const nodes = inst.calls.get('graphData').nodes
    const link = inst.calls.get('graphData').links[0]
    Object.assign(nodes[0], { x: 0, y: 0 })
    Object.assign(nodes[1], { x: 10, y: 0 })
    link.source = nodes[0]
    link.target = nodes[1]
    link.style = { ...link.style, label: '7' }

    // Zoomed out, a number over every roll-up edge is noise on top of noise.
    const wide = fakeCtx()
    inst.calls.get('linkCanvasObject')(link, wide.ctx, 1)
    expect(wide.texts).toHaveLength(0)

    // Hovering an endpoint asks for that edge specifically, so it labels up.
    inst.calls.get('onNodeHover')(nodes[0])
    const hovered = fakeCtx()
    inst.calls.get('linkCanvasObject')(link, hovered.ctx, 1)
    expect(hovered.texts).toContain('7')
  })

  it('emits one single click per node when two nodes are clicked in quick succession', async () => {
    const view = mount()
    await ready('2d')
    const nodes = live().calls.get('graphData').nodes
    const onNodeClick = live().calls.get('onNodeClick')
    const event = new MouseEvent('click')

    vi.useFakeTimers()
    onNodeClick(nodes[0], event)
    vi.advanceTimersByTime(150)
    onNodeClick(nodes[1], event)
    vi.advanceTimersByTime(400)

    expect(view.events.filter((e) => e[0] === 'nodeDblclick')).toHaveLength(0)
    expect(view.events.filter((e) => e[0] === 'nodeClick').map((e) => e[1].id)).toEqual(['a', 'b'])
  })

  it('still pairs two quick clicks on the SAME node into a double click', async () => {
    const view = mount()
    await ready('2d')
    const nodes = live().calls.get('graphData').nodes
    const onNodeClick = live().calls.get('onNodeClick')
    const event = new MouseEvent('click')

    vi.useFakeTimers()
    onNodeClick(nodes[0], event)
    vi.advanceTimersByTime(150)
    onNodeClick(nodes[0], event)
    vi.advanceTimersByTime(400)

    expect(view.events.filter((e) => e[0] === 'nodeClick')).toHaveLength(0)
    expect(view.events.filter((e) => e[0] === 'nodeDblclick').map((e) => e[1].id)).toEqual(['a'])
  })

  it('highlights the hovered node when hover-highlight is switched on mid-hover', async () => {
    const view = mount({ hoverHighlight: false })
    await ready('2d')
    const inst = live()
    const nodes = inst.calls.get('graphData').nodes
    inst.calls.get('onNodeHover')(nodes[0])

    view.state.hoverHighlight = true
    await flush()

    const paint = inst.calls.get('nodeCanvasObject')
    expect(fillAlpha(paint, nodes[0])).toBe(1) // the hovered node
    expect(fillAlpha(paint, nodes[1])).toBe(1) // its neighbour
    expect(fillAlpha(paint, nodes[2])).toBe(0.12) // everything else
  })

  it('keeps the hovered node’s links thickened across a data update', async () => {
    const view = mount()
    await ready('2d')
    const inst = live()
    inst.calls.get('onNodeHover')(inst.calls.get('graphData').nodes[0])
    const linkWidth = inst.calls.get('linkWidth')
    expect(linkWidth(inst.calls.get('graphData').links[0])).toBe(2)

    // A refresh hands over the same graph as brand-new edge objects.
    const edges: GraphCanvasEdge[] = [{ source: 'a', target: 'b' }]
    view.state.edgeStyles = new Map<object, ResolvedEdgeStyle>([[edges[0]!, edgeStyle()]])
    view.state.edges = edges
    await flush()

    expect(linkWidth(inst.calls.get('graphData').links[0])).toBe(2)
  })

  it('drops the hover state when the renderer that owned it is torn down', async () => {
    const view = mount()
    await ready('2d')
    live().calls.get('onNodeHover')(live().calls.get('graphData').nodes[0])

    view.state.mode = '3d'
    await ready('3d')
    view.state.mode = '2d'
    await ready('2d')

    const inst = live()
    const paint = inst.calls.get('nodeCanvasObject')
    expect(fillAlpha(paint, inst.calls.get('graphData').nodes[2])).toBe(1)
  })

  it('keeps 2D node positions when the mode switches to 3D', async () => {
    const view = mount()
    await ready('2d')
    const flat = live().calls.get('graphData').nodes
    Object.assign(flat[0], { x: 42, y: -17 })

    view.state.mode = '3d'
    await ready('3d')

    const spatial = live().calls.get('graphData').nodes
    expect(spatial[0]).toBe(flat[0])
    expect(spatial[0].x).toBe(42)
    // d3-force-3d re-seeds x, y AND z together the moment any one of them is
    // not a number, so a node carrying 2D coordinates and no z loses both.
    expect(typeof spatial[0].z).toBe('number')
    // Seeding them all to the same z is a degenerate plane: d3-force-3d breaks
    // an exactly-zero axis delta with ~1e-6 of noise, which never opens out
    // before the simulation cools. The seed has to carry the spread itself.
    expect(new Set(spatial.map((n: any) => n.z)).size).toBeGreaterThan(1)
  })

  it('tells the host the hover ended when the renderer that owned it goes', async () => {
    const view = mount()
    await ready('2d')
    live().calls.get('onNodeHover')(live().calls.get('graphData').nodes[0])
    expect(view.events.filter((e) => e[0] === 'nodeHover').at(-1)![1].id).toBe('a')

    view.state.mode = '3d'
    await ready('3d')

    // The component forgets the hover on teardown; a host tracking it through
    // the event would otherwise stay pointed at a node this canvas dropped.
    expect(view.events.filter((e) => e[0] === 'nodeHover').at(-1)![1]).toBe(null)
  })

  it('reuses the link object for an edge across data updates', async () => {
    const view = mount()
    const inst = await ready('2d')
    const first = inst.calls.get('graphData')
    const link = first.links[0]

    // A re-render hands over the same graph as brand-new edge objects. A new
    // link object each time would register a new hit-test colour in
    // force-graph, whose registry is never reset while the nodes are kept.
    const edges: GraphCanvasEdge[] = [{ source: 'a', target: 'b' }]
    const style = edgeStyle()
    view.state.edgeStyles = new Map<object, ResolvedEdgeStyle>([[edges[0]!, style]])
    view.state.edges = edges
    const next = await waitFor('the updated graph data', () => {
      const data = inst.calls.get('graphData')
      return data !== first ? data : null
    })

    expect(next.links[0]).toBe(link)
    expect(link.edge).toBe(edges[0])
    expect(link.style).toBe(style)
  })

  it('leaves a reused link bound to its node objects across a data update', async () => {
    const view = mount()
    const inst = await ready('2d')
    const first = inst.calls.get('graphData')
    const [a, b] = first.nodes
    // What d3's forceLink does to a link when it binds it: ids become nodes.
    const link = first.links[0]
    link.source = a
    link.target = b

    const edges: GraphCanvasEdge[] = [{ source: 'a', target: 'b' }]
    view.state.edgeStyles = new Map<object, ResolvedEdgeStyle>([[edges[0]!, edgeStyle()]])
    view.state.edges = edges
    const next = await waitFor('the updated graph data', () => {
      const data = inst.calls.get('graphData')
      return data !== first ? data : null
    })

    // The running simulation still holds this link until the renderer's
    // debounced update rebinds it. A tick in between does `target.vx -= …`,
    // which throws on an id string and stops the render loop for good.
    expect(next.links[0]).toBe(link)
    expect(link.source).toBe(a)
    expect(link.target).toBe(b)
  })

  it('emits a held node click before a background click that follows it', async () => {
    const view = mount()
    const inst = await ready('2d')
    const nodes = inst.calls.get('graphData').nodes
    const onNodeClick = inst.calls.get('onNodeClick')
    const onBackgroundClick = inst.calls.get('onBackgroundClick')
    const event = new MouseEvent('click')

    vi.useFakeTimers()
    onNodeClick(nodes[0], event)
    vi.advanceTimersByTime(150)
    onBackgroundClick()
    vi.advanceTimersByTime(400)

    expect(view.events.map((e) => (e[1]?.id ? `${e[0]}:${e[1].id}` : e[0]))).toEqual([
      'nodeClick:a',
      'backgroundClick',
    ])
  })

  it('does not pair clicks on the same node across a background click', async () => {
    const view = mount()
    const inst = await ready('2d')
    const nodes = inst.calls.get('graphData').nodes
    const onNodeClick = inst.calls.get('onNodeClick')
    const event = new MouseEvent('click')

    vi.useFakeTimers()
    onNodeClick(nodes[0], event)
    vi.advanceTimersByTime(100)
    inst.calls.get('onBackgroundClick')()
    vi.advanceTimersByTime(100)
    onNodeClick(nodes[0], event)
    vi.advanceTimersByTime(400)

    expect(view.events.filter((e) => e[0] === 'nodeDblclick')).toHaveLength(0)
    expect(view.events.filter((e) => e[0] === 'nodeClick')).toHaveLength(2)
  })

  it('handles a DAG cycle itself instead of letting the renderer throw', async () => {
    const view = mount()
    const inst = await ready('2d')
    // Unset, force-graph throws from inside its debounced update on a cycle.
    const onDagError = inst.calls.get('onDagError')
    expect(typeof onDagError).toBe('function')
    expect(() => onDagError(['a', 'b', 'a'])).not.toThrow()
    expect(view.events).toContainEqual(['dagError', ['a', 'b', 'a']])
  })

  it('reports a DAG cycle once, and says so on the console', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const view = mount()
      const inst = await ready('2d')
      // The renderer reports the cycle again on every digest it lays out.
      inst.calls.get('onDagError')(['a', 'b', 'a'])
      inst.calls.get('onDagError')(['a', 'b', 'a'])

      expect(view.events.filter((e) => e[0] === 'dagError')).toHaveLength(1)
      // A host that does not listen for dagError still gets the cycle on the console.
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0]![0])).toContain('a -> b -> a')
    } finally {
      warn.mockRestore()
    }
  })

  it('counts one cycle as one report whichever node the renderer starts it from', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const view = mount()
      const inst = await ready('2d')
      inst.calls.get('onDagError')(['a', 'b', 'a'])
      inst.calls.get('onDagError')(['b', 'a', 'b'])

      expect(view.events.filter((e) => e[0] === 'dagError')).toHaveLength(1)
    } finally {
      warn.mockRestore()
    }
  })

  it('reports a DAG cycle again when the edges change and it comes back', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const view = mount()
      const inst = await ready('2d')
      const dagErrors = () => view.events.filter((e) => e[0] === 'dagError').length
      const setEdges = async (edges: GraphCanvasEdge[]) => {
        const before = inst.calls.get('graphData')
        view.state.edgeStyles = new Map<object, ResolvedEdgeStyle>(
          edges.map((e) => [e, edgeStyle()]),
        )
        view.state.edges = edges
        await waitFor('the updated graph data', () => inst.calls.get('graphData') !== before)
      }
      const cycle = (): GraphCanvasEdge[] => [
        { source: 'a', target: 'b' },
        { source: 'b', target: 'a' },
      ]

      await setEdges(cycle())
      inst.calls.get('onDagError')(['a', 'b', 'a'])
      // A re-render with the same edges is the same cycle: no new report.
      await setEdges(cycle())
      inst.calls.get('onDagError')(['a', 'b', 'a'])
      expect(dagErrors()).toBe(1)

      // Fixed, then broken again: that is news.
      await setEdges([{ source: 'a', target: 'b' }])
      await setEdges(cycle())
      inst.calls.get('onDagError')(['a', 'b', 'a'])
      expect(dagErrors()).toBe(2)
    } finally {
      warn.mockRestore()
    }
  })

  it('re-digests the 3D links without rebuilding them when the hover changes', async () => {
    mount({ mode: '3d' })
    const inst = await ready('3d')
    const node = inst.calls.get('graphData').nodes[0]
    const sets = () => [inst.sets.get('linkWidth'), inst.sets.get('linkDirectionalParticles')]

    // three-forcegraph reads link accessors only in a digest, and only
    // re-setting one starts a digest.
    // Re-setting linkWidth would also throw away and rebuild every link mesh;
    // re-setting particles digests the links, widths included, in place.
    const before = sets()
    inst.calls.get('onNodeHover')(node)
    const hovered = sets()
    expect(hovered[0]).toBe(before[0])
    expect(hovered[1]).toBeGreaterThan(before[1]!)

    inst.calls.get('onNodeHover')(null)
    const left = sets()
    expect(left[0]).toBe(before[0])
    expect(left[1]).toBeGreaterThan(hovered[1]!)
  })

  it('runs particles along the hovered node’s links in 2D, and stops them after', async () => {
    mount()
    const inst = await ready('2d')
    const { nodes } = inst.calls.get('graphData')
    const sets = () => inst.sets.get('linkDirectionalParticles')!

    // force-graph makes a link's particles when the data or this accessor is
    // set, not per frame like the other link accessors.
    const before = sets()
    inst.calls.get('onNodeHover')(nodes[0])
    expect(sets()).toBe(before + 1)
    inst.calls.get('onNodeHover')(null)
    expect(sets()).toBe(before + 2)
  })

  it('leaves 2D particles running when the hover does not change how many there are', async () => {
    const edges: GraphCanvasEdge[] = [{ source: 'a', target: 'b' }]
    mount({
      edges,
      edgeStyles: new Map<object, ResolvedEdgeStyle>([
        [edges[0]!, { ...edgeStyle(), particles: 2 }],
      ]),
    })
    const inst = await ready('2d')
    const before = inst.sets.get('linkDirectionalParticles')

    // Setting the accessor starts every particle in the graph over.
    inst.calls.get('onNodeHover')(inst.calls.get('graphData').nodes[0])
    inst.calls.get('onNodeHover')(null)
    expect(inst.sets.get('linkDirectionalParticles')).toBe(before)
  })

  it('repaints 3D links in the new default colour when the theme changes', async () => {
    const view = mount({ mode: '3d' })
    const inst = await ready('3d')
    const link = inst.calls.get('graphData').links[0]
    link.style = { ...link.style, color: null }
    const before = inst.sets.get('linkColor')!

    view.state.theme = 'light'
    await flush()
    // three-forcegraph keeps the old material until a digest re-reads this.
    expect(inst.sets.get('linkColor')).toBe(before + 1)
    expect(inst.calls.get('linkColor')(link)).toBe('rgba(70,80,95,0.9)')
  })

  it('restarts the 3D simulation after a hover or theme digest when a link is curved', async () => {
    const edges: GraphCanvasEdge[] = [{ source: 'a', target: 'b' }]
    const restarts = async (curvature: number) => {
      const view = mount({
        mode: '3d',
        edges,
        edgeStyles: new Map<object, ResolvedEdgeStyle>([
          [edges[0]!, { ...edgeStyle(), color: null, curvature }],
        ]),
      })
      const inst = await ready('3d')
      const counts = [inst.restarts]
      settle()
      inst.calls.get('onNodeHover')(inst.calls.get('graphData').nodes[0])
      counts.push(inst.restarts)
      inst.calls.get('onNodeHover')(null)
      counts.push(inst.restarts)
      view.state.theme = 'light'
      await flush()
      counts.push(inst.restarts)
      view.unmount()
      instances.length = 0
      return counts
    }

    // That digest leaves every link straight, and three-forcegraph bends a
    // curved one again only in a frame where the simulation runs.
    expect(await restarts(0.2)).toEqual([0, 1, 2, 3])
    expect(await restarts(0)).toEqual([0, 0, 0, 0])
  })

  it('leaves the 3D simulation stopped until the renderer has taken in new data', async () => {
    const curved = (edges: GraphCanvasEdge[]) =>
      new Map<object, ResolvedEdgeStyle>(edges.map((e) => [e, { ...edgeStyle(), curvature: 0.2 }]))
    const edges: GraphCanvasEdge[] = [{ source: 'a', target: 'b' }]
    const view = mount({ mode: '3d', edges, edgeStyles: curved(edges) })
    const inst = await ready('3d')
    settle()
    inst.calls.get('onNodeHover')(inst.calls.get('graphData').nodes[0])
    expect(inst.restarts).toBe(1)

    // The hovered node gets another link, so the particles are set again in
    // the same turn as the data, which the renderer digests only later.
    const next: GraphCanvasEdge[] = [{ source: 'a', target: 'c' }]
    const before = inst.sets.get('linkDirectionalParticles')!
    view.state.edgeStyles = curved(next)
    view.state.edges = next
    await flush()
    expect(inst.sets.get('linkDirectionalParticles')).toBe(before + 1)
    expect(inst.restarts).toBe(1)
  })

  it('does not restart the 3D simulation on data the renderer refused', async () => {
    const edges: GraphCanvasEdge[] = [
      { source: 'a', target: 'b' },
      { source: 'a', target: 'missing' },
    ]
    mount({
      mode: '3d',
      edges,
      edgeStyles: new Map<object, ResolvedEdgeStyle>(
        edges.map((e) => [e, { ...edgeStyle(), curvature: 0.2 }]),
      ),
    })
    const inst = await ready('3d')
    settle()
    inst.calls.get('onNodeHover')(inst.calls.get('graphData').nodes[0])
    expect(inst.restarts).toBe(0)
  })

  it('hovers a node with a curved link in 2D, whose renderer has no scene', async () => {
    const edges: GraphCanvasEdge[] = [{ source: 'a', target: 'b' }]
    mount({
      edges,
      edgeStyles: new Map<object, ResolvedEdgeStyle>([
        [edges[0]!, { ...edgeStyle(), curvature: 0.2 }],
      ]),
    })
    const inst = await ready('2d')
    const { nodes } = inst.calls.get('graphData')
    expect(() => inst.calls.get('onNodeHover')(nodes[0])).not.toThrow()
  })

  it('does not re-digest the 3D links when the hover leaves their highlight unchanged', async () => {
    mount({ mode: '3d' })
    const inst = await ready('3d')
    const nodes = inst.calls.get('graphData').nodes
    const before = inst.sets.get('linkDirectionalParticles')

    // `c` has no links, so hovering it on and off changes no link.
    inst.calls.get('onNodeHover')(nodes[2])
    inst.calls.get('onNodeHover')(null)
    expect(inst.sets.get('linkDirectionalParticles')).toBe(before)
  })

  it('does not leave 3D links highlighted when a hover ends after a data update', async () => {
    const view = mount({ mode: '3d' })
    const inst = await ready('3d')
    const first = inst.calls.get('graphData')
    inst.calls.get('onNodeHover')(first.nodes[0])

    const edges: GraphCanvasEdge[] = [{ source: 'a', target: 'b' }]
    view.state.edgeStyles = new Map<object, ResolvedEdgeStyle>([[edges[0]!, edgeStyle()]])
    view.state.edges = edges
    const next = await waitFor('the updated graph data', () => {
      const data = inst.calls.get('graphData')
      return data !== first ? data : null
    })
    // The digest the update queued bakes the hover in: thick, with particles.
    expect(inst.calls.get('linkWidth')(next.links[0])).toBe(2)

    const before = inst.sets.get('linkDirectionalParticles')!
    inst.calls.get('onNodeHover')(null)
    // The hover ending has to reach the renderer as a digest of its own.
    expect(inst.sets.get('linkDirectionalParticles')).toBeGreaterThan(before)
    expect(inst.calls.get('linkWidth')(next.links[0])).toBe(1)
  })

  it('applies a focus request that was set before the renderer existed', async () => {
    mount({ focusRequest: { id: 'b', at: 1 } })
    const inst = await ready('2d')
    // A fresh layout has no positions until the simulation's first tick, so
    // the request waits for one rather than centring on (0, 0).
    expect(inst.calls.has('centerAt')).toBe(false)
    Object.assign(inst.calls.get('graphData').nodes[1], { x: 50, y: 60 })
    inst.calls.get('onEngineTick')()

    expect(inst.calls.get('centerAt')).toEqual([50, 60, 800])
  })

  it('drops a focus request whose node does not get a position in time', async () => {
    mount({ focusRequest: { id: 'b', at: 1 } })
    const inst = await ready('2d')
    // The engine stops, so no tick comes to apply the request. A tick that
    // comes long after, from an unrelated reheat, must not move the view.
    inst.calls.get('onEngineTick')()
    const later = Date.now() + 5000
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later)
    try {
      Object.assign(inst.calls.get('graphData').nodes[1], { x: 50, y: 60 })
      inst.calls.get('onEngineTick')()
    } finally {
      clock.mockRestore()
    }

    expect(inst.calls.has('centerAt')).toBe(false)
  })

  it('applies a focus request that arrived while a renderer chunk was loading', async () => {
    holds.fg3d = deferred()
    const view = mount()
    const flat = await ready('2d')
    Object.assign(flat.calls.get('graphData').nodes[1], { x: 50, y: 60 })

    view.state.mode = '3d'
    await flush()
    view.state.focusRequest = { id: 'b', at: 2 }
    await flush()
    holds.fg3d.release()
    const spatial = await ready('3d')

    // The node kept its 2D position, so there is nothing to wait for.
    const [position, lookAt] = await waitFor('a camera move on the 3D renderer', () =>
      spatial.calls.get('cameraPosition'),
    )
    expect(lookAt.id).toBe('b')
    expect(position.x).not.toBe(0)
  })

  it('takes a focus request as new when its `at` changes, not when its object does', async () => {
    const view = mount()
    const inst = await ready('2d')
    Object.assign(inst.calls.get('graphData').nodes[1], { x: 50, y: 60 })
    const moves = () => inst.sets.get('centerAt') ?? 0

    const request = shallowReactive({ id: 'b', at: 1 })
    view.state.focusRequest = request
    await flush()
    expect(moves()).toBe(1)

    // A template that writes the request inline makes a new object per render.
    view.state.focusRequest = { id: 'b', at: 1 }
    await flush()
    expect(moves()).toBe(1)

    view.state.focusRequest = request
    request.at = 2
    await flush()
    expect(moves()).toBe(2)

    // Another node is another request, whatever its `at`.
    Object.assign(inst.calls.get('graphData').nodes[0], { x: 1, y: 2 })
    view.state.focusRequest = { id: 'a', at: 2 }
    await flush()
    expect(moves()).toBe(3)
    expect(inst.calls.get('centerAt')).toEqual([1, 2, 800])
  })

  it('retries an inline focus request whose node was not there yet', async () => {
    const view = mount({ focusRequest: { id: 'late', at: 1 } })
    const inst = await ready('2d')
    const moves = () => inst.sets.get('centerAt') ?? 0
    expect(moves()).toBe(0)

    // The node loads, and the same render writes the request again.
    const late: GraphCanvasNode = { id: 'late', path: '', title: 'Late', type: 'note' }
    view.state.nodes = [...view.state.nodes, late]
    view.state.nodeStyles = new Map([...view.state.nodeStyles, ['late', nodeStyle('Late')]])
    view.state.focusRequest = { id: 'late', at: 1 }
    await flush()
    const node = inst.calls.get('graphData').nodes.at(-1)
    Object.assign(node, { x: 7, y: 8 })
    inst.calls.get('onEngineTick')()
    expect(moves()).toBe(1)

    view.state.focusRequest = { id: 'late', at: 1 }
    await flush()
    expect(moves()).toBe(1)
  })

  it('backs the 3D camera off a focused node that sits at the origin', async () => {
    const view = mount({ mode: '3d' })
    const inst = await ready('3d')
    const node = inst.calls.get('graphData').nodes[1]
    Object.assign(node, { x: 0, y: 0, z: 0 })

    view.state.focusRequest = { id: 'b', at: 3 }
    const [position] = await waitFor('a camera move', () => inst.calls.get('cameraPosition'))

    // A camera on its own look-at point has no direction, and the trackball's
    // zoom scales that zero vector, so it could never back out again.
    expect(Math.hypot(position.x, position.y, position.z)).toBeCloseTo(120)
  })
})

/** Poll until `cond` holds; throw naming `what` if it never does. */
async function waitUntil(cond: () => boolean, what: string, ms = 2000) {
  const deadline = Date.now() + ms
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
    await nextTick()
  }
}

describe('renderer refresh', () => {
  it('applies a layout change in 3D without calling d3ReheatSimulation', async () => {
    const errors: unknown[] = []
    const view = mount({ mode: '3d' }, (error) => errors.push(error))
    const inst = await ready('3d')

    const before = inst.sets.get('dagMode')!
    view.state.layout = { ...view.state.layout, alphaDecay: 0.05 }
    await flush()
    expect(errors).toEqual([])
    expect(inst.calls.get('d3AlphaDecay')).toBe(0.05)
    // Setting this is what reheats the simulation instead, in both renderers.
    expect(inst.sets.get('dagMode')).toBeGreaterThan(before)
  })

  it('follows the container’s size after a first renderer that failed to start', async () => {
    const observers: (() => void)[] = []
    const original = globalThis.ResizeObserver
    ;(globalThis as any).ResizeObserver = class {
      constructor(callback: () => void) {
        observers.push(callback)
      }
      observe() {}
      disconnect() {}
    }
    // What 3d-force-graph does in a browser without WebGL.
    vi.doMock('3d-force-graph', () => ({
      default: function ForceGraph3D() {
        throw new Error('no WebGL')
      },
    }))
    const errors: unknown[] = []
    try {
      const view = mount({ mode: '3d' }, (error) => errors.push(error))
      await waitUntil(() => errors.length > 0, 'the 3D renderer to fail')
      view.state.mode = '2d'
      const inst = await ready('2d')

      const before = inst.sets.get('width')!
      for (const resized of observers) resized()
      expect(inst.sets.get('width')).toBe(before + 1)
    } finally {
      globalThis.ResizeObserver = original
    }
  })

  it('re-sets the 3D link accessors when the hover changes', async () => {
    mount({ mode: '3d' })
    await waitUntil(() => live()?.calls.has('graphData') ?? false, 'the 3D instance')
    const inst = live()
    const onNodeHover = inst.calls.get('onNodeHover')
    const link = inst.calls.get('graphData').links[0]
    // Why particles are re-set and linkWidth is not: see refreshHighlight()
    // in src/GraphCanvas.vue.
    inst.calls.delete('linkDirectionalParticles')

    onNodeHover(inst.calls.get('graphData').nodes[0])

    expect(inst.calls.get('linkWidth')?.(link)).toBe(2)
    expect(inst.calls.get('linkDirectionalParticles')?.(link)).toBe(2)
  })

  it('drops the old layout’s DAG pins when mode and dagMode change together', async () => {
    const view = mount({
      layout: {
        charge: -80,
        linkDistance: 40,
        velocityDecay: 0.3,
        alphaDecay: 0.02,
        dagMode: 'td',
      },
    })
    await waitUntil(() => live()?.calls.has('graphData') ?? false, 'the 2D instance')
    // Stand in for force-graph's 'td' digest, which pins every node's y.
    for (const n of live().calls.get('graphData').nodes) n.fy = 99

    view.state.mode = '3d'
    view.state.layout = { ...view.state.layout, dagMode: 'off' }
    await waitUntil(
      () => live().kind === '3d' && live().calls.has('graphData'),
      'the 3D instance to receive its data',
    )

    // The new renderer starts with dagMode null and never runs its own reset,
    // so a pin left here holds the 3D graph in the old tiers.
    for (const n of live().calls.get('graphData').nodes) expect(n.fy).toBeUndefined()
  })

  it('shows an edge label for a hovered endpoint with hover-highlight off', async () => {
    mount({ hoverHighlight: false })
    await waitUntil(() => live()?.calls.has('graphData') ?? false, 'the 2D instance')
    const inst = live()
    const nodes = inst.calls.get('graphData').nodes
    const link = inst.calls.get('graphData').links[0]
    Object.assign(nodes[0], { x: 0, y: 0 })
    Object.assign(nodes[1], { x: 10, y: 0 })
    link.source = nodes[0]
    link.target = nodes[1]
    link.style = { ...link.style, label: '7' }

    inst.calls.get('onNodeHover')(nodes[0])
    const { ctx, texts } = fakeCtx()
    inst.calls.get('linkCanvasObject')(link, ctx, 1)
    expect(texts).toContain('7')
  })

  it('hands the renderer a DAG error handler, so a cycle does not throw', async () => {
    mount({
      layout: {
        charge: -80,
        linkDistance: 40,
        velocityDecay: 0.3,
        alphaDecay: 0.02,
        dagMode: 'td',
      },
    })
    await waitUntil(() => live()?.calls.has('graphData') ?? false, 'the 2D instance')
    // Without one, getDagDepths throws from inside the renderer's digest.
    const onDagError = live().calls.get('onDagError')
    expect(typeof onDagError).toBe('function')
    expect(() => onDagError(['a', 'b', 'a'])).not.toThrow()
  })
})
