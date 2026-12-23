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
 * The packages of `repo`, and those no repo can be found for; every package when `repo` is
 * undefined. A walked repo holds the packages of the repos nested in it: a combined model says
 * so in their `repo` prop, and in a single-repo model there is no other repo to hold them.
 */
export async function packagesIn(q: SystemModelQuery, repo: string | undefined): Promise<Node[]> {
  const packages = await q.nodes({ kind: 'package' })
  if (repo === undefined) return packages
  const roots = await rootRepos(q)
  const only = roots.length === 1 && roots[0]!.id === repo
  const repos = await Promise.all(packages.map((p) => repoOf(q, p)))
  return packages.filter(
    (p, i) => repos[i] === undefined || repos[i] === repo || (only && p.props.repo === undefined),
  )
}
