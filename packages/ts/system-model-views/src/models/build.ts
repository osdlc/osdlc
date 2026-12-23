/**
 * View models over the query port. Each takes a {@link SystemModelQuery} and returns
 * plain data; a markdown renderer, a Vue component and an API response can all use
 * the same result.
 */
import { KINDS, materializationOf } from '@osdlc/system-model-contract/registry'
import type { Edge, Node, NodeLoc, SystemModelQuery } from '@osdlc/system-model-contract'
import type {
  CrossRepoView,
  Dependency,
  ImportUse,
  LibrariesView,
  PackageRow,
  PackagesIndex,
  PackageView,
  Ref,
  SummaryView,
  TaskRow,
  ToolsView,
} from './types.ts'
import { moduleTree } from './modules.ts'
import { packagesIn, repoOf, rootRepos } from './repo.ts'

/**
 * Makes a `Ref` (id, kind, label and repo) from a node.
 *
 * @experimental
 */
export function refOf(n: Node): Ref {
  const repo = typeof n.props.repo === 'string' ? n.props.repo : undefined
  return { id: n.id, kind: n.kind, label: n.label, ...(repo ? { repo } : {}) }
}

async function ref(q: SystemModelQuery, id: string): Promise<Ref> {
  const n = await q.node(id)
  return n ? refOf(n) : { id, kind: 'unknown', label: id }
}

async function refs(q: SystemModelQuery, ids: string[]): Promise<Ref[]> {
  return Promise.all(ids.map((id) => ref(q, id)))
}

/** `pkg:npm/@types/x` for `pkg:npm/x`, `pkg:npm/@types/s__x` for `pkg:npm/@s/x`. */
const typesId = (id: string) =>
  id.replace(
    /^pkg:npm\/(?:@([^/]+)\/)?([^?#]+)/,
    (_, scope?: string, name?: string) => `pkg:npm/@types/${scope ? `${scope}__` : ''}${name}`,
  )

/**
 * A package's imports set against its declared dependencies. Undefined parts when the
 * code index has not run for its repo (the repo node has no `codeIndex`). What a package
 * imports from itself, by its own name, is left out: it needs no declaration.
 */
async function importUsage(
  q: SystemModelQuery,
  p: Node,
  deps: Edge[],
): Promise<Pick<PackageView, 'imports' | 'unusedDeps' | 'importedBy' | 'calls' | 'calledBy'>> {
  const other = (e: Edge) => e.from !== e.to
  const out = (await q.edges({ from: p.id, rel: 'imports' })).filter(other)
  const into = (await q.edges({ to: p.id, rel: 'imports' })).filter(other)
  const repo = await repoOf(q, p)
  const indexed = repo ? Boolean((await q.node(repo))?.props.codeIndex) : false
  // Imports are read for TypeScript and JavaScript so far: say nothing of other packages.
  if (!indexed || (p.props.ecosystem !== 'node' && !out.length && !into.length)) return {}
  // Declared in two scopes, it counts as the one that is not dev: peer over dev, say.
  const own = new Map<string, string>()
  for (const e of deps)
    if ((own.get(e.to) ?? 'dev') === 'dev') own.set(e.to, String(e.props?.scope ?? ''))
  // Enclosing packages by directory: a workspace root's manifest sits beside its members
  // under the repo, not above them, yet declares what they share.
  const inherited = new Set<string>()
  const dir = p.dir ?? ''
  const roots = await rootRepos(q)
  for (const o of await packagesIn(q, roots.length === 1 ? roots[0]!.id : repo)) {
    if (o.id === p.id) continue
    const od = o.dir ?? ''
    if (od !== '' && !dir.startsWith(`${od}/`)) continue
    for (const e of await q.edges({ from: o.id, rel: 'depends_on' })) inherited.add(e.to)
  }
  const imported = new Set(out.map((e) => e.to))
  // `@types/x` declares the types of `x`: an import of `x` uses it.
  for (const e of out) imported.add(typesId(e.to))
  if (Number(p.props.builtinImports ?? 0) > 0) imported.add('pkg:npm/@types/node')
  const imports: ImportUse[] = await Promise.all(
    out.map(async (e) => {
      const scope = own.get(e.to) ?? own.get(typesId(e.to))
      const above = inherited.has(e.to) || inherited.has(typesId(e.to))
      return {
        target: await ref(q, e.to),
        modules: Number(e.props?.modules ?? 0),
        sites: Number(e.props?.sites ?? 0),
        typeOnly: e.props?.typeOnly === true,
        declared: scope !== undefined ? 'self' : above ? 'ancestor' : 'undeclared',
        ...(scope !== undefined ? { scope } : {}),
      }
    }),
  )
  imports.sort((a, b) => b.modules - a.modules || a.target.label.localeCompare(b.target.label))
  const callsOut = (await q.edges({ from: p.id, rel: 'calls' })).filter(other)
  const callsIn = (await q.edges({ to: p.id, rel: 'calls' })).filter(other)
  // Calls are known only where SCIP ran: the repo's index counts them.
  const index = (repo ? (await q.node(repo))?.props.codeIndex : undefined) as
    { calls?: number } | undefined
  const scip = Number(index?.calls ?? 0) > 0
  const byCalls = <T extends { calls: number }>(a: T, b: T) => b.calls - a.calls
  return {
    ...(scip
      ? {
          calls: (
            await Promise.all(
              callsOut.map(async (e) => ({
                target: await ref(q, e.to),
                calls: Number(e.props?.calls ?? 0),
                modules: Number(e.props?.modules ?? 0),
                ...(e.props?.version ? { version: String(e.props.version) } : {}),
              })),
            )
          ).sort(byCalls),
          calledBy: (
            await Promise.all(
              callsIn.map(async (e) => ({
                source: await ref(q, e.from),
                calls: Number(e.props?.calls ?? 0),
                modules: Number(e.props?.modules ?? 0),
              })),
            )
          ).sort(byCalls),
        }
      : {}),
    imports,
    unusedDeps: await Promise.all(
      deps
        .filter((e) => !imported.has(e.to))
        .map(async (e) => ({
          target: await ref(q, e.to),
          scope: String(e.props?.scope ?? ''),
          range: String(e.props?.range ?? ''),
        })),
    ),
    importedBy: (
      await Promise.all(
        into.map(async (e) => ({
          source: await ref(q, e.from),
          modules: Number(e.props?.modules ?? 0),
          sites: Number(e.props?.sites ?? 0),
        })),
      )
    ).sort((a, b) => b.modules - a.modules),
  }
}

/**
 * The page model of one package: tools, tasks, dependencies and imports. Returns `undefined` when `id` is not a package.
 *
 * @experimental
 */
export async function packageView(
  q: SystemModelQuery,
  id: string,
): Promise<PackageView | undefined> {
  const p = await q.node(id)
  if (p?.kind !== 'package') return undefined
  const dep = async (e: Edge): Promise<Dependency> => ({
    target: await ref(q, e.to),
    scope: String(e.props?.scope ?? ''),
    range: String(e.props?.range ?? ''),
  })
  const deps = await q.edges({ from: id, rel: 'depends_on' })
  const kinds = new Map<string, string>()
  for (const e of deps) kinds.set(e.to, (await q.node(e.to))?.kind ?? '')
  const tasks = await q.edges({ to: id, rel: 'targets' })
  const modules = await moduleTree(q, id)
  const usage = await importUsage(q, p, deps)
  const repo = await repoOf(q, p)
  const alias = (await q.edges({ from: id, rel: 'alias_of' }))[0]
  const mirrors = alias
    ? (await q.edges({ to: alias.to, rel: 'alias_of' })).filter((e) => e.from !== id)
    : []
  const elsewhere: PackageView['usedByElsewhere'] = []
  if (alias) {
    for (const e of await q.edges({ to: alias.to, rel: 'depends_on' })) {
      const source = await q.node(e.from)
      if (source?.kind === 'package' && (await repoOf(q, source)) !== repo)
        elsewhere.push({
          source: refOf(source),
          scope: String(e.props?.scope ?? ''),
          range: String(e.props?.range ?? ''),
        })
    }
  }
  return {
    ref: refOf(p),
    description: typeof p.props.description === 'string' ? p.props.description : '',
    dir: p.dir ?? '',
    ecosystem: String(p.props.ecosystem ?? ''),
    private: Boolean(p.props.private),
    ...(repo ? { repo: await ref(q, repo) } : {}),
    ...(p.parent ? { parent: await ref(q, p.parent) } : {}),
    ...(alias ? { publishedAs: await ref(q, alias.to) } : {}),
    mirrors: (
      await refs(
        q,
        mirrors.map((e) => e.from),
      )
    ).filter((r) => r.kind === 'package'),
    usedByElsewhere: elsewhere,
    aspects: (p.aspects ?? []).map((a) => ({ id: a.id, evidence: a.evidence })),
    tools: await Promise.all(
      (await q.edges({ from: id, rel: 'uses_tool' })).map(async (e) => ({
        tool: await ref(q, e.to),
        roles: (e.props?.roles as string[]) ?? [],
        evidence: e.evidence,
      })),
    ),
    tasks: await Promise.all(
      tasks.map(async (e) => {
        const t = await q.node(e.from)
        const req = await q.edges({ from: e.from, rel: 'requires' })
        return {
          task: await ref(q, e.from),
          runner: String(t?.props.runner ?? 'unknown'),
          runs: String(t?.props.detail ?? t?.props.display ?? ''),
          service: (t?.props.persistent as { value?: boolean } | undefined)?.value === true,
          executes: (t?.props.executes as TaskRow['executes'] | undefined) ?? 'local',
          parameters: (t?.props.parameters as string[] | undefined) ?? [],
          requires: await refs(
            q,
            req.map((r) => r.to),
          ),
        }
      }),
    ),
    dependsOn: await Promise.all(deps.filter((e) => kinds.get(e.to) === 'package').map(dep)),
    libraries: await Promise.all(deps.filter((e) => kinds.get(e.to) === 'library').map(dep)),
    usedBy: await Promise.all(
      (await q.edges({ to: id, rel: 'depends_on' })).map(async (e) => ({
        source: await ref(q, e.from),
        scope: String(e.props?.scope ?? ''),
      })),
    ),
    ...usage,
    contains: await refs(
      q,
      (await q.edges({ from: id, rel: 'contains' })).map((e) => e.to),
    ),
    realizes: await refs(
      q,
      (await q.edges({ from: id, rel: 'realizes' })).map((e) => e.to),
    ),
    ...(p.props.loc ? { loc: p.props.loc as NodeLoc } : {}),
    ...(modules ? { modules } : {}),
  }
}

/**
 * Every package, grouped by repo and directory area.
 *
 * @experimental
 */
export async function packagesIndex(q: SystemModelQuery): Promise<PackagesIndex> {
  const all = await q.nodes()
  const byId = new Map(all.map((n) => [n.id, n]))
  const repoLabel = (id: string | undefined) => (id ? (byId.get(id)?.label ?? id) : '')
  const packages = all.filter((n) => n.kind === 'package')
  const repoIds = new Map<string, string | undefined>()
  for (const p of packages) repoIds.set(p.id, await repoOf(q, p))
  packages.sort(
    (a, b) =>
      repoLabel(repoIds.get(a.id)).localeCompare(repoLabel(repoIds.get(b.id))) ||
      (a.dir ?? '').localeCompare(b.dir ?? ''),
  )
  const areas = new Map<string, { repo?: Ref; area: string; rows: PackageRow[] }>()
  for (const p of packages) {
    // A target declared in two scopes (peer and dev, say) has an edge for each.
    const deps = new Set((await q.edges({ from: p.id, rel: 'depends_on' })).map((e) => e.to))
    const count = (kind: string) => [...deps].filter((id) => byId.get(id)?.kind === kind).length
    const row: PackageRow = {
      ref: refOf(p),
      dir: p.dir ?? '',
      aspects: (p.aspects ?? []).map((a) => a.id),
      tools: (await q.edges({ from: p.id, rel: 'uses_tool' })).map(
        (e) => byId.get(e.to)?.label ?? e.to,
      ),
      deps: count('package'),
      libraries: count('library'),
      tasks: (await q.edges({ to: p.id, rel: 'targets' })).length,
      capabilities: (await q.edges({ from: p.id, rel: 'realizes' })).length,
    }
    const repo = repoIds.get(p.id)
    const area = (p.dir ?? '').split('/').slice(0, 2).join('/') || '(root)'
    const key = `${repo ?? ''}\u0000${area}`
    const group = areas.get(key) ?? {
      ...(repo && byId.get(repo) ? { repo: refOf(byId.get(repo)!) } : {}),
      area,
      rows: [],
    }
    group.rows.push(row)
    areas.set(key, group)
  }
  return {
    total: packages.length,
    areas: [...areas.values()].sort(
      (a, b) =>
        (a.repo?.label ?? '').localeCompare(b.repo?.label ?? '') || a.area.localeCompare(b.area),
    ),
  }
}

/**
 * Every library in the model, with the packages that depend on it.
 *
 * @experimental
 */
export async function librariesView(q: SystemModelQuery): Promise<LibrariesView> {
  const libs = await q.nodes({ kind: 'library' })
  const byId = new Map((await q.nodes()).map((n) => [n.id, n]))
  const rows = await Promise.all(
    libs.map(async (l) => {
      const uses = (await q.edges({ to: l.id, rel: 'depends_on' })).filter(
        (e) => byId.get(e.from)?.kind === 'package',
      )
      const sources = (await q.edges({ to: l.id, rel: 'alias_of' })).filter(
        (e) => byId.get(e.from)?.kind === 'package',
      )
      return {
        ecosystem: String(l.props.ecosystem ?? ''),
        row: {
          ref: refOf(l),
          usedBy: [...new Set(uses.map((e) => e.from))].map((id) => refOf(byId.get(id)!)),
          ranges: [...new Set(uses.map((e) => String(e.props?.range ?? '')))],
          sources: sources.map((e) => refOf(byId.get(e.from)!)),
        },
      }
    }),
  )
  rows.sort(
    (a, b) =>
      b.row.usedBy.length - a.row.usedBy.length || a.row.ref.label.localeCompare(b.row.ref.label),
  )
  const eco = new Map<string, LibrariesView['ecosystems'][number]['rows']>()
  for (const r of rows) eco.set(r.ecosystem, [...(eco.get(r.ecosystem) ?? []), r.row])
  return {
    total: libs.length,
    ecosystems: [...eco].map(([ecosystem, rows]) => ({ ecosystem, rows })),
  }
}

/**
 * The tools the model knows, with how many tasks each one defines.
 *
 * @experimental
 */
export async function toolsView(q: SystemModelQuery): Promise<ToolsView> {
  const tools = (await q.nodes({ kind: 'tool' })).sort((a, b) => a.label.localeCompare(b.label))
  await q.nodes({ kind: 'task' })
  const skipped = (await q.meta()).onDemand.find((r) => r.kind === 'task')?.skipped ?? []
  return {
    skipped,
    rows: await Promise.all(
      tools.map(async (t) => ({
        ref: refOf(t),
        roles: (t.props.roles as string[]) ?? [],
        usedBy: (await q.edges({ to: t.id, rel: 'uses_tool' })).length,
        tasks: skipped.includes(t.label)
          ? undefined
          : (await q.edges({ from: t.id, rel: 'defines' })).length,
      })),
    ),
  }
}

/**
 * Dependencies whose target identity has its source in another repo, and mirrors.
 *
 * @experimental
 */
export async function crossRepoView(q: SystemModelQuery): Promise<CrossRepoView> {
  const all = await q.nodes()
  const byId = new Map(all.map((n) => [n.id, n]))
  const repos = all.filter((n) => n.kind === 'repo' && n.dir === '').map(refOf)
  // Any two elements can be aliases; a source here is a package.
  const aliases = (await q.edges({ rel: 'alias_of' })).filter(
    (e) => byId.get(e.from)?.kind === 'package' && byId.has(e.to),
  )
  const sourcesOf = new Map<string, Ref[]>()
  const basisOf = new Map(aliases.map((e) => [e.to, String(e.props?.basis ?? 'name')]))
  for (const e of aliases)
    sourcesOf.set(e.to, [...(sourcesOf.get(e.to) ?? []), refOf(byId.get(e.from)!)])
  const repoIds = new Map<string, string | undefined>()
  for (const n of all) if (n.kind === 'package') repoIds.set(n.id, await repoOf(q, n))
  const dependencies: CrossRepoView['dependencies'] = []
  // Per link, the dependencies in it: one declared in two scopes counts once.
  const links = new Map<string, Set<string>>()
  for (const [identity, sources] of sourcesOf) {
    for (const e of await q.edges({ to: identity, rel: 'depends_on' })) {
      const from = byId.get(e.from)
      // A library can depend on the identity too; it belongs to no repo.
      if (from?.kind !== 'package') continue
      const fromRepo = repoIds.get(from.id)
      const elsewhere = sources.filter((s) => {
        const repo = repoIds.get(s.id)
        return fromRepo !== undefined && repo !== undefined && repo !== fromRepo
      })
      if (!elsewhere.length) continue
      dependencies.push({
        from: refOf(from),
        identity: refOf(byId.get(identity)!),
        sources: elsewhere,
        scope: String(e.props?.scope ?? ''),
        range: String(e.props?.range ?? ''),
      })
      for (const s of new Set(elsewhere.map((x) => repoIds.get(x.id)))) {
        const key = `${fromRepo}\u0000${s}`
        links.set(key, (links.get(key) ?? new Set()).add(`${from.id}\u0000${identity}`))
      }
    }
  }
  const repoRef = (id: string) =>
    byId.has(id) ? refOf(byId.get(id)!) : { id, kind: 'repo', label: id }
  return {
    repos,
    links: [...links]
      .map(([k, deps]) => {
        const [from, to] = k.split('\u0000') as [string, string]
        return { from: repoRef(from), to: repoRef(to), count: deps.size }
      })
      .sort((a, b) => b.count - a.count),
    dependencies: dependencies.sort(
      (a, b) =>
        a.identity.label.localeCompare(b.identity.label) ||
        a.from.label.localeCompare(b.from.label),
    ),
    mirrors: [...sourcesOf]
      .filter(
        ([, s]) =>
          new Set(s.map((x) => repoIds.get(x.id)).filter((id) => id !== undefined)).size > 1,
      )
      .map(([identity, sources]) => ({
        identity: refOf(byId.get(identity)!),
        sources,
        basis: basisOf.get(identity) ?? 'name',
      }))
      .sort((a, b) => a.identity.label.localeCompare(b.identity.label)),
  }
}

/**
 * Counts for every kind and relation present, with the registry's materialization.
 *
 * @experimental
 */
export async function summaryView(q: SystemModelQuery): Promise<SummaryView> {
  const nodes = await q.nodes()
  const edges = await q.edges()
  const meta = await q.meta()
  const count = <T>(xs: T[], key: (x: T) => string) => {
    const m = new Map<string, number>()
    for (const x of xs) m.set(key(x), (m.get(key(x)) ?? 0) + 1)
    return [...m].sort((a, b) => b[1] - a[1])
  }
  const kind = new Map(KINDS.map((k) => [k.id, k]))
  const repos: SummaryView['repos'] = []
  for (const r of nodes.filter((n) => n.kind === 'repo' && n.dir === '')) {
    let packages = 0
    for (const p of nodes) if (p.kind === 'package' && (await repoOf(q, p)) === r.id) packages++
    repos.push({
      ref: refOf(r),
      ...(typeof r.props.url === 'string' ? { url: r.props.url } : {}),
      revision: String(r.props.revision ?? ''),
      packages,
    })
  }
  return {
    repos,
    revision: meta.revision,
    producedAt: meta.producedAt,
    kinds: count(nodes, (n) => n.kind).map(([k, c]) => ({
      kind: k,
      count: c,
      materialization: kind.has(k) ? materializationOf(kind.get(k)!) : 'unregistered',
    })),
    relations: count(edges, (e) => e.rel).map(([rel, c]) => ({ rel, count: c })),
    aspects: count(
      nodes.flatMap((n) => n.aspects ?? []),
      (a) => a.id,
    ).map(([id, c]) => ({ id, count: c })),
    producers: meta.producers,
    onDemand: meta.onDemand,
  }
}
