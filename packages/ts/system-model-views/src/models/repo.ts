/** Which repo an element is in. Internal: the view models share it. */
import type { Node, SystemModelQuery } from '@osdlc/system-model-contract'

/** The repo an element belongs to: its `repo` prop, else the root of its parent chain. */
export async function repoOf(q: SystemModelQuery, n: Node): Promise<string | undefined> {
  if (typeof n.props.repo === 'string') return n.props.repo
  let cur: Node | undefined = n
  while (cur?.parent) cur = await q.node(cur.parent)
  return cur?.kind === 'repo' ? cur.id : undefined
}

/** The packages of `repo`, and those no repo can be found for; every package without one. */
export async function packagesIn(q: SystemModelQuery, repo: string | undefined): Promise<Node[]> {
  const packages = await q.nodes({ kind: 'package' })
  if (repo === undefined) return packages
  const repos = await Promise.all(packages.map((p) => repoOf(q, p)))
  return packages.filter((_, i) => repos[i] === undefined || repos[i] === repo)
}
