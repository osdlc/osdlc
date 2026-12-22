// Build view models over a query, lay out a treemap, and answer the read API.
import { expect, test } from 'vitest'
import {
  LANGUAGE_SLOTS,
  codeTree,
  createDetailsClient,
  createModelHandler,
  createShardQuery,
  crossRepoView,
  languageSlot,
  layoutTreemap,
  levelView,
  librariesView,
  loadLinks,
  loadView,
  moduleTree,
  neighbourhoodGraph,
  packageView,
  packagesAt,
  packagesIndex,
  refOf,
  repoGraph,
  structureGraph,
  sumLoc,
  summaryView,
  toolsView,
} from '@osdlc/system-model-views'
import type {
  AspectRow,
  CrossRepoDependency,
  CrossRepoView,
  Dependency,
  DetailsClient,
  FetchJson,
  GraphEdge,
  GraphNode,
  GraphView,
  HandlerOptions,
  ImportUse,
  KindCount,
  LevelSpec,
  LevelView,
  LibrariesView,
  LibraryRow,
  ModelHandler,
  ModuleCell,
  NeighbourhoodOptions,
  PackageRow,
  PackageView,
  PackagesIndex,
  Ref,
  RepoRow,
  SummaryView,
  TaskRow,
  ToolRow,
  ToolUse,
  ToolsView,
  TreemapOptions,
  TreemapRect,
} from '@osdlc/system-model-views'
import { createInstanceQuery } from '../tests/support/query.ts'
import { instance } from './support.ts'

const query = createInstanceQuery(instance)

test('the page models read a query', async () => {
  const pkg: PackageView = (await packageView(query, 'pkg:npm/app'))!
  const deps: Dependency[] = pkg.dependsOn
  expect(deps.map((d) => d.target.label)).toEqual(['core'])
  expect(pkg.libraries.map((l) => l.target.label)).toEqual(['vue'])

  const index: PackagesIndex = await packagesIndex(query)
  const rows: PackageRow[] = index.areas.flatMap((a) => a.rows)
  expect(rows.map((r) => r.ref.label)).toEqual(['app', 'core'])

  const libraries: LibrariesView = await librariesView(query)
  const library: LibraryRow = libraries.ecosystems[0]!.rows[0]!
  expect(library.ref.label).toBe('vue')

  const tools: ToolsView = await toolsView(query)
  const tool: ToolRow = tools.rows[0]!
  expect(tool.ref.label).toBe('pnpm')

  const summary: SummaryView = await summaryView(query)
  const repo: RepoRow = summary.repos[0]!
  const count: KindCount = summary.kinds[0]!
  expect([repo.packages, count.count > 0]).toEqual([2, true])

  const cross: CrossRepoView = await crossRepoView(query)
  const none: CrossRepoDependency[] = cross.dependencies
  expect(none).toEqual([])

  const ref: Ref = refOf(instance.nodes[1]!)
  expect(ref).toEqual({ id: 'pkg:npm/app', kind: 'package', label: 'app' })
})

test('graphs and rollups', async () => {
  const g: GraphView = (await neighbourhoodGraph(query, 'pkg:npm/app'))!
  const options: NeighbourhoodOptions = { limit: 10 }
  expect(g.focus).toBe('pkg:npm/app')
  expect((await neighbourhoodGraph(query, 'pkg:npm/app', options))!.nodes.length).toBeGreaterThan(1)
  const node: GraphNode = g.nodes[0]!
  const edge: GraphEdge = g.edges[0]!
  expect([node.id, edge.rel].every(Boolean)).toBe(true)

  expect(repoGraph(await crossRepoView(query)).nodes.length).toBeGreaterThan(0)
  const structure = (await structureGraph(query, 'repo:github.com/acme/monorepo'))!
  expect(structure.nodes.length).toBeGreaterThan(0)

  const level: LevelSpec = { id: 'dir:packages', label: 'packages', dir: 'packages' }
  const rollup: LevelView = await levelView(query, level)
  expect(rollup.packages).toBe(2)
  const packages = await query.nodes({ kind: 'package' })
  expect(packagesAt(packages, level)).toHaveLength(2)
  const own = packages.map((p) => (p.props.loc as { own: Parameters<typeof sumLoc>[0][0] }).own)
  expect(sumLoc(own).logic).toBe(100)
  const aspect: AspectRow[] = []
  const tasks: TaskRow[] = []
  const tool: ToolUse[] = []
  const imports: ImportUse[] = []
  expect([aspect, tasks, tool, imports].flat()).toEqual([])
})

test('the treemap models lay out logic lines', async () => {
  const tree: ModuleCell = (await moduleTree(query, 'pkg:npm/core'))!
  expect(tree.logic).toBe(60)
  const whole = (await codeTree(query, {
    id: 'pkg:npm/core',
    label: 'core',
    dir: 'packages/core',
  }))!
  const options: TreemapOptions = { pad: 1 }
  const rects: TreemapRect[] = layoutTreemap(whole, 400, 300, options)
  expect(rects.length).toBeGreaterThan(0)
  expect(LANGUAGE_SLOTS).toContain('TypeScript')
  expect(languageSlot('TypeScript')).toBeGreaterThanOrEqual(0)
})

test('the handler answers the read API and the shard client reads it back', async () => {
  const options: HandlerOptions = {
    levels: [{ id: 'dir:packages', label: 'packages', dir: 'packages' }],
  }
  const handler: ModelHandler = createModelHandler(query, options)
  // A fetch function that asks the handler, as a server would.
  const fetchJson: FetchJson = async (url) =>
    handler(url.replace('https://example.test/model/', ''))
  const base = 'https://example.test/model'

  const remote = createShardQuery(base, fetchJson)
  expect((await remote.node('pkg:npm/app'))?.label).toBe('app')

  const client: DetailsClient = createDetailsClient(base, fetchJson)
  expect((await client.entity('pkg:npm/app'))?.dependsOn).toHaveLength(1)
  expect((await client.level('dir:packages'))?.packages).toBe(2)

  expect(await loadLinks(base, fetchJson)).toEqual({})
  expect(await loadView(base, 'missing', fetchJson)).toBeUndefined()
})
