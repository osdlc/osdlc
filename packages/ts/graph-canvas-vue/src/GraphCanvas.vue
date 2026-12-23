<script setup lang="ts" generic="N extends GraphCanvasNode">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type {
  GraphCanvasEdge,
  GraphCanvasLayout,
  GraphCanvasNode,
  ResolvedEdgeStyle,
  ResolvedNodeStyle,
} from './types.ts'
import { ink as vizInk, link as vizLink } from './palette.ts'

/**
 * Thin wrapper around force-graph (2D canvas) / 3d-force-graph (three.js).
 * Both share the vasturiano API, so one component drives both renderers and
 * mode switches keep node positions. Node/edge visuals come pre-resolved from
 * the style engine; this file only paints.
 */

const props = defineProps<{
  /** The nodes to draw. Any object with the `GraphCanvasNode` fields; events hand back your own object. */
  nodes: N[]
  /** The links between nodes, by node id. Pass the same objects to `edgeStyles`. Both
   *  ends must be in `nodes`: the renderer throws on a link to a node it does not have. */
  edges: GraphCanvasEdge[]
  /** Paint per node, keyed by node id. A node with no entry is not drawn, nor are its links. */
  nodeStyles: Map<string, ResolvedNodeStyle>
  /** Keyed by edge object identity — the exact objects passed in `edges`. An edge with no
   *  entry is not drawn. */
  edgeStyles: Map<object, ResolvedEdgeStyle>
  /** `'2d'` draws on a canvas, `'3d'` with three.js. Switching keeps node positions. */
  mode: '2d' | '3d'
  /** Physics and DAG layout knobs, applied live to the running simulation. */
  layout: GraphCanvasLayout
  /** While a node is hovered, thicken its links and run particles along them. 2D also dims
   *  every node but it and its neighbours. */
  hoverHighlight: boolean
  /** The canvas ground, as a CSS colour. `surface()` gives the palette's own. */
  background: string
  /** Picks the palette's fallback literals only; where the `--d-viz-*`
   *  projection is present, the document's own mode decides the colours. */
  theme: 'light' | 'dark'
  /** Asks the canvas to centre on a node. A new `at` value is a new request. `null` for none.
   *  A request for a node that is not in `nodes` is dropped, until you pass it again as a
   *  new object. */
  focusRequest: { id: string; at: number } | null
}>()

const emit = defineEmits<{
  nodeClick: [node: N, event: MouseEvent]
  nodeDblclick: [node: N, event: MouseEvent]
  nodeHover: [node: N | null]
  backgroundClick: []
  /** `layout.dagMode` is on but the graph has a cycle, along these node ids. */
  dagError: [loopIds: string[]]
}>()

const container = ref<HTMLDivElement | null>(null)

interface FgNode {
  id: string
  node: N
  /** Undefined at run time when `nodeStyles` has no entry; nodeDrawn() then hides the node. */
  style: ResolvedNodeStyle
  x?: number
  y?: number
  z?: number
  /** Pins a renderer's DAG layout writes. */
  fx?: number
  fy?: number
  fz?: number
}
interface FgLink {
  source: string | FgNode
  target: string | FgNode
  edge: GraphCanvasEdge
  /** Undefined at run time when `edgeStyles` has no entry; linkDrawn() then hides the link. */
  style: ResolvedEdgeStyle
}

let fg: any = null
const nodeObjs = new Map<string, FgNode>()
/** Keyed `source\0target\0ordinal`; see buildData(). */
const linkObjs = new Map<string, FgLink>()
/** When `fg` last got graph data; see redrawCurves(). */
let dataSetAt = 0
/** Which renderer `fg` is. `props.mode` runs ahead of it while a chunk loads. */
let fgMode: '2d' | '3d' | null = null
/** The latest focus request not yet applied; see applyFocus(). */
let pendingFocus: { id: string; at: number } | null = null
/** The request the view last moved to, while the host still passes it. */
let appliedFocus: { id: string; at: number } | null = null
/** When a pending request stops waiting for its node to get a position. */
let focusWaitUntil: number | null = null
/** How long a request waits for that once a renderer holds the graph. */
const FOCUS_WAIT_MS = 1000
/** Cycles already reported for the current `layout.dagMode` and edge set, by loopKey(). */
let reportedDagLoops = new Set<string>()
let dagModeApplied: string | null = null
let hovered: FgNode | null = null
let neighborIds = new Set<string>()
let adjacentLinks = new Set<FgLink>()
let clickTimer: ReturnType<typeof setTimeout> | null = null
/** The click the debounce is holding, and the node that armed it. */
let pendingClick: { obj: FgNode; event: MouseEvent } | null = null
/**
 * Bumped by every createInstance() and by unmount. A run that awaits its
 * renderer chunk and comes back to a different generation lost the race: the
 * container it appended to has already been emptied, so it must build nothing.
 */
let generation = 0

const ink = () => vizInk(props.theme)
const defaultLinkColor = () => vizLink(props.theme)

/** Memo for withAlpha: the link accessors run per link, per frame. */
const alphaCache = new Map<string, string>()

/**
 * Fold a resolved style's opacity into its colour.
 *
 * Neither renderer takes a per-link opacity: force-graph strokes whatever
 * `linkColor` returns, and three-forcegraph multiplies its global
 * `linkOpacity` by the alpha of that same colour. So the alpha channel is the
 * one place a per-edge opacity can travel, in both modes.
 *
 * Rewrites hex, `rgb()`/`rgba()` and `hsl()`/`hsla()` — what palette.ts
 * rasterises tokens to, plus the syntaxes a consumer's own rules realistically
 * hand over. The result is in the comma syntax, the one both the canvas and
 * three-forcegraph's colour parser read. Anything else — a named colour,
 * `oklch()`, an alpha hiding behind a `var()` — is returned untouched rather
 * than mangled into a different colour or stripped of an alpha this cannot
 * read.
 */
function withAlpha(color: string, opacity: number): string {
  const a = Math.max(0, Math.min(1, opacity))
  if (a >= 1) return color
  const key = `${color}|${a}`
  const hit = alphaCache.get(key)
  if (hit !== undefined) return hit
  const composed = composeAlpha(color, a)
  // Distinct (colour, opacity) pairs are few and stable; the cap is only so a
  // host that keeps minting new ones cannot grow this without bound.
  if (alphaCache.size >= 512) alphaCache.clear()
  alphaCache.set(key, composed)
  return composed
}

/** One CSS alpha component: `0.5` or `50%`. NaN when it is neither. */
function alphaValue(part: string): number {
  return part.endsWith('%') ? Number(part.slice(0, -1)) / 100 : Number(part)
}

/** Degrees in one of each unit a CSS hue can carry. */
const HUE_UNITS: Record<string, number> = { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 }

/** At most two decimals, with no trailing zeros. */
const short = (n: number) => String(Number(n.toFixed(2)))

/**
 * Three colour channels as the comma syntax takes them, or null when one is
 * not a plain value. The space syntax allows more than the comma syntax does:
 * `none`, bare numbers for an `hsl()` saturation and lightness, and numbers
 * mixed with percentages in `rgb()`. Copied over as they are, those make a
 * colour the canvas ignores, and the link is stroked in whatever was set before.
 * A hue comes back as degrees from 0 to 360: three-forcegraph's parser reads no
 * unit and clamps a hue outside that range instead of wrapping it.
 */
function commaChannels(channels: string[], hsl: boolean): string[] | null {
  const out: string[] = []
  for (const [i, channel] of channels.entries()) {
    const part = channel.toLowerCase() === 'none' ? '0' : channel.toLowerCase()
    const value = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)(%|deg|grad|rad|turn)?$/.exec(part)
    if (!value) return null
    const n = Number(value[1])
    const unit = value[2]
    if (hsl && i === 0) {
      if (unit === '%') return null
      out.push(short((((n * HUE_UNITS[unit ?? 'deg']!) % 360) + 360) % 360))
    } else if (unit !== undefined && unit !== '%') return null
    else if (hsl) out.push(`${short(n)}%`)
    else out.push(short(unit === '%' ? n * 2.55 : n))
  }
  return out
}

function composeAlpha(color: string, a: number): string {
  const trimmed = color.trim()
  const hex = /^#([0-9a-f]{3,8})$/i.exec(trimmed)
  if (hex) {
    const digits = hex[1]!
    const wide =
      digits.length === 3 || digits.length === 4 ? [...digits].map((c) => c + c).join('') : digits
    if (wide.length === 6 || wide.length === 8) {
      const [r, g, b] = [0, 2, 4].map((i) => parseInt(wide.slice(i, i + 2), 16))
      const base = wide.length === 8 ? parseInt(wide.slice(6, 8), 16) / 255 : 1
      return `rgba(${r},${g},${b},${(base * a).toFixed(3)})`
    }
  }
  const fn = /^(rgba?|hsla?)\(([^)]+)\)$/i.exec(trimmed)
  if (fn) {
    const parts = fn[2]!.split(/[\s,/]+/).filter(Boolean)
    // `rgb(from …)` names a colour to derive from, not three channels.
    if (parts.length >= 3 && parts[0]!.toLowerCase() !== 'from') {
      const base = parts.length >= 4 ? alphaValue(parts[3]!) : 1
      // An alpha this cannot read has to survive, so leave the whole colour
      // alone rather than quietly swap it for the new one.
      const hsl = fn[1]!.toLowerCase().startsWith('hsl')
      const channels = commaChannels(parts.slice(0, 3), hsl)
      if (Number.isFinite(base) && channels) {
        return `${hsl ? 'hsla' : 'rgba'}(${channels.join(',')},${(base * a).toFixed(3)})`
      }
    }
  }
  return color
}

/**
 * `mode` is a parameter, not a prop read: createInstance() captures it before
 * awaiting its chunk, and this runs after that await.
 */
function buildData(mode: '2d' | '3d' = props.mode) {
  const seen = new Set<string>()
  const nodes: FgNode[] = props.nodes.map((n) => {
    seen.add(n.id)
    let obj = nodeObjs.get(n.id)
    if (!obj) {
      obj = { id: n.id, node: n, style: props.nodeStyles.get(n.id)! }
      nodeObjs.set(n.id, obj)
    }
    obj.node = n
    obj.style = props.nodeStyles.get(n.id)!
    // d3-force-3d re-seeds x, y AND z together the moment any one of them is
    // not a number. The 2D renderer never writes z, so without this every node
    // arriving from a settled 2D layout would be thrown back to its place on
    // the starting spiral — losing exactly what this reuse cache exists to
    // preserve.
    // Spread rather than a flat 0: manyBody breaks an exactly-coplanar layer
    // with only ~1e-6 of noise, so a plane stays a plane until the sim cools.
    // linkDistance is the layout's own unit of node spacing.
    if (mode === '3d' && obj.z === undefined) {
      obj.z = (Math.random() - 0.5) * props.layout.linkDistance
    }
    return obj
  })
  for (const id of [...nodeObjs.keys()]) if (!seen.has(id)) nodeObjs.delete(id)
  // Links are reused like nodes, keyed by endpoints plus an ordinal for
  // parallel edges. Hosts rebuild their edge objects on every render, and
  // force-graph registers a hit-test colour for every link object it has not
  // seen. Its registry is only reset when EVERY node and link is new, which
  // the node reuse above rules out, so fresh links would fill it until later
  // nodes and links can no longer be hovered or clicked.
  const parallel = new Map<string, number>()
  const seenLinks = new Set<string>()
  let linkSetChanged = false
  const links: FgLink[] = props.edges.map((e) => {
    const pair = `${e.source}\0${e.target}`
    const ordinal = parallel.get(pair) ?? 0
    parallel.set(pair, ordinal + 1)
    const key = `${pair}\0${ordinal}`
    seenLinks.add(key)
    let obj = linkObjs.get(key)
    if (!obj) {
      obj = { source: e.source, target: e.target, edge: e, style: props.edgeStyles.get(e)! }
      linkObjs.set(key, obj)
      linkSetChanged = true
    }
    // Bound to the node objects, never back to ids: the running simulation
    // still holds a reused link until the renderer's debounced update, and a
    // tick in between writes `vx` on its endpoints, which throws on a string.
    // An id is left only for an endpoint this graph does not hold, and the
    // renderer throws on that one.
    obj.source = nodeObjs.get(e.source) ?? e.source
    obj.target = nodeObjs.get(e.target) ?? e.target
    obj.edge = e
    obj.style = props.edgeStyles.get(e)!
    return obj
  })
  for (const key of linkObjs.keys()) {
    if (!seenLinks.has(key)) {
      linkObjs.delete(key)
      linkSetChanged = true
    }
  }
  // A cycle can only appear or go away when links do, so after that any cycle
  // the renderer finds is news again; a re-render of the same edges is not.
  if (linkSetChanged) reportedDagLoops = new Set()
  return { nodes, links }
}

function refreshHighlight(node: FgNode | null) {
  const before = adjacentLinks
  hovered = node
  neighborIds = new Set()
  adjacentLinks = new Set()
  if (node && props.hoverHighlight && fg) {
    neighborIds.add(node.id)
    const { links } = fg.graphData()
    for (const link of links) {
      if (!linkDrawn(link)) continue // no line on screen joins the two
      const s = typeof link.source === 'object' ? link.source.id : link.source
      const t = typeof link.target === 'object' ? link.target.id : link.target
      if (s === node.id || t === node.id) {
        neighborIds.add(s)
        neighborIds.add(t)
        adjacentLinks.add(link)
      }
    }
  }
  // three-forcegraph runs the link accessors only in a digest, and only
  // setting one of them again starts a digest. Without this a 3D hover never
  // shows, and a hover that a data update's digest baked in never clears.
  // Particles, not linkWidth: a new linkWidth makes it throw away and rebuild
  // every link mesh, while a particles digest re-reads every link's width and
  // resizes a straight link in place. A curved one needs redrawCurves().
  //
  // The 2D renderer re-runs the other accessors every frame, but it too makes
  // a link's particles only when the data or this accessor is set. Setting it
  // restarts every particle in the graph, so 2D does it only when the hover
  // changes some link's particle count.
  if (!fg) return
  const changed = [...before, ...adjacentLinks].filter(
    (l) => before.has(l) !== adjacentLinks.has(l),
  )
  if (fgMode === '3d' ? changed.length > 0 : changed.some(hoverAddsParticles)) {
    fg.linkDirectionalParticles(linkParticles)
    redrawCurves()
  }
}

/**
 * Has 3D shape its curved links again after a link accessor was set.
 *
 * A digest gives every link a straight cylinder, and three-forcegraph bends it
 * only in a frame where the simulation runs. Up to 1.44.1 a digest started the
 * simulation; since then one that touches only link accessors does not, so on a
 * settled layout the curved links would vanish. Starting it does not reheat it:
 * a cooled layout stays where it is.
 *
 * Not just after new data: its own digest starts the simulation, for 15 s, and
 * until then the renderer keeps it stopped because it still holds the old data.
 * And not while a link's end is missing from the graph: the renderer has
 * refused that data, and its simulation would throw on it in the frame loop.
 */
function redrawCurves() {
  if (fgMode !== '3d' || Date.now() - dataSetAt < 1000) return
  const links = [...linkObjs.values()]
  if (!links.some((l) => l.style?.curvature)) return
  if (links.some((l) => typeof l.source !== 'object' || typeof l.target !== 'object')) return
  // 3d-force-graph does not forward this method; its scene holds the object
  // that has it.
  fg.scene()
    .children.find((child: any) => typeof child.resetCountdown === 'function')
    ?.resetCountdown()
}

/** How many particles a hovered node's link shows at least. */
const HOVER_PARTICLES = 2
const hoverAddsParticles = (l: FgLink) =>
  l.style !== undefined && l.style.particles < HOVER_PARTICLES

/**
 * What each renderer is told to draw. Without these an accessor or painter
 * below throws on the missing style: in 2D that stops the frame loop for good,
 * and in 3D the update that builds the scene.
 */
const nodeDrawn = (obj: FgNode) => obj.style !== undefined
const linkDrawn = (l: FgLink) =>
  l.style !== undefined &&
  typeof l.source === 'object' &&
  typeof l.target === 'object' &&
  nodeDrawn(l.source) &&
  nodeDrawn(l.target)

/** The hover highlight's two link accessors, shared by both renderers. */
const linkWidth = (l: FgLink) => (l.style?.width ?? 0) * (adjacentLinks.has(l) ? 2 : 1)
const linkParticles = (l: FgLink) => {
  // The 2D renderer asks this of every link, drawn or not.
  const own = l.style?.particles ?? 0
  return adjacentLinks.has(l) && l.style ? Math.max(own, HOVER_PARTICLES) : own
}

// Per-link opacity has no accessor in either renderer; the alpha channel of
// the colour is where it travels. See withAlpha().
const linkColor = (l: FgLink) => withAlpha(l.style.color ?? defaultLinkColor(), l.style.opacity)

const dimmed = (id: string) => hovered !== null && props.hoverHighlight && !neighborIds.has(id)

function drawShape(
  ctx: CanvasRenderingContext2D,
  shape: ResolvedNodeStyle['shape'],
  x: number,
  y: number,
  r: number,
) {
  ctx.beginPath()
  switch (shape) {
    case 'square':
      ctx.rect(x - r, y - r, r * 2, r * 2)
      break
    case 'triangle':
      ctx.moveTo(x, y - r)
      ctx.lineTo(x + r * 0.866, y + r * 0.5)
      ctx.lineTo(x - r * 0.866, y + r * 0.5)
      ctx.closePath()
      break
    case 'diamond':
      ctx.moveTo(x, y - r)
      ctx.lineTo(x + r, y)
      ctx.lineTo(x, y + r)
      ctx.lineTo(x - r, y)
      ctx.closePath()
      break
    case 'star': {
      for (let i = 0; i < 10; i++) {
        const angle = (Math.PI / 5) * i - Math.PI / 2
        const radius = i % 2 === 0 ? r : r * 0.45
        const px = x + Math.cos(angle) * radius
        const py = y + Math.sin(angle) * radius
        i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)
      }
      ctx.closePath()
      break
    }
    default:
      ctx.arc(x, y, r, 0, 2 * Math.PI)
  }
}

function paintNode(obj: FgNode, ctx: CanvasRenderingContext2D, globalScale: number) {
  const { style, node } = obj
  const x = obj.x ?? 0
  const y = obj.y ?? 0
  const r = Math.max(style.size, 1.5)
  const isDim = dimmed(obj.id)
  const isHover = hovered?.id === obj.id

  ctx.save()
  ctx.globalAlpha = isDim ? 0.12 : style.opacity

  if (style.glow && !isDim) {
    ctx.shadowColor = style.color
    ctx.shadowBlur = r * 3
  }
  drawShape(ctx, style.shape, x, y, r)
  if (style.shape === 'ring' || node.type === 'ghost') {
    ctx.lineWidth = Math.max(r / 4, 0.8)
    ctx.strokeStyle = style.color
    if (node.type === 'ghost') ctx.setLineDash([2, 1.5])
    ctx.stroke()
    ctx.setLineDash([])
  } else {
    ctx.fillStyle = style.color
    ctx.fill()
  }
  ctx.shadowBlur = 0

  if (isHover || (hovered && neighborIds.has(obj.id) && hovered.id !== obj.id)) {
    ctx.lineWidth = isHover ? 1.2 : 0.6
    ctx.strokeStyle = ink()
    drawShape(ctx, style.shape, x, y, r + 1.5)
    ctx.stroke()
  }

  if (style.icon && globalScale > 0.6) {
    // A glyph that is not an emoji takes the fill colour, which is still the
    // body's. Not the background colour: that may be transparent, which would
    // hide an emoji too.
    ctx.fillStyle = ink()
    ctx.font = `${r * 1.4}px sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(style.icon, x, y + r * 0.05)
  }

  const showLabel =
    style.labels === 'always' ||
    (style.labels === 'auto' && (globalScale > 2 || r * globalScale > 14)) ||
    (style.labels === 'hover' && hovered !== null && neighborIds.has(obj.id)) ||
    (style.labels === 'auto' && hovered !== null && neighborIds.has(obj.id)) ||
    isHover
  if (showLabel && !isDim && style.labels !== 'never') {
    const fontSize = Math.max(11 / globalScale, 1.8)
    ctx.font = `${fontSize}px ui-sans-serif, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    const label = style.label
    ctx.lineWidth = fontSize / 4
    ctx.strokeStyle = props.background
    ctx.strokeText(label, x, y + r + 1.5)
    ctx.fillStyle = ink()
    ctx.fillText(label, x, y + r + 1.5)
  }
  ctx.restore()
}

/**
 * An edge's resolved label, drawn at the midpoint of the two endpoints.
 *
 * Straight midpoint, so a curved link's label sits slightly off its arc; that
 * is the whole cost of not re-deriving force-graph's bezier here.
 */
function paintLinkLabel(l: FgLink, ctx: CanvasRenderingContext2D, globalScale: number) {
  const label = l.style.label
  // Endpoints are ids until force-graph binds them to node objects.
  if (!label || typeof l.source !== 'object' || typeof l.target !== 'object') return
  // Zoomed out, a label on every edge is noise over noise. Same threshold node
  // labels use for 'auto'; hovering an endpoint asks for that edge by name.
  // Checked by id, not adjacentLinks: that set is empty with hoverHighlight off.
  const endpointHovered =
    hovered !== null && (l.source.id === hovered.id || l.target.id === hovered.id)
  if (globalScale <= 2 && !endpointHovered) return
  const x = ((l.source.x ?? 0) + (l.target.x ?? 0)) / 2
  const y = ((l.source.y ?? 0) + (l.target.y ?? 0)) / 2
  const fontSize = Math.max(10 / globalScale, 1.6)
  ctx.save()
  ctx.globalAlpha = dimmed(l.source.id) && dimmed(l.target.id) ? 0.12 : 1
  ctx.font = `${fontSize}px ui-sans-serif, sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineWidth = fontSize / 4
  ctx.strokeStyle = props.background
  ctx.strokeText(label, x, y)
  ctx.fillStyle = ink()
  ctx.fillText(label, x, y)
  ctx.restore()
}

function applyCommon() {
  fg.backgroundColor(props.background)
    .nodeVisibility(nodeDrawn)
    .linkVisibility(linkDrawn)
    // `style?.` in both tips: a renderer can still ask for the tip of a node or
    // link that has just lost its style. 2D finds what is under the pointer on
    // a hidden canvas it repaints at most every 800 ms.
    .nodeLabel((obj: FgNode) => {
      const n = obj.node
      const path = n.path || (n.type === 'ghost' ? 'unresolved link' : n.type)
      return `<div class="fg-tip"><b>${escapeHtml(obj.style?.label || n.title)}</b><br><span>${escapeHtml(path)}</span></div>`
    })
    .linkLabel((l: FgLink) =>
      l.style?.label ? `<div class="fg-tip">${escapeHtml(l.style.label)}</div>` : '',
    )
    .linkColor(linkColor)
    .linkWidth(linkWidth)
    // `style?.` here, in linkWidth, linkCurvature and nodeVal: 3D places the
    // links and arrows it already has in its frames, and a frame can fall
    // between a style going and the digest that removes them.
    .linkDirectionalArrowLength((l: FgLink) => (l.style?.arrow ? 3.2 : 0))
    .linkDirectionalArrowRelPos(0.92)
    .linkCurvature((l: FgLink) => l.style?.curvature ?? 0)
    .linkDirectionalParticles(linkParticles)
    .linkDirectionalParticleWidth((l: FgLink) => l.style.width * 1.6 + 1)
    .linkDirectionalParticleSpeed(0.006)
    .onNodeHover((obj: FgNode | null) => {
      refreshHighlight(obj)
      if (container.value) container.value.style.cursor = obj ? 'pointer' : 'default'
      emit('nodeHover', obj?.node ?? null)
    })
    .onNodeClick((obj: FgNode, event: MouseEvent) => {
      // A second click is half of a double click only when it lands on the
      // node that armed the timer. Any other node ends that node's wait, so
      // its single click is emitted rather than swallowed.
      if (clickTimer && pendingClick?.obj.id === obj.id) {
        clearTimeout(clickTimer)
        clickTimer = null
        pendingClick = null
        emit('nodeDblclick', obj.node, event)
        return
      }
      flushPendingClick()
      pendingClick = { obj, event }
      clickTimer = setTimeout(flushPendingClick, 260)
    })
    .onBackgroundClick(() => {
      // The held node click came first, so it is emitted first; flushing also
      // disarms it, so the next click on that node is not a double click.
      flushPendingClick()
      emit('backgroundClick')
    })
    // Unset, both renderers throw on a cycle from inside their debounced
    // update, which leaves the layout unapplied and the simulation paused.
    // Handled, they lay out what they can and the host is told why. They call
    // this on every digest while the cycle stands, so each cycle is reported
    // once per dagMode and edge set (see buildData()); the console line keeps
    // it visible to a host that does not listen.
    .onDagError((loopIds: string[]) => {
      const key = loopKey(loopIds)
      if (reportedDagLoops.has(key)) return
      reportedDagLoops.add(key)
      // oxlint-disable-next-line no-console -- the only report a non-listening host gets
      console.warn(
        `graph-canvas: layout.dagMode '${props.layout.dagMode}' needs an acyclic graph, ` +
          `but this one has a cycle: ${loopIds.join(' -> ')}. The layout is partial.`,
      )
      emit('dagError', loopIds)
    })
    // Applies a focus request that is waiting for its node to get a position.
    .onEngineTick(() => {
      if (pendingFocus) applyFocus()
    })

  applyPhysics()
}

/** Emit the click the debounce is holding, if any, and disarm it. */
function flushPendingClick() {
  if (clickTimer) clearTimeout(clickTimer)
  clickTimer = null
  const pending = pendingClick
  pendingClick = null
  if (pending) emit('nodeClick', pending.obj.node, pending.event)
}

/**
 * One key per cycle, whichever node the renderer's search entered it from:
 * it reports `a -> b -> a` and `b -> a -> b` as two loops. The closing repeat
 * is dropped and the ring rotated to start at its smallest id.
 */
function loopKey(loopIds: string[]): string {
  const ring = loopIds.length > 1 && loopIds[0] === loopIds.at(-1) ? loopIds.slice(0, -1) : loopIds
  let start = 0
  for (let i = 1; i < ring.length; i++) if (ring[i]! < ring[start]!) start = i
  return [...ring.slice(start), ...ring.slice(0, start)].join('\0')
}

function applyPhysics() {
  if (!fg) return
  const { layout } = props
  // A different dagMode is a different question, so its cycles are news again.
  if (layout.dagMode !== dagModeApplied) reportedDagLoops = new Set()
  dagModeApplied = layout.dagMode
  // Setting dagMode, even to the value it has, makes both renderers digest, and
  // that digest reheats the simulation with everything set here. Their own
  // d3ReheatSimulation() is not called: three-forcegraph's throws from 1.44.2
  // on, which made 3D mode start with an empty graph.
  fg.dagMode(layout.dagMode === 'off' ? null : layout.dagMode)
    .dagLevelDistance(60)
    .d3VelocityDecay(layout.velocityDecay)
    .d3AlphaDecay(layout.alphaDecay)
  fg.d3Force('charge')?.strength(layout.charge)
  fg.d3Force('link')?.distance(layout.linkDistance)
}

function apply2dExtras() {
  fg.nodeCanvasObject((obj: FgNode, ctx: CanvasRenderingContext2D, scale: number) =>
    paintNode(obj, ctx, scale),
  )
    .nodePointerAreaPaint((obj: FgNode, color: string, ctx: CanvasRenderingContext2D) => {
      const r = Math.max(obj.style.size, 1.5) + 2
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.arc(obj.x ?? 0, obj.y ?? 0, r, 0, 2 * Math.PI)
      ctx.fill()
    })
    .linkLineDash((l: FgLink) =>
      Array.isArray(l.style.dash) ? [...l.style.dash] : l.style.dash ? [3, 2] : null,
    )
    .linkDirectionalParticleColor(linkColor)
    .autoPauseRedraw(false)
  // 'after' keeps force-graph's own line and adds the label over it; a link
  // with no label falls through to the default line drawing.
  fg.linkCanvasObjectMode((l: FgLink) => (l.style.label ? 'after' : undefined))
  fg.linkCanvasObject((l: FgLink, ctx: CanvasRenderingContext2D, scale: number) =>
    paintLinkLabel(l, ctx, scale),
  )
}

function apply3dExtras() {
  // Captured so the async continuation below can tell "still my instance"
  // from "a 3D instance", which is all a capability check can tell.
  const target = fg
  fg.nodeColor((obj: FgNode) => obj.style.color)
    .nodeVal((obj: FgNode) => Math.max(obj.style?.size ?? 0, 1.5) ** 2 / 4)
    .nodeOpacity(0.92)
    // three-forcegraph paints a link at `linkOpacity * colorAlpha(color)`, and
    // the resolved per-edge opacity is already in that alpha (withAlpha). Any
    // global factor below 1 would dim every edge a second time.
    .linkOpacity(1)
    .nodeResolution(12)
  // soft bloom makes glow rules + particles read as light sources
  // (?bloom=0 skips it — software-GL headless captures render black with it)
  if (new URLSearchParams(window.location.search).get('bloom') === '0') return
  // @ts-ignore — `three` ships no type declarations; this decorative addon
  // import stays untyped rather than pulling all of @types/three
  import('three/addons/postprocessing/UnrealBloomPass.js')
    .then(({ UnrealBloomPass }) => {
      // A mode toggle during the chunk fetch replaced the renderer; adding
      // the pass now would stack a second bloom on the instance that already
      // has its own.
      if (fg !== target || !fg?.postProcessingComposer) return
      const pass = new UnrealBloomPass(undefined as any, 0.7, 0.7, 0.35)
      fg.postProcessingComposer().addPass(pass)
    })
    .catch(() => {
      /* bloom is decoration; renderer works without it */
    })
}

/**
 * True once this run has been superseded — by a later mode switch or by
 * unmount — while its renderer chunk was in flight. The import is a real
 * network fetch, so the window is wide: `props.mode` may have flipped twice
 * and the container may be gone by the time it resolves.
 */
const superseded = (gen: number) => gen !== generation || !container.value

async function createInstance() {
  if (!container.value) return
  const gen = ++generation
  // Read once: the two branches below must agree even if `props.mode` changes
  // while the chunk loads.
  const mode = props.mode
  destroyInstance()
  const el = document.createElement('div')
  container.value.appendChild(el)
  let made: any
  if (mode === '3d') {
    const mod = await import('3d-force-graph')
    if (superseded(gen)) return
    // preserveDrawingBuffer so screenshots (headless or user) capture the scene
    made = new mod.default(el, {
      rendererConfig: { preserveDrawingBuffer: true, antialias: true },
    })
  } else {
    const mod = await import('force-graph')
    if (superseded(gen)) return
    made = new mod.default(el)
  }
  fg = made
  fgMode = mode
  fg.width(container.value!.clientWidth).height(container.value!.clientHeight)
  applyCommon()
  if (mode === '3d') apply3dExtras()
  else apply2dExtras()
  const data = buildData(mode)
  // A renderer clears its DAG pins only when its own dagMode changes, so pins
  // the old instance wrote would hold here even with the DAG layout gone.
  for (const n of data.nodes) {
    delete n.fx
    delete n.fy
    delete n.fz
  }
  fg.graphData(data)
  dataSetAt = Date.now()
  // A request that arrived while there was no renderer to take it.
  applyFocus()
}

function destroyInstance() {
  if (fg) {
    fg._destructor?.()
    fg = null
    fgMode = null
  }
  // The next instance lays out afresh, so its cycles are reported afresh.
  dagModeApplied = null
  // Only the renderer's onNodeHover ever clears these. With the renderer gone
  // nothing would, and the next instance would paint every non-neighbour
  // dimmed against a pointer that is no longer over anything.
  const wasHovering = hovered !== null
  hovered = null
  neighborIds = new Set()
  adjacentLinks = new Set()
  if (container.value) {
    container.value.innerHTML = ''
    container.value.style.cursor = 'default'
  }
  // The host learned about that hover through the event and has no other way
  // to learn it ended, so it would stay pointed at a node this canvas forgot.
  if (wasHovering) emit('nodeHover', null)
}

function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!,
  )
}

let resizeObserver: ResizeObserver | null = null

onMounted(async () => {
  // Before the renderer, not after: createInstance() rejects when a chunk fails
  // to load or 3D finds no WebGL, and a later mode switch can still succeed.
  resizeObserver = new ResizeObserver(() => {
    if (fg && container.value) {
      fg.width(container.value.clientWidth).height(container.value.clientHeight)
    }
  })
  if (container.value) resizeObserver.observe(container.value)
  await createInstance()
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  // Retires any createInstance() still awaiting its chunk: with the component
  // gone it has no container to attach to and nobody left to destroy it.
  generation++
  destroyInstance()
})

watch(
  () => props.mode,
  () => createInstance(),
)

watch(
  () => [props.nodes, props.edges, props.nodeStyles, props.edgeStyles] as const,
  () => {
    if (!fg) return
    fg.graphData(buildData())
    dataSetAt = Date.now()
    // buildData() reuses an FgLink only for an edge it has seen before, and
    // the edge set may have changed, so the identity-keyed adjacency cache can
    // name links the graph no longer holds or miss new ones. Re-derive it —
    // and drop the hover outright if its node left the graph.
    refreshHighlight(hovered ? (nodeObjs.get(hovered.id) ?? null) : null)
  },
)

// `dimmed()` and paintNode() read this prop at paint time, but only
// refreshHighlight() fills the sets they consult. Without this watch, flipping
// it mid-hover would leave the two out of step until the pointer moves.
watch(
  () => props.hoverHighlight,
  () => refreshHighlight(hovered),
)

watch(
  () => props.layout,
  () => applyPhysics(),
  { deep: true },
)

watch(
  () => props.background,
  (bg) => fg?.backgroundColor(bg),
)

// The default link colour follows the theme and the document's tokens. 2D reads
// it every frame; three-forcegraph only when it digests, which setting the
// accessor again starts.
watch(defaultLinkColor, () => {
  if (fgMode !== '3d') return
  fg.linkColor(linkColor)
  redrawCurves()
})

/**
 * Move the view to `pendingFocus`'s node, once there is a renderer and the
 * node has a position. Until then the request stays pending: a request can
 * arrive before the first renderer chunk loads or during a mode switch, and a
 * fresh layout has no positions until the simulation's first tick (see the
 * onEngineTick handler). That wait is bounded by FOCUS_WAIT_MS, counted from
 * the first try with a renderer present: a stopped engine sends no tick, and
 * one from a much later reheat must not move the view. A request for a node
 * the graph does not hold is dropped, until the host passes it as a new object
 * (see the focusRequest watch).
 */
function applyFocus() {
  const req = pendingFocus
  if (!req || !fg) return
  const obj = nodeObjs.get(req.id)
  if (!obj) {
    clearFocus()
    return
  }
  if (focusWaitUntil !== null && Date.now() > focusWaitUntil) {
    clearFocus()
    return
  }
  if (obj.x === undefined || obj.y === undefined) {
    focusWaitUntil ??= Date.now() + FOCUS_WAIT_MS
    return
  }
  clearFocus()
  appliedFocus = req
  if (fgMode === '3d') {
    const dist = 120
    const x = obj.x
    const y = obj.y
    const z = obj.z ?? 0
    const len = Math.hypot(x, y, z)
    // Back off along the node's direction from the origin. A node AT the
    // origin has no direction, and scaling it would put the camera on its own
    // look-at point, where the trackball's zoom can never move it again.
    const position =
      len < 1e-6
        ? { x, y, z: z + dist }
        : { x: x * (1 + dist / len), y: y * (1 + dist / len), z: z * (1 + dist / len) }
    fg.cameraPosition(position, obj, 1200)
  } else {
    fg.centerAt(obj.x, obj.y, 800)
    fg.zoom(4, 800)
  }
}

function clearFocus() {
  pendingFocus = null
  focusWaitUntil = null
}

// Compared by value: a host that writes the request inline in its template
// makes a new object on every render, and one that keeps a reactive request
// changes `at` on the same object. The object is watched too, so that an inline
// request that was dropped, its node not there yet, is tried again on the next
// render.
watch(
  [() => props.focusRequest, () => props.focusRequest?.id, () => props.focusRequest?.at],
  ([req]) => {
    if (req && req.id === appliedFocus?.id && req.at === appliedFocus.at) return
    appliedFocus = null
    pendingFocus = req && { id: req.id, at: req.at }
    focusWaitUntil = null
    applyFocus()
  },
  // A request the component mounts with is still a request: a host that sets
  // it in the same render that mounts this canvas (a deep link) means it. A
  // host that remounts the canvas while still holding an old request gets it
  // applied again, as it would any other prop it still passes.
  { immediate: true },
)

/**
 * Imperative viewport controls, for a host that wants zoom buttons rather
 * than only the wheel and drag force-graph already handles. The contract,
 * including which calls are 2D-only, is `GraphCanvasHandle` in types.ts.
 */
defineExpose({
  zoomToFit: () => fg?.zoomToFit(600, 60),
  zoomLevel: (): number | null => (props.mode === '2d' ? (fg?.zoom() ?? null) : null),
  zoomBy: (factor: number, ms = 250) => {
    if (props.mode !== '2d' || !fg) return
    fg.zoom(fg.zoom() * factor, ms)
  },
  zoomTo: (level: number, ms = 250) => {
    if (props.mode !== '2d' || !fg) return
    fg.zoom(level, ms)
  },
  centerAt: (x: number, y: number, ms = 250) => {
    if (props.mode !== '2d' || !fg) return
    fg.centerAt(x, y, ms)
  },
})
</script>

<template>
  <div ref="container" class="graph-canvas" />
</template>

<style scoped>
.graph-canvas {
  position: absolute;
  inset: 0;
  overflow: hidden;
}
</style>

<style>
.fg-tip {
  font:
    12px/1.4 ui-sans-serif,
    sans-serif;
  padding: 2px 4px;
}
.fg-tip span {
  opacity: 0.7;
  font-size: 11px;
}
</style>
