# @osdlc/system-model-views

This package turns a system model into data that a page can show. You give it a query over the
model. It returns plain objects: a package page, a libraries list, a dependency graph, a code
treemap. It has no UI framework. The Vue components that draw these objects are in
`@osdlc/system-model-views-vue`.

Use it when you build a page, a report or a server that shows a system model. Do not use it for
the wire graph that `@osdlc/system-model` builds from manifests. The model it reads is the one in
`@osdlc/system-model-contract`. This package is a prototype. Every export is experimental.

## Install

```sh
npm install @osdlc/system-model-views
```

`pnpm add @osdlc/system-model-views` and `yarn add @osdlc/system-model-views` work too. It depends
on `@osdlc/system-model-contract`, and npm installs it.

ESM only. Node.js 22 or later, or a browser. It uses `fetch` only in the shard client, and you can
pass your own fetch function there.

## Use

Build a view model from any `SystemModelQuery`.

```ts
import type { SystemModelQuery } from '@osdlc/system-model-contract'
import { neighbourhoodGraph, packageView, packagesIndex } from '@osdlc/system-model-views'

declare const query: SystemModelQuery

const page = await packageView(query, 'pkg:npm/app')
page?.dependsOn.map((d) => d.target.label) // ['core']

const index = await packagesIndex(query)
index.total // the number of packages

const graph = await neighbourhoodGraph(query, 'pkg:npm/app') // nodes and edges to draw
```

Serve the read API from a query. The handler takes a path and returns the JSON for it.

```ts
import { createModelHandler } from '@osdlc/system-model-views'

const handler = createModelHandler(query)
const body = await handler('meta.json') // `undefined` means 404
```

Read the same API from a browser or a static site. `createShardQuery` returns a
`SystemModelQuery` over the files.

```ts
import { createShardQuery, packageView } from '@osdlc/system-model-views'

const remote = createShardQuery('/system-model-data/')
await packageView(remote, 'pkg:npm/app')
```

The files hold one element or one kind each, so this query cannot list the whole model. `nodes()`
needs a `kind`, and `edges()` needs `from` or `to`. `packagesIndex`, `librariesView`,
`crossRepoView`, `summaryView` and `structureGraph` read the whole model, so they throw over it. Run
them where the model is, and serve the result. `loadView(base, 'cross-repo')` reads the
`CrossRepoView` that the handler serves.

The code in `examples/` runs as part of the tests.

## Exports

All exports are from `@osdlc/system-model-views`.

Page models. Each takes a `SystemModelQuery` and returns a plain object, but for the helpers `refOf`,
`packagesAt` and `sumLoc`, which take model data:

- `packageView`: one package's page: tools, tasks, dependencies and imports. It is `undefined` for
  an id that is not a package.
- `packagesIndex`: every package, grouped by repo and area.
- `librariesView`: every library, with the packages that use it.
- `toolsView`: the tools in the model, with how many packages and repos use each.
- `crossRepoView`: dependencies that cross from one repo to another.
- `summaryView`: counts of repos and kinds.
- `levelView`: the rollup of one level: a repo, a directory or a package.
- `refOf`: a `Ref` (id, kind, label and repo) for a node.
- `packagesAt`: the packages at or below a level. It is a helper of `levelView`.
- `sumLoc`: adds line counts. It is a helper of `levelView`.

Graph models. Each returns a `GraphView` of nodes and edges:

- `neighbourhoodGraph`: the nodes around one focus. `NeighbourhoodOptions` sets the relations to
  follow and the limit.
- `repoGraph`: repos as a graph, from a `CrossRepoView`.
- `structureGraph`: one repo's structure.

Treemap models:

- `moduleTree`: the code of one package or repo as a tree of `ModuleCell`.
- `codeTree`: the code at one level as a tree.
- `layoutTreemap`: a squarified layout of a tree in a box. It returns `TreemapRect` items.
- `languageSlot`, `LANGUAGE_SLOTS`: the palette slot of each language.

Read API:

- `createShardQuery`: a `SystemModelQuery` over a static or served read API.
- `createDetailsClient`: a `DetailsClient` that fetches one element's details and level.
- `loadLinks`: the id-to-URL map that sits beside the shards.
- `loadView`: a whole-model view that the host wrote beside the shards.
- `createModelHandler`: answers the read API's paths from a query.
- `FetchJson`, `HandlerOptions`, `ModelHandler`: the function and option types.

Data shapes: `Ref`, `AspectRow`, `ToolUse`, `TaskRow`, `Dependency`, `PackageView`, `ImportUse`,
`ModuleCell`, `PackageRow`, `PackagesIndex`, `LibraryRow`, `LibrariesView`, `ToolRow`,
`ToolsView`, `KindCount`, `RepoRow`, `SummaryView`, `CrossRepoDependency`, `CrossRepoView`,
`LevelSpec`, `LevelView`, `GraphNode`, `GraphEdge`, `GraphView`, `TreemapRect`, `TreemapOptions`.

## Stability

Every export is experimental while the version is 0.x. A minor release may break any of them. The
CHANGELOG lists each break.

The experimental exports of `@osdlc/system-model-views`:

`AspectRow`, `CrossRepoDependency`, `CrossRepoView`, `Dependency`, `DetailsClient`, `FetchJson`, `GraphEdge`, `GraphNode`, `GraphView`, `HandlerOptions`, `ImportUse`, `KindCount`, `LANGUAGE_SLOTS`, `LevelSpec`, `LevelView`, `LibrariesView`, `LibraryRow`, `ModelHandler`, `ModuleCell`, `NeighbourhoodOptions`, `PackageRow`, `PackageView`, `PackagesIndex`, `Ref`, `RepoRow`, `SummaryView`, `TaskRow`, `ToolRow`, `ToolUse`, `ToolsView`, `TreemapOptions`, `TreemapRect`, `codeTree`, `createDetailsClient`, `createModelHandler`, `createShardQuery`, `crossRepoView`, `languageSlot`, `layoutTreemap`, `levelView`, `librariesView`, `loadLinks`, `loadView`, `moduleTree`, `neighbourhoodGraph`, `packageView`, `packagesAt`, `packagesIndex`, `refOf`, `repoGraph`, `structureGraph`, `sumLoc`, `summaryView`, `toolsView`

## Prior art

- [`@osdlc/system-model`](https://github.com/osdlc/osdlc/tree/main/packages/ts/system-model) is the
  wire graph. It has no view models and no query port. This package reads the richer model of
  `@osdlc/system-model-contract` instead.
- [`@osdlc/system-model-views-vue`](https://github.com/osdlc/osdlc/tree/main/packages/ts/system-model-views-vue)
  draws these models with Vue.
- [`d3-hierarchy`](https://www.npmjs.com/package/d3-hierarchy) has a squarified treemap layout. It
  knows nothing about a system model. `layoutTreemap` also folds cells that are too small to read.
- [`dependency-cruiser`](https://www.npmjs.com/package/dependency-cruiser) and
  [`madge`](https://www.npmjs.com/package/madge) report module dependencies from source. They do
  not offer view models over a model that other tools produced.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
