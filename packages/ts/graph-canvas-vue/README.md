# @osdlc/graph-canvas-vue

A Vue 3 component that draws a force-directed graph, in 2D on a canvas or in
3D with three.js. You pass the nodes and edges and how each one should look.
The component paints them and tells you about clicks and hovers. Switching
between 2D and 3D keeps every node where it was.

It also ships a small palette: eight categorical colours, a neutral for the
rest, a recency ramp, and the canvas ground, ink and link colours. The palette
reads CSS custom properties from your page. It falls back to literals that
were checked for contrast, so it works with no setup.

## Why

A graph view in a Vue app, such as a note graph or a dependency graph, needs
the same things each time: force layout, a 2D and a 3D view that agree, hover
and click events, and colours that follow the page's theme. This package puts
those behind one component. It does not decide what a node looks like. Your
code resolves each node's colour, size and shape beforehand and hands the
result in, so the component stays a painter.

It is for people who build a Vue 3 app that shows a graph. The two renderers
are [force-graph](https://github.com/vasturiano/force-graph) and
[3d-force-graph](https://github.com/vasturiano/3d-force-graph); each loads
only when its mode is used.

When not to use it:

- To style nodes with rules or templates, use a style layer of your own on top
  of this one. Style resolution is not in this package.
- To draw a graph with a fixed layout, a tree, or a flow chart, use a
  diagram library. This package runs a physics simulation.
- To draw outside Vue, use force-graph or 3d-force-graph directly.

## Install

```sh
npm install @osdlc/graph-canvas-vue
```

`pnpm add @osdlc/graph-canvas-vue` and `yarn add @osdlc/graph-canvas-vue` work too.
Vue `^3.5.0` is a peer dependency. The package depends on `force-graph`,
`3d-force-graph` and `three`.

ESM only. Node.js 22 or later for building and for the palette on the server.
The component runs in evergreen browsers (current Chrome, Edge, Firefox and
Safari). 2D needs a canvas element and 3D needs WebGL. The package ships
compiled JavaScript and declarations in `dist/`, so no bundler setting is
needed for it.

The built JavaScript does not import CSS. Import the stylesheet once, where
your app starts:

```ts
import '@osdlc/graph-canvas-vue/style.css'
```

## Quick start

The component fills its parent, which must be positioned and have a size.

```vue
<script setup lang="ts">
import { GraphCanvas, surface, type GraphCanvasEdge } from '@osdlc/graph-canvas-vue'
import '@osdlc/graph-canvas-vue/style.css'

const nodes = [
  { id: 'a', path: 'notes/a.md', title: 'A', type: 'note' },
  { id: 'b', path: 'notes/b.md', title: 'B', type: 'note' },
]
const edges: GraphCanvasEdge[] = [{ source: 'a', target: 'b' }]

const nodeStyle = {
  color: '#2a78d6', size: 4, shape: 'circle', icon: null,
  label: 'Note', labels: 'hover', opacity: 1, glow: false,
} as const
const edgeStyle = {
  color: null, width: 1, opacity: 0.6, curvature: 0,
  particles: 0, arrow: true, dash: false, label: null,
}
const nodeStyles = new Map(nodes.map((n) => [n.id, nodeStyle]))
const edgeStyles = new Map(edges.map((e) => [e, edgeStyle]))
const layout = { charge: -40, linkDistance: 30, velocityDecay: 0.4, alphaDecay: 0.0228, dagMode: 'off' }
</script>

<template>
  <div style="position: relative; height: 480px">
    <GraphCanvas
      :nodes="nodes" :edges="edges"
      :node-styles="nodeStyles" :edge-styles="edgeStyles"
      mode="2d" :layout="layout" :hover-highlight="true"
      :background="surface('dark')" theme="dark" :focus-request="null"
      @node-click="(node) => console.log(node.title)"
    />
  </div>
</template>
```

Runnable versions of this and every other export are in
[`examples/`](examples/). The tests run them.

## Props

All props are required.

| Prop | Type | Meaning |
| --- | --- | --- |
| `nodes` | `N[]` | The nodes. `N` extends `GraphCanvasNode`; events return your own object. |
| `edges` | `GraphCanvasEdge[]` | Links by node id (`source`, `target`). Both ends must be in `nodes`; the renderer throws on a link to a missing one. |
| `nodeStyles` | `Map<string, ResolvedNodeStyle>` | Paint per node, keyed by node id. A node with no entry is not drawn, nor are its links. |
| `edgeStyles` | `Map<object, ResolvedEdgeStyle>` | Paint per edge, keyed by the edge object itself, not a copy. An edge with no entry is not drawn. |
| `mode` | `'2d' \| '3d'` | The renderer. Switching keeps node positions. |
| `layout` | `GraphCanvasLayout` | `charge`, `linkDistance`, `velocityDecay`, `alphaDecay` and `dagMode`, applied live. `dagMode` is a force-graph value (`'td'`, `'lr'`, `'radialout'`, ...) or `'off'`. |
| `hoverHighlight` | `boolean` | While a node is hovered, thicken its links and run particles along them. 2D also dims every node but it and its neighbours. |
| `background` | `string` | The canvas ground as a CSS colour. `surface()` gives the palette's. |
| `theme` | `'light' \| 'dark'` | Picks the palette's fallback literals. Where the tokens exist, the document's own mode decides. |
| `focusRequest` | `{ id: string; at: number } \| null` | Centre on a node. A new `at` is a new request, so asking twice for the same node works. A request made before the renderer loads is applied once the node has a position. One for a node that is not in `nodes` is dropped, until you pass it again as a new object. |

Events:

| Event | Payload | When |
| --- | --- | --- |
| `nodeClick` | `node, MouseEvent` | A node was clicked. |
| `nodeDblclick` | `node, MouseEvent` | Two clicks on one node. |
| `nodeHover` | `node \| null` | The pointer entered or left a node. |
| `backgroundClick` | none | The empty canvas was clicked. |
| `dagError` | `loopIds: string[]` | `layout.dagMode` is on and the graph has a cycle. Each cycle is reported once. The renderer lays out what it can. |

Put a ref on the component and type it `Ref<GraphCanvasHandle | null>`.

- `zoomToFit()` works in both modes.
- `zoomLevel()`, `zoomBy()`, `zoomTo()` and `centerAt()` are 2D only.
- In 3D, `zoomLevel()` returns `null`, and the other three do nothing.

The two renderers differ. Each `ResolvedNodeStyle` and `ResolvedEdgeStyle`
field the 3D renderer cannot honour says so in its TSDoc (`shape`, `icon`,
`labels`, `opacity`, `glow` and `dash`). An edge's `opacity` fades its line in
both, but in 3D its arrowhead fades less and its particles not at all.

## The palette

```ts
import { categorical, neutral, recencyColor, assignCategorical } from '@osdlc/graph-canvas-vue'
// or, without loading the component, from the subpath:
import { surface } from '@osdlc/graph-canvas-vue/palette'
```

| Function | Returns |
| --- | --- |
| `categorical(fallbackMode?)` | The eight categorical colours, in a fixed order. |
| `neutral(fallbackMode?)` | The colour for every category past the eighth. |
| `surface(fallbackMode?)` | The canvas ground. |
| `ink(fallbackMode?)` | Label ink on the canvas. |
| `link(fallbackMode?)` | The default edge colour. |
| `recencyColor(t, mode)` | A colour on a single-hue ramp for `t` from 0 (oldest) to 1 (newest). |
| `assignCategorical(weights, fallbackMode?)` | A `{ color(key), legend }` pair: the first eight categories by weight get a slot each and the rest share the neutral. |

A colour read from a token is a plain `rgb()` or `rgba()` string. A fallback
is the literal in the table below: hex, except `link`, which is `rgba()`.
`recencyColor` always returns `rgb()`. The functions work with no document, on
the server, and then answer with the fallback literals.

Every accessor except `recencyColor` takes a `fallbackMode`, not a `mode`.
Where the tokens are present the document already carries the colour mode, so
the argument only picks which literal column the fallback uses. `recencyColor`
takes a real `mode`, because it picks the direction the ramp is walked.
`fallbackMode` defaults to the document's `dark` class on `<html>`.

### The `--d-viz-*` tokens

The palette reads these custom properties from `<html>`. A token can hold any
CSS colour, including `oklch(...)`; the palette resolves it to `rgb()`. Define
all of a group or none of it: if one token of the categorical or ramp group is
missing, the whole group falls back, so the colours never mix sources.

| Token | Group | Meaning | Fallback (light / dark) |
| --- | --- | --- | --- |
| `--d-viz-cat-1` | categorical | Slot 1 | `#2a78d6` / `#3987e5` |
| `--d-viz-cat-2` | categorical | Slot 2 | `#1baf7a` / `#199e70` |
| `--d-viz-cat-3` | categorical | Slot 3 | `#eda100` / `#c98500` |
| `--d-viz-cat-4` | categorical | Slot 4 | `#008300` / `#008300` |
| `--d-viz-cat-5` | categorical | Slot 5 | `#4a3aa7` / `#9085e9` |
| `--d-viz-cat-6` | categorical | Slot 6 | `#e34948` / `#e66767` |
| `--d-viz-cat-7` | categorical | Slot 7 | `#e87ba4` / `#d55181` |
| `--d-viz-cat-8` | categorical | Slot 8 | `#eb6834` / `#d95926` |
| `--d-viz-neutral` | single | Every category past the eighth | `#8b95a3` / `#5d6773` |
| `--d-viz-surface` | single | Canvas ground | `#f5f6f8` / `#0e1116` |
| `--d-viz-ink` | single | Label ink | `#22272e` / `#d6dde8` |
| `--d-viz-link` | single | Default edge colour | `rgba(70,80,95,0.9)` / `rgba(150,165,185,0.9)` |
| `--d-viz-ramp-1` | ramp | Recency ramp, stop 1 of 5 | a 13-step blue ramp |
| `--d-viz-ramp-2` | ramp | Stop 2 | |
| `--d-viz-ramp-3` | ramp | Stop 3 | |
| `--d-viz-ramp-4` | ramp | Stop 4 | |
| `--d-viz-ramp-5` | ramp | Stop 5 | |

The ramp tokens run from low to high against the active surface: light to dark
in a light document, dark to light in a dark one. `recencyColor` tells the two
apart by the brightness of the first and last stop, and walks them so that newer
is darker for `'light'` and lighter for `'dark'`.

The palette watches `<html>` for changes to `class`, `data-theme`,
`data-flat` and `data-contrast`, then re-reads. A `computed()` that calls a
palette function re-runs on a theme switch.

## How it compares

- [`vue-force-graph`](https://www.npmjs.com/package/vue-force-graph) wraps
  force-graph as separate 2D and 3D components. This package is one component
  that switches mode and keeps positions, takes pre-resolved styles, and has a
  token-driven palette.
- [`force-graph`](https://github.com/vasturiano/force-graph) and
  [`3d-force-graph`](https://github.com/vasturiano/3d-force-graph) are what
  this package draws with. Use them directly outside Vue, or to reach options
  this component does not expose.

## Stability

The package is 0.x, so any minor release may break the API. Within that, each
export is stable or experimental. A breaking change to a stable export is
listed in the CHANGELOG under "Breaking". Any release may change or remove an
experimental export.

The experimental exports of `@osdlc/graph-canvas-vue`:

`GraphCanvasNode`, `GraphCanvasEdge`, `link`

The experimental exports of `@osdlc/graph-canvas-vue/palette`:

`link`

A test compares these lists with the `@experimental` tags in the source. The
node and edge shapes may gain required fields. `link` is the colour the
component uses when an edge names none, and few callers need it.

## Licence

`MIT OR Apache-2.0`, at your option. See [MIT](./LICENSE-MIT) and [Apache-2.0](./LICENSE-APACHE).
Contributions follow [CONTRIBUTING.md](CONTRIBUTING.md); report security problems as
[SECURITY.md](SECURITY.md) says. Design choices are in [docs/planning](docs/planning/README.md).
