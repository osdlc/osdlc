/** Which repo an element is in. Internal: the view models share it. */
import type { Node, SystemModelQuery } from '@osdlc/system-model-contract'
import type { LevelSpec } from './types.ts'

/** The repo an element belongs to: its `repo` prop, else the root of its parent chain. */
export async function repoOf(q: SystemModelQuery, n: Node): Promise<string | undefined> {
  if (typeof n.props.repo === 'string') return n.props.repo
  let cur: Node | undefined = n
  while (cur?.parent) cur = await q.node(cur.parent)
  return cur?.kind === 'repo' ? cur.id : undefined
}

/** The repos walked: the ones at a root directory, not those nested in another. */
export async function rootRepos(q: SystemModelQuery): Promise<Node[]> {
  return (await q.nodes({ kind: 'repo' })).filter((r) => r.dir === '')
}

/**
 * The packages that can be in `repo`; every package when it is undefined. The `repo` prop
 * decides where there is one. Without it, only a package of another root repo is left out:
 * directories say the rest, as those of a nested repo are paths in the repo around it. So a
 * caller that passes a nested repo filters by directory too.
 */
export async function packagesIn(q: SystemModelQuery, repo: string | undefined): Promise<Node[]> {
  const packages = await q.nodes({ kind: 'package' })
  if (repo === undefined) return packages
  const roots = new Set((await rootRepos(q)).map((r) => r.id))
  // The root repo around a nested one, when its parent names it.
  const nested = roots.has(repo) ? undefined : await q.node(repo)
  const home = (nested && (await repoOf(q, nested))) ?? repo
  // Reading the parents costs a request for each over the read API: only where they decide.
  const apart = roots.size > 1 && roots.has(home)
  const keep = await Promise.all(
    packages.map(async (p) => {
      if (p.props.repo !== undefined) return p.props.repo === repo
      const own = apart ? await repoOf(q, p) : undefined
      return own === undefined || own === home || !roots.has(own)
    }),
  )
  return packages.filter((_, i) => keep[i])
}

/**
 * A repo's directory in the paths of what it holds: its `dir` when it is nested in the repo
 * that was walked, and the root when it was walked itself. A combined model can hold one that
 * was both: its node may be the nested one, but its elements name it in their `repo` prop.
 */
export async function repoDir(q: SystemModelQuery, r: Node): Promise<string> {
  if (!r.dir) return ''
  const walked = (n: Node) => n.props.repo === r.id
  if ((await q.nodes({ kind: 'package' })).some(walked)) return ''
  return (await q.nodes({ kind: 'module', parent: r.id })).some(walked) ? '' : r.dir
}

/** The directory a level sits at: an empty `dir` is the named repo's own directory. */
export async function levelDir(q: SystemModelQuery, level: LevelSpec): Promise<string> {
  if (level.dir !== '' || level.repo === undefined) return level.dir
  const repo = await q.node(level.repo)
  return repo ? repoDir(q, repo) : ''
}

/** Whether the model is of one walk: one root repo, and no element that names another. */
export async function oneWalk(q: SystemModelQuery): Promise<boolean> {
  const walks = new Set<unknown>((await rootRepos(q)).map((r) => r.id))
  for (const kind of ['package', 'module'])
    for (const n of await q.nodes({ kind })) if (n.props.repo !== undefined) walks.add(n.props.repo)
  return walks.size === 1
}
