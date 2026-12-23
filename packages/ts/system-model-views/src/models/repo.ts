/** Which repo an element is in. Internal: the view models share it. */
import type { Node, SystemModelQuery } from '@osdlc/system-model-contract'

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
 * directories say the rest, as those of a nested repo are paths in the repo around it.
 */
export async function packagesIn(q: SystemModelQuery, repo: string | undefined): Promise<Node[]> {
  const packages = await q.nodes({ kind: 'package' })
  if (repo === undefined) return packages
  const roots = new Set((await rootRepos(q)).map((r) => r.id))
  const repos = await Promise.all(packages.map((p) => repoOf(q, p)))
  return packages.filter((p, i) => {
    const own = repos[i]
    if (own === undefined || own === repo) return true
    return p.props.repo === undefined && !(roots.has(repo) && roots.has(own))
  })
}
