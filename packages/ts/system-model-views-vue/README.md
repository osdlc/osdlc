# @osdlc/system-model-views-vue

This package draws a system model with Vue 3. It has four components: a graph, a detail panel, an
overview page and a code treemap. It also has a treemap renderer that returns an SVG string, and a
custom element, `<system-model-graph>`, for pages that do not use Vue.

The components draw the view models of `@osdlc/system-model-views`. Use that package alone if you
need the data and not the drawing. This package is a prototype. Every export is experimental.

## Install

```sh
npm install @osdlc/system-model-views-vue vue
```

`pnpm add @osdlc/system-model-views-vue vue` and `yarn add @osdlc/system-model-views-vue vue` work
too. `vue` 3.5 or later is a peer dependency. The package depends on `@osdlc/system-model-views`
and `@osdlc/graph-canvas-vue`, and npm installs both.

ESM only. Node.js 22 or later for tooling. The components run in a browser.

## Use

Import the two stylesheets once. Then mount a component with a view model.

```ts
import '@osdlc/graph-canvas-vue/style.css'
import '@osdlc/system-model-views-vue/style.css'
```

```vue
<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { createShardQuery, neighbourhoodGraph, type GraphView } from '@osdlc/system-model-views'
import { ModelGraph } from '@osdlc/system-model-views-vue'

const graph = ref<GraphView>()
onMounted(async () => {
  graph.value = await neighbourhoodGraph(createShardQuery('/system-model-data/'), 'pkg:npm/app')
})
</script>

<template>
  <ModelGraph v-if="graph" :graph="graph" :height="480" />
</template>
```

Draw kinds of your own, and show an opened node yourself. A slot is a colour and a shape, so kinds
differ without colour too, and the legend draws both. The built-in kinds (`package`, `library`,
`tool`, `capability`, `repo`, `task`) keep looks of their own, some of which differ by colour alone
and match a slot's, so give every kind in the graph a slot. Two names are special until you give
them one: `repo` is drawn large, and `more` is a "+N more" node that cannot be opened. A caption is what the canvas writes under a
node whose label is long; the tip and the list keep the label.

```vue
<template>
  <ModelGraph
    :graph="graph"
    :kind-slots="{ decision: 0, task: 1, note: 2 }"
    :captions="{ 'decision:D-01': 'D-01' }"
    cross-label="crosses projects"
    @open="(id) => show(id)"
  />
</template>
```

A neighbourhood is drawn in layers, left to right, unless its links go round in a circle. Then it is
drawn around its focus. In a graph of more than 12 nodes, the 12 most linked are labelled at any
zoom, and the others when zoomed in or hovered.

The view is framed again when `graph` changes, until a person moves or zooms it. From then on it is
theirs, until the graph has other nodes or another focus.

The canvas takes no keyboard focus. **List**, in the corner of the graph, opens a list of its nodes,
where each node that can be opened is a button or a link.

Show the details of a selected element. The panel reads a `DetailsClient`.

```vue
<script setup lang="ts">
import { createDetailsClient } from '@osdlc/system-model-views'
import { EntityDetails } from '@osdlc/system-model-views-vue'

const client = createDetailsClient('/system-model-data/')
</script>

<template>
  <EntityDetails :client="client" id="pkg:npm/app" @select="(id) => console.log(id)" />
</template>
```

`EntityDetails` and `EntityOverview` load when `id` or `client` changes. Make the client once, not in
the template, where each render would make a new one and load again.

`theme` is `'light'` (the default) or `'dark'`. In these two components it sets the colours of the
treemap. Their text takes its colour from the page. Where the page sets the `--d-viz-*` tokens of
`@osdlc/graph-canvas-vue`, those decide the colours.

Draw a treemap as an SVG string. The entry has no Vue components, but it imports `@osdlc/graph-canvas-vue/palette`, which imports `vue`, so `vue` must be installed:

```ts
import { treemapSvg } from '@osdlc/system-model-views-vue/render/treemap-svg'

const svg = treemapSvg(moduleCell, { width: 640, height: 360, href: (cell) => `/p/${cell.name}/` })
```

The SVG has no element ids, so one page can hold several inline, each with its own `treemapVars`.

`href` is optional. A link is kept when it is relative or uses `http` or `https`. Any other scheme,
such as `javascript:`, is dropped. The same holds for the `links` of `ModelGraph` and
`<system-model-graph>`, and for `hrefOf`.

Use the custom element on a page that has no Vue. It bundles Vue and the graph renderer.

```html
<link rel="stylesheet" href="/node_modules/@osdlc/system-model-views-vue/dist/element/system-model-graph.css" />
<script type="module" src="/node_modules/@osdlc/system-model-views-vue/dist/element/system-model-graph.js"></script>

<system-model-graph data="/system-model-data/" node="pkg:npm/app" height="480"></system-model-graph>
```

The attributes are `data` (the base URL of the read API), `node` (the focus), `view` (`repos` for
the repo graph), `graph` (the name of a view that the host wrote) and `height` in pixels. The
element draws in dark colours while `<html>` has `data-theme="dark"`, and in light ones otherwise.
Where the page sets the `--d-viz-*` tokens of `@osdlc/graph-canvas-vue`, those decide the colours.
The files are the `./element` and `./element.css` entries of the package. The element is built in
`dist/element`, with a few chunks beside it that load on demand.

The code in `examples/` runs as part of the tests.

## Exports

### `@osdlc/system-model-views-vue`

- `ModelGraph`: draws a `GraphView`. Props: `graph`, `links` (element id to URL, opened by a click),
  `kindSlots` (your kinds, each with a slot counted from 0; the first 40 all differ from each other),
  `crossLabel` (what the legend calls an edge with `crossRepo`; `crosses repos` when unset),
  `captions` (element id to the text the canvas writes in place of the label), `height` and
  `theme`. Emits `open` with a node's id. With a listener for it, `links` is not
  followed, and `canOpen` (a function of the id) says which nodes it opens; all when unset.
- `EntityDetails`: the detail panel for one element. Props: `client`, `id`, `hrefOf` (where a
  capability links) and `theme`. Emits `select`.
- `EntityOverview`: the overview page for one element. Props: `client`, `id`, `hrefOf` and `theme`.
  Emits `select`.
- `ModuleTreemap`: draws a `ModuleCell` as a treemap. Props: `root`, `width`, `height` and `theme`.
  Emits `select`.

### `@osdlc/system-model-views-vue/render/treemap-svg`

This entry imports Vue through `@osdlc/graph-canvas-vue/palette`, so `vue` must be installed. It has no components.

- `treemapSvg`: renders a treemap as an SVG string. `TreemapSvgOptions` sets size, links and style.
- `treemapLegend`: the languages, and whether there is a nested package or repo, for a legend.
- `treemapVars`: the CSS custom properties of a theme.
- `standaloneTreemapStyle`: CSS for an SVG that is used as a file on its own.

### `@osdlc/system-model-views-vue/element`

This entry is the custom element, with Vue and the graph renderer bundled in.

- `defineSystemModelGraph`: defines `<system-model-graph>` once. Importing the module calls it.

### Stylesheets

- `@osdlc/system-model-views-vue/style.css`: the styles of the four components.
- `@osdlc/system-model-views-vue/element.css`: the stylesheet of the custom element.

## Stability

Every export is experimental while the version is 0.x. A minor release may break any of them. The
CHANGELOG lists each break. `ModelGraph` also inherits the experimental status of the node and edge
types in `@osdlc/graph-canvas-vue`.

The experimental exports of `@osdlc/system-model-views-vue`:

`EntityDetails`, `EntityOverview`, `ModelGraph`, `ModuleTreemap`

The experimental exports of `@osdlc/system-model-views-vue/render/treemap-svg`:

`TreemapSvgOptions`, `standaloneTreemapStyle`, `treemapLegend`, `treemapSvg`, `treemapVars`

The experimental exports of `@osdlc/system-model-views-vue/element`:

`defineSystemModelGraph`

## Prior art

- [`@osdlc/system-model-views`](https://github.com/osdlc/osdlc/tree/main/packages/ts/system-model-views)
  builds the data these components draw.
- [`@osdlc/graph-canvas-vue`](https://github.com/osdlc/osdlc/tree/main/packages/ts/graph-canvas-vue)
  draws the graph. This package depends on it.
- [`d3-hierarchy`](https://www.npmjs.com/package/d3-hierarchy) has a treemap layout and no
  components. [`vue-flow`](https://www.npmjs.com/package/@vue-flow/core) draws node graphs, and it
  knows nothing about a system model.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
