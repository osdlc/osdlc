/** Rollups for one level of containment: what is at or below a repo, directory or package. */
import type { LocStats, Node, NodeLoc, SystemModelQuery } from '@osdlc/system-model-contract'
import { refOf } from './build.ts'
import { codeTree } from './modules.ts'
import { levelDir, packagesIn, repoDir } from './repo.ts'
import type { LevelSpec, LevelView } from './types.ts'

function count(xs: string[]): { id: string; count: number }[] {
  const m = new Map<string, number>()
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1)
  return [...m].sort((a, b) => b[1] - a[1]).map(([id, c]) => ({ id, count: c }))
}

/**
 * Packages at or below the level's `dir` in its `repo`. A package's own directory counts as
 * inside. A package with no `repo` prop is taken to be in the level's repo: `levelView`
 * passes only that repo's packages. `dir` is taken as it is: give a nested repo's own.
 *
 * @experimental
 */
export function packagesAt(packages: Node[], level: LevelSpec): Node[] {
  const inside = (d: string) => level.dir === '' || d === level.dir || d.startsWith(`${level.dir}/`)
  return packages.filter(
    (p) =>
      (level.repo === undefined || p.props.repo === undefined || p.props.repo === level.repo) &&
      inside(p.dir ?? ''),
  )
}

const locOf = (n: Node | undefined) => n?.props.loc as NodeLoc | undefined

/** The order `LocStats.byRole` promises: the file groups of `@osdlc/code-stats`. */
const ROLES = ['source', 'tests', 'docs', 'instructions', 'other', 'generated', 'vendored']
const roleRank = (role: string) => (ROLES.includes(role) ? ROLES.indexOf(role) : ROLES.length)

/**
 * Sum several counts; languages merge and keep the largest eight, roles keep the order of
 * the file groups.
 *
 * @experimental
 */
export function sumLoc(xs: LocStats[]): LocStats {
  const out: LocStats = {
    files: 0,
    logic: 0,
    boilerplate: 0,
    comment: 0,
    doc: 0,
    blank: 0,
    byLanguage: [],
    byRole: [],
  }
  const langs = new Map<string, number>()
  const roles = new Map<string, { files: number; lines: number }>()
  for (const x of xs) {
    out.files += x.files
    out.logic += x.logic
    out.boilerplate += x.boilerplate
    out.comment += x.comment
    out.doc += x.doc
    out.blank += x.blank
    for (const l of x.byLanguage) langs.set(l.language, (langs.get(l.language) ?? 0) + l.logic)
    for (const r of x.byRole) {
      const prev = roles.get(r.role) ?? { files: 0, lines: 0 }
      roles.set(r.role, { files: prev.files + r.files, lines: prev.lines + r.lines })
    }
  }
  out.byLanguage = [...langs]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([language, logic]) => ({ language, logic }))
  out.byRole = [...roles]
    .map(([role, c]) => ({ role, ...c }))
    .sort((a, b) => roleRank(a.role) - roleRank(b.role))
  return out
}

/**
 * Lines of code for a level: the node that owns its directory when there is one (the level's
 * repo, a package), every root repo for the workspace root, otherwise the packages inside.
 */
async function levelLoc(
  q: SystemModelQuery,
  level: LevelSpec,
  packages: Node[],
): Promise<LevelView['loc']> {
  const repos = await q.nodes({ kind: 'repo' })
  if (level.repo === undefined && level.dir === '') {
    // A nested repo (with a directory) is already in the total of the repo around it.
    const all = repos
      .filter((r) => !r.dir)
      .map((r) => locOf(r)?.total)
      .filter((x) => x !== undefined)
    if (all.length) return { ...sumLoc(all), basis: 'tree' }
  }
  const repo = repos.find((r) => r.id === level.repo)
  const owners = [
    ...(level.dir === '' ? [] : packages.filter((p) => p.dir === level.dir)),
    ...(repo && (await repoDir(q, repo)) === level.dir ? [repo] : []),
  ]
  const own = owners.map(locOf).find((x) => x !== undefined)
  if (own) return { ...own.total, basis: 'tree' }
  const inside = packages.map((p) => locOf(p)?.own).filter((x) => x !== undefined)
  return inside.length ? { ...sumLoc(inside), basis: 'packages' } : undefined
}

/**
 * The rollup of what sits at or below one level of containment: a repo, a directory or a package.
 *
 * @experimental
 */
export async function levelView(q: SystemModelQuery, level: LevelSpec): Promise<LevelView> {
  const at = { ...level, dir: await levelDir(q, level) }
  const packages = packagesAt(await packagesIn(q, level.repo), at)
  const tools = new Map<string, number>()
  const tasks = new Map<string, string>()
  let services = 0
  let ci = 0
  const libraries = new Set<string>()
  const capabilities = new Set<string>()
  for (const p of packages) {
    for (const e of await q.edges({ from: p.id, rel: 'uses_tool' }))
      tools.set(e.to, (tools.get(e.to) ?? 0) + 1)
    for (const e of await q.edges({ to: p.id, rel: 'targets' })) {
      if (tasks.has(e.from)) continue
      const t = await q.node(e.from)
      tasks.set(e.from, String(t?.props.runner ?? 'unknown'))
      if ((t?.props.persistent as { value?: boolean } | undefined)?.value) services++
      if (t?.props.executes === 'remote') ci++
    }
    for (const e of await q.edges({ from: p.id, rel: 'realizes' })) capabilities.add(e.to)
    for (const e of await q.edges({ from: p.id, rel: 'depends_on' }))
      if ((await q.node(e.to))?.kind === 'library') libraries.add(e.to)
  }
  const loc = await levelLoc(q, at, packages)
  const modules = await codeTree(q, level)
  const skipped = (await q.meta()).onDemand.find((r) => r.kind === 'task')?.skipped ?? []
  return {
    level,
    packages: packages.length,
    ecosystems: count(packages.map((p) => String(p.props.ecosystem ?? 'other'))),
    aspects: count(packages.flatMap((p) => (p.aspects ?? []).map((a) => a.id))),
    tools: await Promise.all(
      [...tools]
        .sort((a, b) => b[1] - a[1])
        .map(async ([id, n]) => {
          const t = await q.node(id)
          return { tool: t ? refOf(t) : { id, kind: 'tool', label: id }, packages: n }
        }),
    ),
    tasks: {
      total: tasks.size,
      services,
      ci,
      byRunner: count([...tasks.values()]).map(({ id, count: c }) => ({ runner: id, count: c })),
      skipped,
    },
    capabilities: capabilities.size,
    libraries: libraries.size,
    ...(loc ? { loc } : {}),
    ...(modules ? { modules } : {}),
  }
}
