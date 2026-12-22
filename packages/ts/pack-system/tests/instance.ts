/**
 * Checks a system-model instance (`@sdlc/system-model-contract`'s `Instance`) against the
 * system pack: each node's kind is known and its envelope and props are valid, each ref it
 * holds names a node of a kind the ref allows, and each edge's relation is known, its ends
 * are nodes of kinds the relation allows, and its props and evidence are valid. A test
 * helper until the checker (packet 4) takes it over.
 */
import {
  checkValue,
  createValidator,
  fits,
  localName,
  refSpec,
  type Ir,
  type RelationDef,
} from '@osdlc/pack-schema'

interface Node {
  id: string
  kind: string
  label: string
  parent?: string
  dir?: string
  aspects?: unknown[]
  props: Record<string, unknown>
}
interface Edge {
  from: string
  to: string
  rel: string
  props?: Record<string, unknown>
  evidence: unknown[]
}
export interface Instance {
  nodes: Node[]
  edges: Edge[]
}

/**
 * One way the instance fails the pack. `where` is a node's kind or an edge's relation; `value`
 * is what `path` points at in the node (envelope and props together) or the edge.
 */
export interface Finding {
  subject: string
  where: string
  path: string
  rule: string
  message: string
  value?: unknown
}

/** What a JSON pointer names in `root`. */
const pointer = (root: unknown, path: string): unknown =>
  path
    .split('/')
    .slice(1)
    .reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], root)

/** The ids a ref prop's value holds: itself, or a list's items or a map's values. */
const idsOf = (v: unknown): string[] =>
  typeof v === 'string'
    ? [v]
    : typeof v === 'object' && v !== null
      ? Object.values(v).flatMap(idsOf)
      : []

/** A node's envelope and props together, as `validate` reads it. */
function envelope(n: Node): Record<string, unknown> {
  const { id, label, parent, dir, aspects } = n
  const value: Record<string, unknown> = { id, label, parent, dir, aspects, ...n.props }
  for (const k of Object.keys(value)) if (value[k] === undefined) delete value[k]
  return value
}

export function checkInstance(ir: Ir, inst: Instance): Finding[] {
  const validate = createValidator(ir, { pack: 'system' })
  // An instance names kinds unqualified; the relations and refs name them qualified.
  const qualified = new Map(Object.keys(ir.kinds).map((k) => [localName(k), k]))
  const kindOf = new Map(inst.nodes.map((n) => [n.id, qualified.get(n.kind) ?? n.kind]))
  const valueOf = new Map(inst.nodes.map((n) => [n.id, envelope(n)]))
  // Each kind's ref props and their targets, worked out once.
  const refs = new Map(
    Object.values(ir.kinds).map((k) => [
      k.name,
      new Map(
        Object.entries(k.props).flatMap(([name, p]) => {
          const targets = refSpec(ir, p)?.ref
          return targets ? [[name, targets] as const] : []
        }),
      ),
    ]),
  )
  // An edge's rel is a relation's name, or its inverse read the other way.
  const rels = new Map<string, { def: RelationDef; reversed: boolean }>()
  for (const def of Object.values(ir.relations)) {
    if (def.pack !== 'system') continue
    rels.set(localName(def.name), { def, reversed: false })
    if (def.inverse) rels.set(def.inverse, { def, reversed: true })
  }
  const out: Finding[] = []
  for (const n of inst.nodes) {
    const value = valueOf.get(n.id)!
    const add = (path: string, rule: string, message: string) =>
      out.push({ subject: n.id, where: n.kind, path, rule, message, value: pointer(value, path) })
    const r = validate(n.kind, value)
    for (const i of r.issues) add(i.path, i.rule, i.message)
    for (const [name, targets] of refs.get(kindOf.get(n.id)!) ?? []) {
      for (const target of idsOf(value[name])) {
        const kind = kindOf.get(target)
        if (kind === undefined) add(`/${name}`, 'resolves', `no node ${target}`)
        else if (!fits(targets, kind))
          add(`/${name}`, 'resolves', `${target} is a ${localName(kind)}`)
      }
    }
  }
  for (const e of inst.edges) {
    const add = (path: string, rule: string, message: string) =>
      out.push({
        subject: `${e.from} ${e.rel} ${e.to}`,
        where: e.rel,
        path,
        rule,
        message,
        value: pointer(e, path),
      })
    const rel = rels.get(e.rel)
    if (!rel) {
      add('', 'relation', `unknown relation '${e.rel}'`)
      continue
    }
    const [from, to] = rel.reversed ? [rel.def.to, rel.def.from] : [rel.def.from, rel.def.to]
    for (const [end, id, allowed] of [
      ['from', e.from, from],
      ['to', e.to, to],
    ] as const) {
      const kind = kindOf.get(id)
      if (kind === undefined) add(`/${end}`, 'resolves', `no node ${id}`)
      else if (!fits(allowed, kind))
        add(`/${end}`, 'end', `a ${localName(kind)} is not a ${e.rel} ${end}`)
    }
    // A relation a ref stores, such as containment, allows what the holder's ref allows, and
    // its edge repeats what the ref holds.
    const via = rel.def.via
    const [holder, target] = rel.reversed ? [e.to, e.from] : [e.from, e.to]
    const [holderKind, targetKind] = [kindOf.get(holder), kindOf.get(target)]
    if (via && holderKind !== undefined && targetKind !== undefined) {
      const targets = refs.get(holderKind)?.get(via)
      const [h, t] = [localName(holderKind), localName(targetKind)]
      const [holderEnd, targetEnd] = rel.reversed ? ['/to', '/from'] : ['/from', '/to']
      if (!targets) add(holderEnd, 'end', `a ${h} has no ${via}`)
      else if (!fits(targets, targetKind)) add(targetEnd, 'end', `a ${h}'s ${via} is not a ${t}`)
      else if (!idsOf(valueOf.get(holder)![via]).includes(target))
        add(targetEnd, 'stored', `${holder}'s ${via} does not hold ${target}`)
    }
    const props = e.props ?? {}
    for (const [k, p] of Object.entries(rel.def.props)) {
      if (props[k] === undefined) {
        if (p.required) add(`/props/${k}`, 'required', 'is required')
        continue
      }
      for (const i of checkValue(ir, p, props[k])) add(`/props/${k}${i.path}`, i.rule, i.message)
    }
    for (const k of Object.keys(props))
      if (!Object.hasOwn(rel.def.props, k)) add(`/props/${k}`, 'strict', 'is not declared')
    for (const i of checkValue(ir, { list: { type: 'system.Evidence' } }, e.evidence))
      add(`/evidence${i.path}`, i.rule, i.message)
  }
  return out
}
