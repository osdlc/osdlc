/**
 * Fixed bugs, with a few guards on what the fixes must keep. The models follow the system pack: a package, a repo or a library can
 * be the source of an edge, a dependency can be declared in two scopes, and a workspace root's
 * package sits beside its members under the repo.
 */
import { describe, expect, it } from 'vitest'
import {
  SHARD_PATHS,
  type Edge,
  type Instance,
  type LocStats,
  type Node,
  type OnDemandResolver,
} from '@osdlc/system-model-contract'
import { combineInstances } from './support/combine.ts'
import { createInstanceQuery } from './support/query.ts'
import {
  codeTree,
  createDetailsClient,
  createModelHandler,
  createShardQuery,
  crossRepoView,
  layoutTreemap,
  levelView,
  librariesView,
  loadView,
  moduleTree,
  neighbourhoodGraph,
  repoGraph,
  structureGraph,
  packageView,
  packagesIndex,
  sumLoc,
  toolsView,
  type ModuleCell,
} from '../src/index.ts'

const instance = (nodes: Node[], edges: Edge[] = []): Instance => ({
  schema: 'system-model-instance/0',
  root: '/r',
  revision: 'r1',
  producedAt: '2026-11-02T00:00:00Z',
  producers: [],
  nodes,
  edges,
})
const repo = (id = 'repo:r', props: Node['props'] = {}, dir = ''): Node => ({
  id,
  kind: 'repo',
  label: id.replace(/^repo:/, ''),
  dir,
  props,
})
const pkg = (name: string, dir: string, props: Node['props'] = {}, parent = 'repo:r'): Node => ({
  id: `pkg:npm/${name}`,
  kind: 'package',
  label: name,
  parent,
  dir,
  props: { ecosystem: 'node', ...props },
})
const lib = (name: string): Node => ({
  id: `pkg:npm/${name}`,
  kind: 'library',
  label: name,
  props: { ecosystem: 'node' },
})
const mod = (path: string, logic: number, parent: string): Node => ({
  id: `module:${path}`,
  kind: 'module',
  label: path.slice(path.lastIndexOf('/') + 1),
  parent,
  props: { path, language: 'TypeScript', role: 'source', logic, lines: logic },
})
const edge = (from: string, to: string, rel: string, props: Edge['props'] = {}): Edge => ({
  from,
  to,
  rel,
  props,
  evidence: [],
})
const stats = (logic: number, byRole: LocStats['byRole'] = []): LocStats => ({
  files: 1,
  logic,
  boilerplate: 0,
  comment: 0,
  doc: 0,
  blank: 0,
  byLanguage: [{ language: 'TypeScript', logic }],
  byRole,
})
const loc = (logic: number) => ({ loc: { own: stats(logic), total: stats(logic) } })
const query = (nodes: Node[], edges: Edge[] = [], resolvers: OnDemandResolver[] = []) =>
  createInstanceQuery(instance(nodes, edges), resolvers)

describe('packageView', () => {
  it('is undefined for an element that is not a package', async () => {
    const q = query([repo(), pkg('a', 'a'), lib('zod')])
    expect(await packageView(q, 'pkg:npm/zod')).toBeUndefined()
    expect(await packageView(q, 'repo:r')).toBeUndefined()
    expect((await packageView(q, 'pkg:npm/a'))?.ref.label).toBe('a')
  })

  it('counts a user as elsewhere only when its repo differs, found through its parent too', async () => {
    const { parent: _, ...lost } = pkg('lost', 'lost')
    const q = query(
      [
        repo(),
        repo('repo:s'),
        pkg('a', 'a'),
        pkg('b', 'b'),
        pkg('c', 'c', {}, 'repo:s'),
        lib('a-id'),
        lib('d'),
        lost,
      ],
      [
        edge('pkg:npm/lost', 'pkg:npm/a-id', 'depends_on'),
        edge('pkg:npm/a', 'pkg:npm/a-id', 'alias_of'),
        edge('pkg:npm/b', 'pkg:npm/a-id', 'depends_on'),
        edge('pkg:npm/c', 'pkg:npm/a-id', 'depends_on'),
        // A library's own dependency: no package in any repo.
        edge('pkg:npm/d', 'pkg:npm/a-id', 'depends_on'),
      ],
    )
    const v = (await packageView(q, 'pkg:npm/a'))!
    expect(v.usedByElsewhere.map((u) => u.source.label)).toEqual(['c'])
    const { parent: __, ...nowhere } = pkg('a', 'a')
    const unknown = query(
      [repo(), nowhere, pkg('b', 'b'), lib('a-id')],
      [
        edge('pkg:npm/a', 'pkg:npm/a-id', 'alias_of'),
        edge('pkg:npm/b', 'pkg:npm/a-id', 'depends_on'),
      ],
    )
    expect((await packageView(unknown, 'pkg:npm/a'))!.usedByElsewhere).toEqual([])
  })

  it('leaves out what a package imports from and calls in itself', async () => {
    const a = 'pkg:npm/a'
    const q = query(
      [repo('repo:r', { codeIndex: { calls: 9 } }), pkg('a', 'a'), pkg('b', 'b')],
      [
        edge(a, a, 'imports', { modules: 4, sites: 4 }),
        edge(a, 'pkg:npm/b', 'imports', { modules: 1, sites: 1 }),
        edge('pkg:npm/b', a, 'imports', { modules: 2, sites: 2 }),
        edge(a, a, 'calls', { calls: 7, modules: 1 }),
        edge(a, 'pkg:npm/b', 'calls', { calls: 1, modules: 1 }),
        edge('pkg:npm/b', a, 'calls', { calls: 1, modules: 1 }),
      ],
    )
    const v = (await packageView(q, a))!
    expect(v.imports!.map((i) => i.target.label)).toEqual(['b'])
    expect(v.importedBy!.map((i) => i.source.label)).toEqual(['b'])
    expect(v.calls!.map((i) => i.target.label)).toEqual(['b'])
    expect(v.calledBy!.map((i) => i.source.label)).toEqual(['b'])
  })
})

describe('a dependency in two scopes, one of them dev', () => {
  it.each([[['peer', 'dev']], [['dev', 'peer']]])('is not reported as dev: %j', async (scopes) => {
    const q = query(
      [repo('repo:r', { codeIndex: {} }), pkg('a', 'a'), lib('vue')],
      [
        ...scopes.map((scope) => edge('pkg:npm/a', 'pkg:npm/vue', 'depends_on', { scope })),
        edge('pkg:npm/a', 'pkg:npm/vue', 'imports', { modules: 1, sites: 1 }),
      ],
    )
    expect((await packageView(q, 'pkg:npm/a'))!.imports![0]).toMatchObject({
      declared: 'self',
      scope: 'peer',
    })
  })
})

describe('a dependency declared by the root package', () => {
  it('counts in its own repo only, though the packages have no `repo` prop', async () => {
    const index = { codeIndex: {} }
    const declared = async (extra: Node[]) => {
      const q = query(
        [repo('repo:r', index), pkg('a', 'a'), lib('zod'), ...extra],
        [
          edge('pkg:npm/root', 'pkg:npm/zod', 'depends_on', { scope: 'dev' }),
          edge('pkg:npm/a', 'pkg:npm/zod', 'imports', { modules: 1, sites: 1 }),
        ],
      )
      return (await packageView(q, 'pkg:npm/a'))!.imports![0]!.declared
    }
    expect(await declared([pkg('root', '')])).toBe('ancestor')
    expect(await declared([repo('repo:s'), pkg('root', '', {}, 'repo:s')])).toBe('undeclared')
  })

  it('reaches a package of a nested repo below it', async () => {
    const q = query(
      [
        repo(),
        repo('repo:n', { codeIndex: {} }, 'vendor/n'),
        pkg('root', ''),
        pkg('in', 'vendor/n/in', {}, 'repo:n'),
        lib('zod'),
      ],
      [
        edge('pkg:npm/root', 'pkg:npm/zod', 'depends_on', { scope: 'dev' }),
        edge('pkg:npm/in', 'pkg:npm/zod', 'imports', { modules: 1, sites: 1 }),
      ],
    )
    expect((await packageView(q, 'pkg:npm/in'))!.imports![0]!.declared).toBe('ancestor')
  })
})

describe('a task the query names but does not hold', () => {
  it('is a row with an unknown task, as in a level rollup', async () => {
    const q = query([repo(), pkg('a', 'a')], [edge('task:gone', 'pkg:npm/a', 'targets')])
    expect((await packageView(q, 'pkg:npm/a'))!.tasks).toEqual([
      {
        task: { id: 'task:gone', kind: 'unknown', label: 'task:gone' },
        runner: 'unknown',
        runs: '',
        service: false,
        executes: 'local',
        parameters: [],
        requires: [],
      },
    ])
  })
})

describe('a dependency declared in two scopes', () => {
  const q = query(
    [repo(), pkg('a', 'a'), pkg('b', 'b'), pkg('c', 'c'), lib('vue'), lib('zod')],
    [
      edge('pkg:npm/a', 'pkg:npm/vue', 'depends_on', { scope: 'peer', range: '^3' }),
      edge('pkg:npm/a', 'pkg:npm/vue', 'depends_on', { scope: 'dev', range: '^3' }),
      edge('pkg:npm/a', 'pkg:npm/b', 'depends_on', { scope: 'peer', range: '*' }),
      edge('pkg:npm/a', 'pkg:npm/b', 'depends_on', { scope: 'dev', range: '*' }),
      edge('pkg:npm/a', 'pkg:npm/c', 'depends_on', { scope: 'prod', range: '*' }),
    ],
  )

  it('is one user of the library and one dependency of the package', async () => {
    const vue = (await librariesView(q)).ecosystems[0]!.rows.find((r) => r.ref.label === 'vue')!
    expect(vue.usedBy.map((r) => r.label)).toEqual(['a'])
    const row = (await packagesIndex(q)).areas.flatMap((a) => a.rows)[0]!
    expect([row.ref.label, row.deps, row.libraries]).toEqual(['a', 2, 1])
  })

  it('is one neighbour in the graph, against the limit too', async () => {
    const g = (await neighbourhoodGraph(q, 'pkg:npm/a', { out: ['depends_on'], limit: 2 }))!
    expect(g.edges.map((e) => e.target)).toEqual([
      'pkg:npm/vue',
      'pkg:npm/b',
      'more:pkg:npm/a:out:depends_on',
    ])
    expect(g.nodes.at(-1)).toMatchObject({ label: '+1 more', more: 1 })
  })
})

describe('crossRepoView', () => {
  it('counts dependencies of packages only: a library has no repo to link', async () => {
    const q = query(
      [
        repo('repo:r'),
        repo('repo:s'),
        pkg('a', 'a', { repo: 'repo:r' }),
        pkg('b', 'b', { repo: 'repo:s' }, 'repo:s'),
        lib('a-id'),
        lib('d'),
      ],
      [
        edge('pkg:npm/a', 'pkg:npm/a-id', 'alias_of', { basis: 'consumed' }),
        edge('pkg:npm/b', 'pkg:npm/a-id', 'depends_on'),
        edge('pkg:npm/d', 'pkg:npm/a-id', 'depends_on'),
      ],
    )
    const v = await crossRepoView(q)
    expect(v.links.map((l) => [l.from.id, l.to.id, l.count])).toEqual([['repo:s', 'repo:r', 1]])
    expect(v.dependencies.map((d) => d.from.label)).toEqual(['b'])
  })
})

describe('crossRepoView on packages with no `repo` prop', () => {
  const q = (props: Node['props']) =>
    query(
      [
        repo('repo:r'),
        repo('repo:s'),
        pkg('a', 'a'),
        pkg('b', 'b', props, 'repo:s'),
        pkg('c', 'c'),
        lib('a-id'),
      ],
      [
        edge('pkg:npm/a', 'pkg:npm/a-id', 'alias_of'),
        edge('pkg:npm/b', 'pkg:npm/a-id', 'depends_on', { scope: 'peer' }),
        edge('pkg:npm/b', 'pkg:npm/a-id', 'depends_on', { scope: 'dev' }),
        edge('pkg:npm/c', 'pkg:npm/a-id', 'depends_on'),
      ],
    )

  it.each([
    ['neither end has it', {}],
    ['only the user has it', { repo: 'repo:s' }],
  ])('finds the repos through the parents when %s, and counts two scopes once', async (_, p) => {
    const v = await crossRepoView(q(p))
    expect(v.links.map((l) => [l.from.id, l.to.id, l.count])).toEqual([['repo:s', 'repo:r', 1]])
    expect(v.dependencies.map((d) => [d.from.label, d.scope])).toEqual([
      ['b', 'peer'],
      ['b', 'dev'],
    ])
  })
})

describe('crossRepoView sources, mirrors and links', () => {
  const a = 'pkg:npm/a'
  const b = 'pkg:npm/b'

  it('counts each identity a package depends on, and finds mirrors through the parents', async () => {
    const q = query(
      [
        repo('repo:r'),
        repo('repo:s'),
        pkg('a', 'a'),
        pkg('a2', 'a2'),
        pkg('copy', 'copy', {}, 'repo:s'),
        pkg('b', 'b', {}, 'repo:s'),
        lib('a-id'),
        lib('a2-id'),
      ],
      [
        edge(a, 'pkg:npm/a-id', 'alias_of'),
        edge('pkg:npm/copy', 'pkg:npm/a-id', 'alias_of'),
        edge('pkg:npm/a2', 'pkg:npm/a2-id', 'alias_of'),
        edge(b, 'pkg:npm/a-id', 'depends_on'),
        edge(b, 'pkg:npm/a2-id', 'depends_on'),
      ],
    )
    const v = await crossRepoView(q)
    expect(v.links.map((l) => [l.from.id, l.to.id, l.count])).toEqual([['repo:s', 'repo:r', 2]])
    expect(v.mirrors.map((m) => m.sources.map((s) => s.label))).toEqual([['a', 'copy']])
  })

  it('links nothing to a package that is in no repo', async () => {
    const { parent: _, ...lost } = pkg('b', 'b')
    for (const [source, user] of [
      [a, b],
      [b, a],
    ] as const) {
      const v = await crossRepoView(
        query(
          [repo(), pkg('a', 'a'), lost, lib('x')],
          [edge(source, 'pkg:npm/x', 'alias_of'), edge(user, 'pkg:npm/x', 'depends_on')],
        ),
      )
      expect([v.links, v.dependencies]).toEqual([[], []])
    }
    const both = [edge(a, 'pkg:npm/x', 'alias_of'), edge(b, 'pkg:npm/x', 'alias_of')]
    const v = await crossRepoView(query([repo(), pkg('a', 'a'), lost, lib('x')], both))
    expect(v.mirrors).toEqual([])
  })

  it('takes only packages as sources, and skips an alias of a node that is not there', async () => {
    const service: Node = { id: 'svc:x', kind: 'service', label: 'x', props: { repo: 'repo:s' } }
    const q = query(
      [repo(), repo('repo:s'), pkg('a', 'a'), pkg('b', 'b', {}, 'repo:s'), service, lib('a-id')],
      [
        edge(a, 'pkg:npm/a-id', 'alias_of'),
        edge('svc:x', 'pkg:npm/a-id', 'alias_of'),
        edge('pkg:npm/gone', 'pkg:npm/a-id', 'alias_of'),
        edge(a, 'pkg:npm/gone-id', 'alias_of'),
        edge(b, 'pkg:npm/gone-id', 'depends_on'),
      ],
    )
    const v = await crossRepoView(q)
    expect([v.mirrors, v.dependencies]).toEqual([[], []])
    expect((await packageView(q, a))!.mirrors).toEqual([])
    const row = (await librariesView(q)).ecosystems[0]!.rows[0]!
    expect(row.sources.map((s) => s.label)).toEqual(['a'])
  })

  it('gives repoGraph a node for a linked repo that is nested in another', async () => {
    const q = query(
      [
        repo(),
        repo('repo:n', {}, 'vendor/n'),
        pkg('a', 'a'),
        pkg('b', 'vendor/n/b', {}, 'repo:n'),
        lib('a-id'),
      ],
      [edge(a, 'pkg:npm/a-id', 'alias_of'), edge(b, 'pkg:npm/a-id', 'depends_on')],
    )
    const g = repoGraph(await crossRepoView(q))
    expect(g.edges.map((e) => [e.source, e.target])).toEqual([['repo:n', 'repo:r']])
    expect(g.nodes.map((n) => [n.id, n.label])).toEqual([
      ['repo:r', 'r'],
      ['repo:n', 'n'],
    ])
  })
})

describe('neighbourhoodGraph', () => {
  const q = query(
    [repo(), pkg('a', 'a'), pkg('b', 'b'), lib('a-id'), lib('zod')],
    [
      edge('pkg:npm/a', 'pkg:npm/a-id', 'alias_of'),
      edge('pkg:npm/a', 'pkg:npm/zod', 'depends_on'),
      edge('pkg:npm/b', 'pkg:npm/a-id', 'depends_on'),
    ],
  )

  it.each([
    ['alias_of is not followed out', { out: ['depends_on'] }],
    ['the identity is past the limit', { limit: 0 }],
  ])('draws no edge to a node it leaves out when %s', async (_, opts) => {
    const g = (await neighbourhoodGraph(q, 'pkg:npm/a', opts))!
    const ids = new Set(g.nodes.map((n) => n.id))
    expect(g.edges.filter((e) => !ids.has(e.source) || !ids.has(e.target))).toEqual([])
  })

  it('draws an edge once when the focus uses its own identity or names it twice', async () => {
    const own = query(
      [repo(), pkg('a', 'a'), pkg('b', 'b'), lib('a-id')],
      [
        edge('pkg:npm/a', 'pkg:npm/a-id', 'alias_of'),
        edge('pkg:npm/a', 'pkg:npm/a-id', 'alias_of'),
        edge('pkg:npm/a', 'pkg:npm/a-id', 'depends_on'),
        edge('pkg:npm/b', 'pkg:npm/a-id', 'depends_on'),
      ],
    )
    const g = (await neighbourhoodGraph(own, 'pkg:npm/a'))!
    expect(g.edges.map((e) => `${e.source} ${e.rel} ${e.target}`)).toEqual([
      'pkg:npm/a depends_on pkg:npm/a-id',
      'pkg:npm/a alias_of pkg:npm/a-id',
      'pkg:npm/b depends_on pkg:npm/a-id',
    ])
  })

  it("follows the identity's users only when depends_on is followed in", async () => {
    const labels = async (opts = {}) =>
      (await neighbourhoodGraph(q, 'pkg:npm/a', opts))!.nodes.map((n) => n.label)
    expect(await labels()).toContain('b')
    expect(await labels({ in: ['contains'] })).not.toContain('b')
  })
})

describe('levelView', () => {
  const at = (q: ReturnType<typeof query>, dir: string, r?: string) =>
    levelView(q, { id: dir, label: dir, dir, ...(r ? { repo: r } : {}) })

  it('finds the packages of a single-repo model when the level names the repo', async () => {
    const q = query([repo(), pkg('a', 'packages/a'), pkg('b', 'other/b')])
    expect((await at(q, 'packages', 'repo:r')).packages).toBe(1)
  })

  it('does not count a nested repo again at the workspace root', async () => {
    const q = query([
      repo('repo:r', loc(100)),
      repo('repo:nested', loc(40), 'vendor/nested'),
      repo('repo:s', loc(5)),
    ])
    expect((await at(q, '')).loc?.logic).toBe(105)
  })

  it('counts a task or a capability of two packages once', async () => {
    const q = query(
      [
        repo(),
        pkg('a', 'a'),
        pkg('b', 'b'),
        {
          id: 'task:lint',
          kind: 'task',
          label: 'lint',
          props: { runner: 'moon', persistent: { value: true }, executes: 'remote' },
        },
        { id: 'cap:C-0001', kind: 'capability', label: 'pay', props: {} },
      ],
      [
        edge('task:lint', 'pkg:npm/a', 'targets'),
        edge('task:lint', 'pkg:npm/b', 'targets'),
        edge('pkg:npm/a', 'cap:C-0001', 'realizes'),
        edge('pkg:npm/b', 'cap:C-0001', 'realizes'),
      ],
    )
    const v = await at(q, '')
    expect(v.tasks).toMatchObject({
      total: 1,
      services: 1,
      ci: 1,
      byRunner: [{ runner: 'moon', count: 1 }],
    })
    expect(v.capabilities).toBe(1)
  })
})

describe('sumLoc', () => {
  it('keeps the roles in the order of the file groups', () => {
    const role = (r: string) => ({ role: r, files: 1, lines: 1 })
    const sum = sumLoc([
      stats(1, [role('source'), role('docs')]),
      stats(1, [role('source'), role('tests'), role('docs'), role('generated')]),
    ])
    expect(sum.byRole.map((r) => r.role)).toEqual(['source', 'tests', 'docs', 'generated'])
  })
})

describe('codeTree in a workspace whose root is a package', () => {
  // As manifests give it: the root package and its members are all children of the repo.
  const nodes = [
    repo('repo:r', loc(65)),
    pkg('root', '', loc(5)),
    pkg('a', 'packages/a', loc(40)),
    pkg('b', 'packages/b', loc(20)),
    mod('scripts/x.ts', 5, 'pkg:npm/root'),
    mod('packages/a/a.ts', 40, 'pkg:npm/a'),
    mod('packages/b/b.ts', 20, 'pkg:npm/b'),
  ]
  const flat = (c: ModuleCell | undefined): string[] =>
    (c?.children ?? []).flatMap((k) => (k.children ? flat(k) : [`${k.kind} ${k.path}`]))
  const all = ['package packages/a', 'package packages/b', 'module scripts/x.ts']

  it('draws the members at the repo, whichever way the level names it', async () => {
    const q = query(nodes)
    for (const level of [
      { id: 'r', label: 'r', repo: 'repo:r', dir: '' },
      { id: 'r', label: 'r', dir: '' },
    ]) {
      const t = await codeTree(q, level)
      expect(flat(t)).toEqual(all)
      expect(t!.logic).toBe(65)
    }
    expect(flat(await moduleTree(q, 'repo:r'))).toEqual(all)
  })

  it('draws the members of a directory, whichever way the level names the repo', async () => {
    const q = query(nodes)
    for (const level of [
      { id: 'd', label: 'packages', repo: 'repo:r', dir: 'packages' },
      { id: 'd', label: 'packages', dir: 'packages' },
    ])
      expect(flat(await codeTree(q, level))).toEqual(all.slice(0, 2))
  })

  it("keeps the root package's own tree to its own modules", async () => {
    expect(flat(await moduleTree(query(nodes), 'pkg:npm/root'))).toEqual(['module scripts/x.ts'])
  })

  it('has no tree for an element that is neither a package nor a repo', async () => {
    expect(await moduleTree(query([...nodes, lib('vue')]), 'pkg:npm/vue')).toBeUndefined()
  })

  it('keeps two repos apart when their packages have no `repo` prop', async () => {
    const q = query([...nodes, repo('repo:s', loc(7)), pkg('c', 'packages/c', loc(7), 'repo:s')])
    const only = ['package packages/c']
    expect(flat(await moduleTree(q, 'repo:s'))).toEqual(only)
    const v = await levelView(q, { id: 's', label: 's', repo: 'repo:s', dir: '' })
    expect([v.packages, v.loc?.logic, flat(v.modules)]).toEqual([1, 7, only])
    expect((await structureGraph(q, 'repo:s')).nodes.map((n) => n.label)).toEqual(['c'])
  })

  it('draws a nested repo as one block at its directory', async () => {
    const nested = [
      ...nodes,
      repo('repo:n', loc(30), 'vendor/n'),
      pkg('in', 'vendor/n/in', loc(10), 'repo:n'),
      repo('repo:deep', loc(5), 'vendor/n/deep'),
      repo('repo:in-a', loc(5), 'packages/a/sub'),
    ]
    const block = 'package vendor/n'
    const at = (dir: string) => ({ id: 'l', label: 'l', repo: 'repo:r', dir })
    const t = await codeTree(query(nested), at(''))
    expect(flat(t)).toEqual([all[0], all[1], block, all[2]])
    expect(t!.logic).toBe(95)
    expect(flat(await codeTree(query(nested), at('vendor')))).toEqual([block])
  })

  it('counts a nested repo with a package at its root once, as the package', async () => {
    const both = [
      ...nodes,
      repo('repo:n', loc(30), 'vendor/n'),
      pkg('n', 'vendor/n', loc(30)),
      // Under the outer repo, but inside the nested one's directory: in its block already.
      pkg('in', 'vendor/n/in', loc(10)),
    ]
    const t = await moduleTree(query(both), 'repo:r')
    expect(t!.logic).toBe(95)
    expect(t!.children!.find((c) => c.name === 'vendor')!.children).toMatchObject([
      { path: 'vendor/n', ref: { kind: 'package' } },
    ])
  })

  it('leaves out a package that a nested repo already covers', async () => {
    const q = query([
      ...nodes,
      repo('repo:n', loc(30), 'vendor/n'),
      pkg('in', 'vendor/n/in', loc(10)),
    ])
    expect((await moduleTree(q, 'repo:r'))!.logic).toBe(95)
  })

  it('draws the packages in a nested repo that has no counts of its own', async () => {
    const n = repo('repo:n', {}, 'vendor/n')
    const q = query([
      ...nodes,
      n,
      pkg('in', 'vendor/n/in', loc(10)),
      pkg('own', 'vendor/n/own', loc(4), 'repo:n'),
      mod('vendor/n/n.ts', 2, 'repo:n'),
    ])
    expect((await moduleTree(q, 'repo:r'))!.logic).toBe(81)
  })

  it('draws a repo nested in a nested repo, and one with no counts inside another', async () => {
    const inner = [repo('repo:n', loc(12), 'vendor/n'), repo('repo:d', loc(10), 'vendor/n/d')]
    const t = await moduleTree(
      query([...nodes, ...inner, mod('vendor/n/n.ts', 2, 'repo:n')]),
      'repo:n',
    )
    expect(flat(t)).toEqual(['package vendor/n/d', 'module vendor/n/n.ts'])
    // Listed inner first, each reached through the one around it.
    const bare = [
      { ...repo('repo:d', {}, 'vendor/n/d'), parent: 'repo:n' },
      { ...repo('repo:n', {}, 'vendor/n'), parent: 'repo:r' },
      mod('vendor/n/d/d.ts', 3, 'repo:d'),
    ]
    expect((await moduleTree(query([...nodes, ...bare]), 'repo:r'))!.logic).toBe(68)
  })

  it('draws the modules of a nested repo that has counts only inside its block', async () => {
    const n = [repo('repo:n', loc(30), 'vendor/n'), mod('vendor/n/n.ts', 30, 'repo:n')]
    const t = await moduleTree(query([...nodes, ...n]), 'repo:r')
    expect(flat(t)).toContain('package vendor/n')
    expect(flat(t)).not.toContain('module vendor/n/n.ts')
  })

  it('does not read the parents of every package when there is one root repo', async () => {
    const q = query([...nodes, pkg('kid', 'packages/b/kid', {}, 'pkg:npm/b')])
    const asked: string[] = []
    const counting = { ...q, node: (id: string) => (asked.push(id), q.node(id)) }
    const v = await levelView(counting, { id: 'r', label: 'r', repo: 'repo:r', dir: '' })
    expect(v.packages).toBe(4)
    expect(asked).not.toContain('pkg:npm/b')
  })

  it('draws a level that names a nested repo without the packages around or beside it', async () => {
    const level = { id: 'n', label: 'n', repo: 'repo:n', dir: 'vendor/n' }
    const n = [
      { ...repo('repo:n', {}, 'vendor/n'), parent: 'repo:r' },
      pkg('v', 'vendor', loc(30)),
      mod('vendor/n/n.ts', 2, 'repo:n'),
    ]
    expect(flat(await codeTree(query([...nodes, ...n]), level))).toEqual(['module vendor/n/n.ts'])
    // Another root repo with a package at the same path.
    const s = [
      pkg('n', 'vendor/n', loc(2)),
      repo('repo:s'),
      pkg('s', 'vendor/n', loc(5), 'repo:s'),
      mod('vendor/n/s.ts', 5, 'pkg:npm/s'),
    ]
    for (const model of [
      [...nodes, ...n, ...s],
      [...s, ...n, ...nodes],
    ]) {
      const v = await levelView(query(model), level)
      expect([v.packages, flat(v.modules)]).toEqual([1, ['module vendor/n/n.ts']])
    }
  })

  it('goes by the `repo` prop where there is one, also for a nested repo', async () => {
    const q = query([
      repo('repo:r', loc(5)),
      { ...repo('repo:n', loc(5), 'vendor/n'), parent: 'repo:r' },
      pkg('in', 'vendor/n/in', { repo: 'repo:r', ...loc(5) }, 'repo:n'),
    ])
    const at = (r: string) => levelView(q, { id: 'l', label: 'l', repo: r, dir: 'vendor/n' })
    expect([(await at('repo:r')).packages, (await at('repo:n')).packages]).toEqual([1, 0])
    expect((await structureGraph(q, 'repo:r')).nodes.map((n) => n.label)).toEqual(['in'])
    expect((await structureGraph(q, 'repo:n')).nodes).toEqual([])
  })

  it('takes the counts of a nested repo that owns the level', async () => {
    const q = query([repo(), repo('repo:n', loc(9), 'vendor/n'), pkg('i', 'vendor/n/i', loc(3))])
    const v = await levelView(q, { id: 'n', label: 'n', repo: 'repo:n', dir: 'vendor/n' })
    expect(v.loc).toMatchObject({ logic: 9, basis: 'tree' })
    const bare = query([repo(), repo('repo:n', loc(9), 'vendor/n'), pkg('n', 'vendor/n')])
    const n = { id: 'n', label: 'n', repo: 'repo:n' }
    expect((await levelView(bare, { ...n, dir: 'vendor/n' })).loc?.logic).toBe(9)
    expect((await levelView(bare, { ...n, dir: 'vendor/n/src' })).loc).toBeUndefined()
  })

  it('reads the root of a repo that was walked itself, though another holds a copy', async () => {
    const outer = instance([
      repo('repo:o', loc(100)),
      { ...repo('repo:n', loc(40), 'vendor/n'), parent: 'repo:o' },
      mod('vendor/n/n.ts', 10, 'repo:n'),
    ])
    const inner = instance([
      repo('repo:n', loc(40)),
      pkg('top', '', loc(40), 'repo:n'),
      pkg('i', 'packages/i', loc(30), 'repo:n'),
      mod('n.ts', 10, 'pkg:npm/top'),
    ])
    // The combined model keeps the first node of the two.
    for (const parts of [
      [outer, inner],
      [inner, outer],
    ]) {
      const q = createInstanceQuery(combineInstances(parts))
      const v = await levelView(q, { id: 'n', label: 'n', repo: 'repo:n', dir: '' })
      expect([v.packages, v.loc, v.modules?.logic]).toMatchObject([2, { logic: 40 }, 40])
      expect((await moduleTree(q, 'pkg:npm/top?repo=n'))?.logic).toBe(10)
      expect((await moduleTree(q, 'repo:n'))?.logic).toBe(40)
    }
  })

  it('places a repo nested in such a repo at its path there, and guesses for none', async () => {
    const m = (dir: string, parent?: string) => ({
      ...repo('repo:m', loc(25), dir),
      ...(parent ? { parent } : {}),
    })
    const n = (parent?: string) => ({
      ...repo('repo:n', loc(65), 'vendor/n'),
      ...(parent ? { parent } : {}),
    })
    const own = [repo('repo:n', loc(65)), pkg('top', '', loc(65), 'repo:n')]
    const file = mod('n.ts', 40, 'pkg:npm/top')
    const tree = async (outer: Node[], inner: Node[], r: string, dir = '') =>
      codeTree(createInstanceQuery(combineInstances([instance(outer), instance(inner)])), {
        id: 'l',
        label: 'l',
        repo: r,
        dir,
      })
    const o = repo('repo:o', loc(90))
    // Both name their parents: m is at vendor/n/m in one walk, and at m in the other.
    const deep = [o, n('repo:o'), m('vendor/n/m', 'repo:n')]
    const inner = [...own, m('m', 'repo:n'), file]
    expect(flat(await tree(deep, inner, 'repo:n'))).toEqual(['module n.ts', 'package m'])
    expect(flat(await tree(deep, inner, 'repo:n', 'm'))).toEqual(['package m'])
    // m names none, and is beside n: not in it.
    expect(flat(await tree([o, n(), m('vendor/m')], [...own, file], 'repo:n'))).toEqual([
      'module n.ts',
    ])
    // m names none, and is in n only: not in the outer repo.
    const beside = [o, n(), mod('third/m/x.ts', 10, 'repo:o')]
    const third = [...own, m('third/m'), file]
    expect(flat(await tree(beside, third, 'repo:o', 'third'))).toEqual(['module third/m/x.ts'])
  })

  it('draws one copy of a repo that two walks hold', async () => {
    const holds = (r: string) =>
      instance([
        repo(r, loc(40)),
        { ...repo('repo:n', loc(40), 'vendor/n'), parent: r },
        mod('vendor/n/n.ts', 40, 'repo:n'),
      ])
    const q = createInstanceQuery(combineInstances([holds('repo:o'), holds('repo:p')]))
    const t = await codeTree(q, { id: 'n', label: 'n', repo: 'repo:n', dir: 'vendor/n' })
    expect(t!.logic).toBe(40)
  })

  it('goes by what a nested repo holds, not by its parents, for the walk it is read from', async () => {
    const holds = (r: string, dir: string) =>
      instance([
        repo(r, loc(40)),
        { ...repo('repo:n', loc(40), dir), parent: r },
        mod(`${dir}/n.ts`, 40, 'repo:n'),
      ])
    const level = (dir: string) => ({ id: 'n', label: 'n', repo: 'repo:n', dir })
    // The same repo at two paths.
    const two = combineInstances([holds('repo:o', 'vendor/n'), holds('repo:p', 'libs/n')])
    for (const dir of ['vendor/n', 'libs/n'])
      expect((await codeTree(createInstanceQuery(two), level(dir)))?.logic).toBe(40)
    // The repo around it is nested in a third.
    const p = instance([repo('repo:p'), { ...repo('repo:o', {}, 'x/o'), parent: 'repo:p' }])
    const q = createInstanceQuery(combineInstances([p, holds('repo:o', 'vendor/n')]))
    expect((await codeTree(q, level('vendor/n')))?.logic).toBe(40)
    expect((await moduleTree(q, 'repo:n'))?.logic).toBe(40)
  })

  it('reads a nested repo from one walk, that of its parents first', async () => {
    const level = (dir: string) => ({ id: 'n', label: 'n', repo: 'repo:n', dir })
    const walk = (r: string, extra: Node[]) =>
      instance([
        repo(r),
        { ...repo('repo:n', loc(5), 'libs'), parent: r },
        mod('libs/n.ts', 5, 'repo:n'),
        ...extra,
      ])
    // Two revisions of n: the node, and so its counts, are of the first.
    const two = [walk('repo:p', []), walk('repo:o', [pkg('c', 'libs/c', loc(7), 'repo:n')])]
    const v = await levelView(createInstanceQuery(combineInstances(two)), level('libs'))
    expect([v.loc?.logic, v.modules?.logic]).toEqual([5, 5])
    // All that n holds is in a repo with no counts, in both walks.
    const deep = (r: string) =>
      instance([
        repo(r),
        { ...repo('repo:n', {}, 'vendor/n'), parent: r },
        { ...repo('repo:m', {}, 'vendor/n/m'), parent: 'repo:n' },
        mod('vendor/n/m/m.ts', 40, 'repo:m'),
      ])
    const q = createInstanceQuery(combineInstances([deep('repo:o'), deep('repo:p')]))
    expect((await codeTree(q, level('vendor/n')))?.logic).toBe(40)
  })

  it('keeps the path of a nested repo that starts like the path of the repo around it', async () => {
    const outer = instance([repo('repo:o'), { ...repo('repo:n', {}, 'vendor'), parent: 'repo:o' }])
    const inner = instance([
      repo('repo:n', loc(40)),
      { ...repo('repo:m', loc(40), 'vendor/m'), parent: 'repo:n' },
      mod('vendor/m/m.ts', 40, 'repo:m'),
      pkg('top', '', {}, 'repo:n'),
    ])
    const q = createInstanceQuery(combineInstances([outer, inner]))
    const t = await codeTree(q, { id: 'v', label: 'v', repo: 'repo:n', dir: 'vendor' })
    expect(flat(t)).toEqual(['package vendor/m'])
    // The same where all that m holds is the package at its root.
    const whole = instance([
      ...inner.nodes.filter((n) => n.kind !== 'module'),
      pkg('m', 'vendor/m', loc(40), 'repo:m'),
      mod('vendor/m/m.ts', 40, 'pkg:npm/m'),
    ])
    const q2 = createInstanceQuery(combineInstances([outer, whole]))
    const t2 = await codeTree(q2, { id: 'v', label: 'v', repo: 'repo:n', dir: 'vendor' })
    expect(flat(t2)).toEqual(['package vendor/m'])
  })

  it('cuts the path of a nested repo that this walk holds at the shorter one', async () => {
    const outer = instance([
      repo('repo:o'),
      { ...repo('repo:n', loc(40), 'a'), parent: 'repo:o' },
      { ...repo('repo:m', loc(40), 'a/a'), parent: 'repo:n' },
    ])
    const inner = instance([
      repo('repo:n', loc(40)),
      { ...repo('repo:m', loc(40), 'a'), parent: 'repo:n' },
      pkg('top', '', {}, 'repo:n'),
      mod('a/m.ts', 10, 'repo:m'),
      mod('a/a/m.ts', 30, 'repo:m'),
    ])
    const q = createInstanceQuery(combineInstances([outer, inner]))
    const t = await codeTree(q, { id: 'n', label: 'n', repo: 'repo:n', dir: '' })
    expect(flat(t)).toEqual(['package a'])
  })

  it('does not place a nested repo with no parent in a package that owns the level', async () => {
    const q = query([...nodes, repo('repo:n', loc(5), 'packages/a/n')])
    const t = await codeTree(q, { id: 'a', label: 'a', repo: 'repo:r', dir: 'packages/a' })
    expect(flat(t)).toEqual(['module packages/a/a.ts'])
  })

  it('reads an empty directory of a nested repo as its own', async () => {
    const q = query([
      repo('repo:r', loc(100)),
      pkg('a', 'a', loc(70)),
      { ...repo('repo:n', loc(30), 'vendor/n'), parent: 'repo:r' },
      pkg('i', 'vendor/n/i', loc(10), 'repo:n'),
      mod('vendor/n/n.ts', 20, 'repo:n'),
    ])
    const v = await levelView(q, { id: 'n', label: 'n', repo: 'repo:n', dir: '' })
    expect([v.packages, v.loc, v.modules?.logic]).toMatchObject([
      1,
      { logic: 30, basis: 'tree' },
      30,
    ])
  })

  it('draws nothing beside a block that counts it', async () => {
    const q = query([
      ...nodes,
      // Inside package a, whose 40 lines count it, but children of the repo.
      pkg('sub', 'packages/a/sub', loc(6)),
      repo('repo:n', {}, 'packages/a/n'),
      mod('packages/a/n/n.ts', 2, 'repo:n'),
    ])
    expect((await moduleTree(q, 'repo:r'))!.logic).toBe(65)
  })

  it('draws a level that names a nested repo with the package at its root', async () => {
    const q = query([
      ...nodes,
      repo('repo:n', loc(30), 'vendor/n'),
      pkg('n', 'vendor/n', loc(30)),
      pkg('in', 'vendor/n/in', loc(10), 'repo:n'),
      mod('vendor/n/n.ts', 20, 'pkg:npm/n'),
      // Around the nested repo, not in it.
      pkg('v', 'vendor', loc(30)),
    ])
    const v = await levelView(q, { id: 'n', label: 'n', repo: 'repo:n', dir: 'vendor/n' })
    const inside = ['module vendor/n/n.ts', 'package vendor/n/in']
    expect([v.packages, flat(v.modules)]).toEqual([2, inside])
    expect(flat(await moduleTree(q, 'repo:n'))).toEqual(inside)
  })

  it("keeps a nested repo's packages in the only root repo", async () => {
    const q = query([
      ...nodes,
      repo('repo:n', {}, 'vendor/n'),
      pkg('in', 'vendor/n/in', loc(10), 'repo:n'),
      mod('vendor/n/in/i.ts', 10, 'pkg:npm/in'),
    ])
    const level = { id: 'l', label: 'l', repo: 'repo:r', dir: 'vendor/n/in' }
    const v = await levelView(q, level)
    expect([v.packages, flat(v.modules)]).toEqual([1, ['module vendor/n/in/i.ts']])
    expect((await structureGraph(q, 'repo:r')).nodes.map((n) => n.label)).toContain('in')
  })

  it('does not guess which of several root repos holds a nested one', async () => {
    const q = query([...nodes, repo('repo:s', loc(9)), repo('repo:n', loc(30), 'vendor/n')])
    expect((await moduleTree(q, 'repo:r'))!.logic).toBe(65)
    expect((await moduleTree(q, 'repo:s'))?.logic).toBeUndefined()
  })

  it('keeps a package that is in no repo in every level it fits, alone at its directory', async () => {
    const { parent: _, ...lost } = pkg('lost', 'lost', loc(3))
    const q = query([
      ...nodes,
      repo('repo:s'),
      pkg('s', 'lost', {}, 'repo:s'),
      lost,
      mod('lost/l.ts', 3, 'pkg:npm/lost'),
      mod('lost/s.ts', 4, 'pkg:npm/s'),
    ])
    const v = await levelView(q, { id: 'l', label: 'l', repo: 'repo:r', dir: 'lost' })
    expect([v.packages, flat(v.modules)]).toEqual([1, ['module lost/l.ts']])
  })

  it('still draws a combined workspace as its repos', async () => {
    const t = await codeTree(query([...nodes, repo('repo:s', loc(9))]), {
      id: 'w',
      label: 'w',
      dir: '',
    })
    expect(t!.children!.map((c) => [c.name, c.path, c.logic])).toEqual([
      ['r', 'r', 65],
      ['s', 's', 9],
    ])
  })
})

describe('layoutTreemap', () => {
  const leaf = (name: string, logic: number): ModuleCell => ({
    name,
    path: name,
    kind: 'module',
    logic,
    files: 1,
  })
  const dir = (children: ModuleCell[]): ModuleCell => ({
    name: 'd',
    path: 'd',
    kind: 'dir',
    logic: children.reduce((s, c) => s + c.logic, 0),
    files: children.length,
    children,
  })

  it('leaves out a cell with no logic lines, which has no area', () => {
    const rects = layoutTreemap(dir([leaf('a', 10), leaf('b', 0)]), 100, 100)
    expect(rects.map((r) => [r.cell.name, r.w, r.h])).toEqual([['a', 100, 100]])
  })

  it('folds the small cells, not the ones after them', () => {
    const rects = layoutTreemap(dir([leaf('s', 1), leaf('t', 1), leaf('big', 1000)]), 100, 100)
    expect(rects.map((r) => r.cell.name)).toEqual(['big', '2 more'])
  })

  it('folds a directory whose padding leaves no room for its children', () => {
    const rects = layoutTreemap(dir([dir([leaf('a', 10)])]), 60, 60, { pad: 30 })
    expect(rects.map((r) => [r.cell.name, r.folded])).toEqual([['d', true]])
    // The header alone can take the height.
    const flat = { pad: 0, header: 60, minSide: 0 }
    const low = layoutTreemap(dir([dir([leaf('a', 10)])]), 60, 60, flat)
    expect(low.map((r) => [r.cell.name, r.folded])).toEqual([['d', true]])
  })
})

describe('the read API', () => {
  it('reports the runners that were skipped, though meta was read before the tasks', async () => {
    const tasks: OnDemandResolver = {
      kind: 'task',
      rels: ['defines', 'targets'],
      resolve: async () => ({ nodes: [], edges: [], skipped: ['moon'] }),
    }
    const moon: Node = { id: 'tool:moon', kind: 'tool', label: 'moon', props: {} }
    const handler = createModelHandler(query([repo(), moon], [], [tasks]))
    const remote = createShardQuery('http://host', (url) =>
      handler(url.slice('http://host'.length)),
    )
    expect((await remote.meta()).onDemand[0]!.resolved).toBe(false)
    const v = await toolsView(remote)
    expect([v.skipped, v.rows[0]!.tasks]).toEqual([['moon'], undefined])
    expect(await handler(SHARD_PATHS.meta)).toMatchObject({ onDemand: [{ resolved: true }] })
  })

  it('reads null, which an empty body parses to, as absent', async () => {
    const empty = async () => null
    expect(await createDetailsClient('http://host', empty).level('x')).toBeUndefined()
    expect(await loadView('http://host', 'x', empty)).toBeUndefined()
  })
})
