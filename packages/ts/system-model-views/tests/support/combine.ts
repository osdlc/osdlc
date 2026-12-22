// Test support: joins per-repo instances into one, as a combining engine does.
/**
 * Joins per-repo instances into one workspace instance and links them.
 *
 * Ids of repo-scoped kinds (package, capability, task) are qualified with their repo,
 * purl-qualifier style: `pkg:npm/@osdlc/system-model?repo=github.com/osdlc/osdlc`.
 * Libraries, tools and repos are global: `pkg:npm/vue` in two repos is one node.
 *
 * Cross-repo links come from identity, not judgement. A package whose unqualified id
 * matches a library some repo consumes is that library's source, so it gets an
 * `alias_of` edge to it; a package another repo depends on is then reached through its
 * library node. Two packages aliasing one library are mirrors: one published identity
 * with two source copies.
 */
import type { Edge, Instance, Node } from '@osdlc/system-model-contract'

const GLOBAL_KINDS = new Set(['library', 'tool', 'repo'])

/** Why a package was linked to a library identity; see {@link combineInstances}. */
export type AliasBasis = 'consumed' | 'scoped' | 'name'

/** Package-name syntax per ecosystem; anything else is a label, not a name. */
const NAME: Record<string, RegExp> = {
  node: /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i,
  rust: /^[a-z0-9_-]+$/i,
}

function publishable(n: Node): boolean {
  const re = NAME[String(n.props.ecosystem)]
  return re ? re.test(n.label) : !/[\s/]/.test(n.label)
}

/** The repo node an instance walked: the one at the root directory. */
export function walkedRepo(inst: Instance): Node {
  const r = inst.nodes.find((n) => n.kind === 'repo' && n.dir === '')
  if (!r) throw new Error(`instance of ${inst.root} has no root repo node`)
  return r
}

export function qualifyId(id: string, repoId: string): string {
  return `${id}?repo=${repoId.replace(/^repo:/, '')}`
}

/** Qualifies the ids of one part, given the kinds of every node it can reference. */
function qualifier(kindOf: (id: string) => string | undefined, repoId: string) {
  return (id: string): string => {
    const kind = kindOf(id)
    return kind !== undefined && GLOBAL_KINDS.has(kind) ? id : qualifyId(id, repoId)
  }
}

export function combineInstances(parts: Instance[]): Instance {
  const nodes = new Map<string, Node>()
  const edges: Edge[] = []
  const sources = new Map<string, string[]>()
  const t = Date.now()
  for (const inst of parts) {
    const repo = walkedRepo(inst)
    const kinds = new Map(inst.nodes.map((n) => [n.id, n.kind]))
    const q = qualifier((id) => kinds.get(id), repo.id)
    for (const n of inst.nodes) {
      const id = q(n.id)
      const prev = nodes.get(id)
      if (prev) {
        // A global node seen again: keep the first, union tool roles.
        const roles = prev.props.roles as string[] | undefined
        for (const r of (n.props.roles as string[] | undefined) ?? [])
          if (roles && !roles.includes(r)) roles.push(r)
        continue
      }
      const scoped = !GLOBAL_KINDS.has(n.kind)
      nodes.set(id, {
        ...n,
        id,
        ...(n.parent ? { parent: q(n.parent) } : {}),
        props: {
          ...n.props,
          ...(scoped ? { repo: repo.id } : n.id === repo.id ? { root: inst.root } : {}),
        },
      })
      // Packages qualified by directory (`#dir`) are duplicates inside one repo, such
      // as fixtures; they are nobody's published identity. Nor is a manifest without a
      // package name, which manifest-graph labels by its role or path (a virtual Cargo
      // workspace is "Rust workspace").
      if (n.kind === 'package' && !n.id.includes('#') && publishable(n))
        sources.set(n.id, [...(sources.get(n.id) ?? []), id])
    }
    for (const e of inst.edges) edges.push({ ...e, from: q(e.from), to: q(e.to) })
  }
  let aliases = 0
  let mirrors = 0
  for (const [identity, ids] of sources) {
    const lib = nodes.get(identity)
    if (!lib && ids.length < 2) continue
    // How strong a same-id match is. A consumed or scoped id names one published thing;
    // a bare name shared by two repos (`site`, `web`) may be two unrelated packages, so
    // it is recorded for a person or a judgement step to confirm.
    const basis: AliasBasis = lib ? 'consumed' : identity.includes('/@') ? 'scoped' : 'name'
    if (!lib) {
      const first = nodes.get(ids[0]!)!
      nodes.set(identity, {
        id: identity,
        kind: 'library',
        label: first.label,
        props: { ecosystem: first.props.ecosystem },
      })
    }
    if (ids.length > 1) mirrors++
    for (const id of ids) {
      aliases++
      edges.push({
        from: id,
        to: identity,
        rel: 'alias_of',
        props: { basis },
        evidence: [
          {
            kind: 'derived',
            tier: 1,
            source: 'combine',
            found: `package id ${identity} in ${String(nodes.get(id)!.props.repo)}`,
          },
        ],
      })
    }
  }
  return {
    schema: 'system-model-instance/0',
    root: '',
    revision: parts.map((p) => `${walkedRepo(p).label}@${p.revision.slice(0, 10)}`).join(' '),
    producedAt: new Date().toISOString(),
    producers: [
      ...parts.flatMap((p) => p.producers.map((r) => ({ ...r, repo: walkedRepo(p).id }))),
      {
        id: 'combine',
        kinds: ['library'],
        rels: ['alias_of'],
        ran: true,
        ms: Date.now() - t,
        note: `${parts.length} repos; ${aliases} packages linked to a library identity; ${mirrors} identities with more than one source`,
      },
    ],
    nodes: [...nodes.values()],
    edges,
  }
}
