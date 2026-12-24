<script setup lang="ts">
/**
 * Draws a {@link GraphView} with graph-canvas. Presentational: the host builds the view
 * model over its own query (live from a server, or from static shards) and says where an
 * element links. Nodes are coloured by kind, edges that cross repos are accented, and
 * a neighbourhood lays out left to right: users, the focus, what it uses.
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
    height?: number
    theme?: 'light' | 'dark'
  }>(),
  { links: () => ({}), height: 480, theme: 'light' },
)

/** Fixed slots per kind, so a kind keeps its colour from page to page. */
const KIND_SLOT: Record<string, number> = {
  package: 0,
  library: 1,
  tool: 2,
  capability: 3,
  repo: 4,
  task: 5,
}

type CanvasNode = GraphNode & { path: string; title: string; type: string }
const nodes = computed<CanvasNode[]>(() =>
  props.graph.nodes.map((n) => ({
    ...n,
    path: n.id,
    title: n.label,
    type: n.kind === 'more' ? 'ghost' : n.kind,
  })),
)
const edges = computed(() => props.graph.edges.map((e) => ({ ...e })))

const nodeStyles = computed(() => {
  const slots = categorical(props.theme)
  const m = new Map<string, ResolvedNodeStyle>()
  for (const n of props.graph.nodes) {
    const slot = KIND_SLOT[n.kind]
    const focus = n.id === props.graph.focus
    m.set(n.id, {
      color: slot === undefined ? neutral(props.theme) : slots[slot]!,
      size: focus ? 9 : n.kind === 'repo' ? 7 : 4,
      shape:
        n.kind === 'more'
          ? 'ring'
          : n.kind === 'library'
            ? 'diamond'
            : n.kind === 'tool'
              ? 'square'
              : 'circle',
      icon: null,
      label: n.kind === 'more' ? n.label : `${n.label} · ${n.kind}`,
      labels: focus || n.kind === 'repo' || props.graph.nodes.length <= 12 ? 'always' : 'auto',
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
const layout = computed<GraphCanvasLayout>(() => ({
  charge: props.graph.focus ? -260 : crowded.value ? -90 : -400,
  linkDistance: props.graph.focus ? 90 : crowded.value ? 50 : 160,
  velocityDecay: 0.4,
  alphaDecay: 0.03,
  dagMode: props.graph.focus ? 'lr' : 'off',
}))

/** Kinds on this graph that have a colour of their own, for the legend. */
const present = computed(() => {
  const kinds = new Set(props.graph.nodes.map((n) => n.kind))
  return Object.entries(KIND_SLOT).filter(([k]) => kinds.has(k))
})
const crosses = computed(() => props.graph.edges.some((e) => e.crossRepo))

// Frame the graph once the simulation has mostly settled, and again when it has. The renderer
// loads on demand: with none there yet (`zoomLevel()` is null), start counting again.
const canvas: Ref<GraphCanvasHandle | null> = ref(null)
const timers: ReturnType<typeof setTimeout>[] = []
function frame() {
  timers.splice(0).forEach(clearTimeout)
  for (const ms of [800, 2500]) timers.push(setTimeout(fit, ms))
}
function fit() {
  if (canvas.value?.zoomLevel() === null) frame()
  else canvas.value?.zoomToFit()
}
onMounted(frame)
watch(() => props.graph, frame)
onBeforeUnmount(() => timers.forEach(clearTimeout))

const hovered = ref<string | null>(null)
const hrefOf = (id: string) => safeHref(props.links[id])
function open(n: CanvasNode) {
  const href = hrefOf(n.id)
  if (href) window.location.href = href
}
</script>

<template>
  <div
    class="sm-graph"
    :style="{ height: `${height}px`, background: surface(theme), color: ink(theme) }"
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
    <div class="sm-graph-legend">
      <span v-for="[kind, slot] in present" :key="kind">
        <i :style="{ background: categorical(theme)[slot] }" />
        {{ kind }}
      </span>
      <span v-if="crosses">
        <i class="line" :style="{ background: categorical(theme)[6] }" />
        crosses repos
      </span>
      <span v-if="hovered && hrefOf(hovered)" class="hint">click to open</span>
    </div>
  </div>
</template>

<style>
.sm-graph {
  position: relative;
  border: 1px solid var(--sl-color-gray-5, #ccc);
  border-radius: 6px;
  overflow: hidden;
  margin: 1rem 0;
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
  opacity: 0.85;
  pointer-events: none;
}
.sm-graph-legend i {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: 4px;
}
.sm-graph-legend i.line {
  width: 14px;
  height: 3px;
  border-radius: 0;
  vertical-align: middle;
}
.sm-graph-legend .hint {
  font-style: italic;
}
</style>
