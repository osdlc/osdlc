// An in-memory model: a producer writes nodes, a query reads them, a store keeps them, and the
// shard paths name the files a static build writes.
import { expect, test } from 'vitest'
import { SHARD_PATHS, shardKey } from '@osdlc/system-model-contract'
import type {
  Aspect,
  Edge,
  EdgeFilter,
  Evidence,
  Instance,
  InstanceMeta,
  InstanceStore,
  LocStats,
  Node,
  NodeFilter,
  NodeLoc,
  NodeShard,
  OnDemandResolver,
  OnDemandRun,
  Producer,
  ProducerContext,
  ProducerResult,
  ProducerRun,
  RepoIdentity,
  SystemModelQuery,
} from '@osdlc/system-model-contract'

const repo: RepoIdentity = {
  id: 'repo:github.com/acme/monorepo',
  label: 'monorepo',
  url: 'https://github.com/acme/monorepo',
}

const evidence: Evidence = { kind: 'manifest', tier: 1, source: 'package.json', found: 'name' }
const aspect: Aspect = { id: 'lang:typescript', evidence: [evidence] }

const empty: LocStats = {
  files: 0,
  logic: 0,
  boilerplate: 0,
  comment: 0,
  doc: 0,
  blank: 0,
  byLanguage: [],
  byRole: [],
}
const loc: NodeLoc = { own: empty, total: empty }

// A producer adds one package and a containment edge.
const producer: Producer = {
  id: 'example',
  kinds: ['package'],
  rels: ['contains'],
  async produce(ctx: ProducerContext): Promise<ProducerResult> {
    const pkg = ctx.upsert({
      id: 'pkg:npm/@acme/lib',
      kind: 'package',
      label: '@acme/lib',
      parent: ctx.repo.id,
      dir: 'packages/lib',
      aspects: [aspect],
      props: { manifestKind: 'package', loc },
    })
    ctx.edge({ from: ctx.repo.id, to: pkg.id, rel: 'contains', evidence: [evidence] })
    return { ran: true }
  },
}

// A resolver makes an on-demand kind when a query asks for it.
const resolver: OnDemandResolver = {
  kind: 'task',
  rels: [],
  covers: (id) => id.startsWith('pkg:npm/@acme/'),
  async resolve({ nodes }) {
    const task: Node = { id: 'task:build', kind: 'task', label: 'build', props: {} }
    return { nodes: nodes.length > 0 ? [task] : [], edges: [] }
  },
}

function query(instance: Instance): SystemModelQuery {
  return {
    async meta(): Promise<InstanceMeta> {
      const onDemand: OnDemandRun[] = [{ kind: resolver.kind, resolved: false, ms: 0 }]
      const { schema, root, revision, producedAt, producers } = instance
      return { schema, root, revision, producedAt, producers, onDemand }
    },
    async node(id) {
      return instance.nodes.find((n) => n.id === id)
    },
    async nodes(filter?: NodeFilter) {
      return instance.nodes.filter(
        (n) =>
          (filter?.kind === undefined || n.kind === filter.kind) &&
          (filter?.parent === undefined || n.parent === filter.parent),
      )
    },
    async edges(filter?: EdgeFilter) {
      return instance.edges.filter(
        (e) =>
          (filter?.from === undefined || e.from === filter.from) &&
          (filter?.to === undefined || e.to === filter.to) &&
          (filter?.rel === undefined || e.rel === filter.rel),
      )
    },
  }
}

test('a producer, a query, a store and the shard paths work together', async () => {
  const nodes = new Map<string, Node>([
    [repo.id, { id: repo.id, kind: 'repo', label: repo.label, props: {} }],
  ])
  const edges: Edge[] = []
  const ctx: ProducerContext = {
    root: '/work/monorepo',
    revision: 'abc123',
    repo,
    nodes,
    ownerAt: () => nodes.get(repo.id),
    containerOf: () => nodes.get(repo.id)!,
    upsert: (node) => {
      nodes.set(node.id, node)
      return node
    },
    edge: (edge) => void edges.push(edge),
    aspect: () => {},
  }
  const result = await producer.produce(ctx)
  const run: ProducerRun = {
    id: producer.id,
    kinds: producer.kinds,
    rels: producer.rels,
    ran: result?.ran ?? false,
    ms: 1,
  }
  const instance: Instance = {
    schema: 'system-model-instance/0',
    root: ctx.root,
    revision: ctx.revision,
    producedAt: '2026-01-01T00:00:00Z',
    producers: [run],
    nodes: [...nodes.values()],
    edges,
  }

  let saved: Instance | undefined
  const store: InstanceStore = {
    load: async () => saved,
    save: async (i) => void (saved = i),
  }
  await store.save(instance)

  const q = query((await store.load())!)
  expect((await q.nodes({ kind: 'package' })).map((n) => n.label)).toEqual(['@acme/lib'])
  expect(await q.edges({ rel: 'contains' })).toHaveLength(1)
  expect((await q.meta()).producers[0]?.ran).toBe(true)

  const pkg = (await q.node('pkg:npm/@acme/lib'))!
  const shard: NodeShard = {
    node: pkg,
    out: await q.edges({ from: pkg.id }),
    in: await q.edges({ to: pkg.id }),
  }
  expect(shard.in).toHaveLength(1)
  expect(SHARD_PATHS.node(pkg.id)).toBe(`node/${shardKey(pkg.id)}.json`)
  expect(resolver.covers?.(pkg.id)).toBe(true)
})
