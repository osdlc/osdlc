<script setup lang="ts">
/**
 * Draws a {@link GraphView} with graph-canvas. Presentational: the host builds the view
 * model over its own query (live from a server, or from static shards) and says where an
 * element links, or takes `open` and shows it itself. A kind has a colour and a shape, edges
 * that cross repos are accented, and a neighbourhood lays out left to right: users, the focus,
 * what it uses. The canvas takes no focus, so a list of the nodes opens over it, for the
 * keyboard and for a screen reader.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import {
  GraphCanvas,
  categorical,
  ink,
  link as linkColor,
  neutral,
  surface,
  type GraphCanvasEdge,
  type GraphCanvasHandle,
  type GraphCanvasLayout,
  type ResolvedEdgeStyle,
  type ResolvedNodeStyle,
} from '@osdlc/graph-canvas-vue'
import type { GraphNode, GraphView } from '@osdlc/system-model-views'
import { safeHref } from '../render/safe-href.ts'

const props = withDefaults(
  defineProps<{
    graph: GraphView
    /** Element id → URL, relative or `http(s)`; a click on a linked node navigates. */
    links?: Record<string, string>
    /**
     * Called with the id of the node a person opens, in place of following its link. Listen as
     * `@open`. It is a prop so the component knows whether anything listens.
     */
    onOpen?: (id: string) => void
    /** Which nodes `open` does something for; every one when unset. The others are not offered. */
    canOpen?: (id: string) => boolean
    /**
     * Slots for the host's own kinds. A slot, counted from 0, is a colour and a shape; the first 40
     * all differ from each other. A built-in kind keeps its own look, which can match a slot's,
     * unless it has a slot here: then it is drawn as any other kind. A kind with no look is neutral.
     */
    kindSlots?: Record<string, number>
    /**
     * Element id → what the canvas writes under the node, for labels too long to draw side by side.
     * The tip and the list still show the whole label.
     */
    captions?: Record<string, string>
    /** What the legend calls an edge with `crossRepo`. */
    crossLabel?: string
    height?: number
    theme?: 'light' | 'dark'
  }>(),
  {
    links: () => ({}),
    kindSlots: () => ({}),
    captions: () => ({}),
    crossLabel: 'crosses repos',
    height: 480,
    theme: 'light',
  },
)

/** Fixed slots per kind, so a kind keeps its look from page to page. */
const BUILT_IN_SLOTS: Record<string, number> = {
  package: 0,
  library: 1,
  tool: 2,
  capability: 3,
  repo: 4,
  task: 5,
}
type Shape = ResolvedNodeStyle['shape']
/** The shapes the built-in kinds have, whatever their slot; the others are circles. */
const BUILT_IN_SHAPES: Record<string, Shape> = { library: 'diamond', tool: 'square' }
/** A slot's shape. Five shapes against eight colours, so 40 slots pass before a pair repeats. */
const SHAPES: readonly Shape[] = ['circle', 'square', 'triangle', 'diamond', 'star']
/** Whether the kind has a special drawing: `repo` or `more`, unless the host gave it a slot. */
const isRepo = (kind: string) => kind === 'repo' && props.kindSlots.repo === undefined
const isMore = (kind: string) => kind === 'more' && props.kindSlots.more === undefined
const slotOf = (kind: string) => props.kindSlots[kind] ?? BUILT_IN_SLOTS[kind]
function lookOf(kind: string): { color: string; shape: Shape } {
  if (isMore(kind)) return { color: neutral(props.theme), shape: 'ring' }
  const slot = slotOf(kind)
  if (slot === undefined) return { color: neutral(props.theme), shape: 'circle' }
  const colors = categorical(props.theme)
  return {
    color: colors[slot % colors.length]!,
    shape:
      props.kindSlots[kind] !== undefined
        ? SHAPES[slot % SHAPES.length]!
        : (BUILT_IN_SHAPES[kind] ?? 'circle'),
  }
}

type CanvasNode = GraphNode & { path: string; title: string; type: string }
const nodes = computed<CanvasNode[]>(() =>
  props.graph.nodes.map((n) => ({
    ...n,
    // The tip's second line. Its first is what the canvas writes.
    path: props.captions[n.id] === undefined ? n.id : `${n.label} · ${n.kind}`,
    title: n.label,
    type: isMore(n.kind) ? 'ghost' : n.kind,
  })),
)
const edges = computed(() => props.graph.edges.map((e) => ({ ...e })))

/** How many links each node has. */
const degree = computed(() => {
  const m = new Map<string, number>()
  for (const { source, target } of props.graph.edges)
    for (const id of [source, target]) m.set(id, (m.get(id) ?? 0) + 1)
  return m
})
const degreeOf = (id: string) => degree.value.get(id) ?? 0
/** The most linked nodes, whose labels are drawn at any zoom. More would run together. */
const LABELLED = 12
const labelled = computed(
  () =>
    new Set(
      [...props.graph.nodes]
        .sort((a, b) => degreeOf(b.id) - degreeOf(a.id))
        .slice(0, LABELLED)
        .map((n) => n.id),
    ),
)
/** A crowded graph is drawn small, so its nodes grow with their links and the hubs stand out. */
const sizeOf = (id: string) => (crowded.value ? 4 + Math.min(8, Math.sqrt(degreeOf(id))) : 4)

const nodeStyles = computed(() => {
  const m = new Map<string, ResolvedNodeStyle>()
  for (const n of props.graph.nodes) {
    const focus = n.id === props.graph.focus
    m.set(n.id, {
      ...lookOf(n.kind),
      size: focus ? 9 : isRepo(n.kind) ? 7 : sizeOf(n.id),
      icon: null,
      label: props.captions[n.id] ?? (isMore(n.kind) ? n.label : `${n.label} · ${n.kind}`),
      labels: focus || isRepo(n.kind) || labelled.value.has(n.id) ? 'always' : 'auto',
      opacity: 1,
      glow: focus,
    })
  }
  return m
})

const edgeStyles = computed(() => {
  const accent = categorical(props.theme)[6]!
  const heaviest = Math.max(1, ...props.graph.edges.map((e) => e.weight ?? 1))
  const m = new Map<object, ResolvedEdgeStyle>()
  for (const e of edges.value) {
    m.set(e, {
      color: e.crossRepo ? accent : linkColor(props.theme),
      width: e.weight ? 1 + (5 * e.weight) / heaviest : e.crossRepo ? 2 : 1,
      opacity: e.rel === 'contains' ? 0.4 : 0.85,
      curvature: e.weight ? 0.2 : 0,
      particles: 0,
      arrow: true,
      dash: e.rel === 'alias_of' ? true : false,
      label: e.label ?? e.rel,
    })
  }
  return m
})

// A whole-repo graph with many nodes packs tighter, or it overflows the frame.
const crowded = computed(() => !props.graph.focus && props.graph.nodes.length > 30)
/** Whether no chain of links leads back to where it started: only then are there layers to draw. */
const layered = computed(() => {
  const into = new Map<string, number>()
  for (const { target } of props.graph.edges) into.set(target, (into.get(target) ?? 0) + 1)
  const free = props.graph.nodes.map((n) => n.id).filter((id) => !into.has(id))
  for (const id of free)
    for (const { source, target } of props.graph.edges) {
      if (source !== id) continue
      into.set(target, into.get(target)! - 1)
      if (!into.get(target)) free.push(target)
    }
  return free.length === props.graph.nodes.length
})
/** A neighbourhood with no layers, which is drawn around its focus instead. */
const around = computed(() => !!props.graph.focus && !layered.value)
const layout = computed<GraphCanvasLayout>(() => ({
  charge: around.value ? -160 : props.graph.focus ? -260 : crowded.value ? -90 : -400,
  linkDistance: around.value ? 60 : props.graph.focus ? 90 : crowded.value ? 50 : 160,
  velocityDecay: 0.4,
  alphaDecay: 0.03,
  dagMode: props.graph.focus && !around.value ? 'lr' : 'off',
}))

/** Kinds on this graph that have a look of their own, for the legend, in slot order. */
const present = computed(() =>
  [...new Set(props.graph.nodes.map((n) => n.kind))]
    .filter((kind) => slotOf(kind) !== undefined)
    .sort((a, b) => slotOf(a)! - slotOf(b)!)
    .map((kind) => ({ kind, ...lookOf(kind) })),
)
const crosses = computed(() => props.graph.edges.some((e) => e.crossRepo))

// Frame the graph while it spreads, and once it has settled: `alphaDecay` 0.03 takes about 230
// frames, close to 4 seconds. The renderer loads on demand: with none there yet (`zoomLevel()` is
// null), start counting again.
const canvas: Ref<GraphCanvasHandle | null> = ref(null)
const timers: ReturnType<typeof setTimeout>[] = []
const stop = () => timers.splice(0).forEach(clearTimeout)
function frame() {
  stop()
  for (const ms of [800, 2500, 5000]) timers.push(setTimeout(fit, ms))
}
function fit() {
  if (canvas.value?.zoomLevel() === null) frame()
  else canvas.value?.zoomToFit()
}
/** Whether a person has moved or zoomed the graph: then the view is theirs. */
let theirs = false
function take() {
  theirs = true
  stop()
}
/** Which nodes are drawn, and around which. Other ones are a new graph, with a view of its own. */
const shown = computed(() =>
  JSON.stringify([props.graph.focus, ...props.graph.nodes.map((n) => n.id).sort()]),
)
onMounted(frame)
watch([() => props.graph, shown], ([, now], [, before]) => {
  if (now !== before) theirs = false
  if (!theirs) frame()
})
onBeforeUnmount(stop)

const hovered = ref<string | null>(null)
const hrefOf = (id: string) => safeHref(props.links[id])
/** Whether opening the node does something. One that stands for several never does. */
const opens = (n: GraphNode) =>
  !isMore(n.kind) && (props.onOpen ? (props.canOpen?.(n.id) ?? true) : !!hrefOf(n.id))
function open(n: GraphNode) {
  if (!opens(n)) return
  if (props.onOpen) return props.onOpen(n.id)
  window.location.href = hrefOf(n.id)!
}
const hoveredOpens = computed(() =>
  props.graph.nodes.some((n) => n.id === hovered.value && opens(n)),
)

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`
const name = computed(
  () =>
    `Graph of ${plural(props.graph.nodes.length, 'node')} and ${plural(props.graph.edges.length, 'link')}`,
)
/** The nodes as text: the focus first, then by kind and label. */
const listed = computed(() =>
  [...props.graph.nodes].sort(
    (a, b) =>
      Number(b.id === props.graph.focus) - Number(a.id === props.graph.focus) ||
      a.kind.localeCompare(b.kind) ||
      a.label.localeCompare(b.label),
  ),
)
</script>

<template>
  <div
    class="sm-graph"
    :style="{ height: `${height}px`, background: surface(theme), color: ink(theme) }"
  >
    <div
      class="sm-graph-canvas"
      role="img"
      :aria-label="name"
      @pointerdown.capture="take"
      @wheel.capture.passive="take"
    >
      <GraphCanvas
        ref="canvas"
        :nodes="nodes"
        :edges="edges as GraphCanvasEdge[]"
        :node-styles="nodeStyles"
        :edge-styles="edgeStyles"
        mode="2d"
        :layout="layout"
        :hover-highlight="true"
        :background="surface(theme)"
        :theme="theme"
        :focus-request="null"
        @node-click="open"
        @node-hover="(n) => (hovered = n?.id ?? null)"
      />
    </div>
    <div class="sm-graph-legend" :style="{ background: surface(theme) }">
      <span v-for="k in present" :key="k.kind">
        <i :class="k.shape" :style="{ background: k.color }" />
        {{ k.kind }}
      </span>
      <span v-if="crosses">
        <i class="line" :style="{ background: categorical(theme)[6] }" />
        {{ crossLabel }}
      </span>
      <span v-if="hoveredOpens" class="hint">click to open</span>
    </div>
    <details class="sm-graph-list" :style="{ background: surface(theme) }">
      <summary>List</summary>
      <ul>
        <li v-for="n in listed" :key="n.id">
          <button v-if="opens(n) && onOpen" type="button" @click="open(n)">{{ n.label }}</button>
          <a v-else-if="opens(n)" :href="hrefOf(n.id)">{{ n.label }}</a>
          <span v-else>{{ n.label }}</span>
          <span v-if="!isMore(n.kind)" class="kind">{{ n.kind }}</span>
        </li>
      </ul>
    </details>
  </div>
</template>

<style>
.sm-graph {
  position: relative;
  border: 1px solid var(--ds-border, var(--sl-color-gray-5, #ccc));
  border-radius: 6px;
  overflow: hidden;
  margin: 1rem 0;
}
.sm-graph-canvas {
  position: absolute;
  inset: 0;
}
.sm-graph-legend {
  position: absolute;
  left: 8px;
  bottom: 6px;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  font:
    11px/1.4 ui-sans-serif,
    sans-serif;
  padding: 1px 6px;
  border-radius: 6px;
  opacity: 0.9;
  pointer-events: none;
}
.sm-graph-legend i {
  display: inline-block;
  width: 8px;
  height: 8px;
  margin-right: 4px;
}
.sm-graph-legend i.circle {
  border-radius: 50%;
}
.sm-graph-legend i.triangle {
  clip-path: polygon(50% 0, 100% 100%, 0 100%);
}
.sm-graph-legend i.diamond {
  clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%);
}
.sm-graph-legend i.star {
  width: 10px;
  height: 10px;
  clip-path: polygon(
    50% 0,
    62% 35%,
    98% 35%,
    69% 57%,
    79% 91%,
    50% 70%,
    21% 91%,
    31% 57%,
    2% 35%,
    38% 35%
  );
}
.sm-graph-legend i.line {
  width: 14px;
  height: 3px;
  vertical-align: middle;
}
.sm-graph-legend .hint {
  font-style: italic;
}
.sm-graph-list {
  position: absolute;
  top: 6px;
  right: 6px;
  max-width: calc(100% - 12px);
  max-height: calc(100% - 12px);
  overflow: auto;
  border: 1px solid var(--ds-border, var(--sl-color-gray-5, #ccc));
  border-radius: 6px;
  font:
    12px/1.5 ui-sans-serif,
    sans-serif;
}
.sm-graph-list summary {
  padding: 2px 8px;
  cursor: pointer;
}
.sm-graph-list ul {
  list-style: none;
  margin: 0;
  padding: 0 8px 6px;
}
.sm-graph-list li {
  margin: 0;
}
.sm-graph-list button,
.sm-graph-list a {
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  text-decoration: underline;
  cursor: pointer;
}
.sm-graph-list .kind {
  margin-left: 6px;
  opacity: 0.75;
}
</style>
