/**
 * The IR: every declaration of a set of packs, resolved. Names are qualified (`base.Document`),
 * records and kinds are flattened (inherited and augmented properties in place, in order),
 * and every reference is known to exist. The validator and the emitters read only this.
 *
 * Node-free, and exported alone as `@osdlc/pack-schema/ir`, so a browser bundle can read a
 * pack's names and refs without the compiler.
 */
import {
  ANY_KIND,
  type DocumentSpec,
  type EnumValue,
  type Links,
  type Prop,
  type Rule,
  type Spec,
} from './pack.ts'
import { isAlias } from './names.ts'

export type { Links }

export interface Ir {
  packs: Record<string, { version: string; description?: string; requires: Record<string, string> }>
  /** Aliases and records, by qualified name: the names a spec's `type` resolves in. */
  types: Record<string, AliasDef | RecordDef>
  enums: Record<string, EnumDef>
  kinds: Record<string, KindDef>
  relations: Record<string, RelationDef>
}

interface Named {
  /** The qualified name: `<pack>.<name>`. */
  name: string
  pack: string
  description?: string
}

export interface AliasDef extends Named {
  spec: Spec
}

export interface RecordDef extends Named {
  /**
   * Whether properties beyond `props` are an error. A key `<pack>.<prop>` whose pack is not
   * loaded is never one: it belongs to an augment this reader does not have.
   */
  strict: boolean
  props: Record<string, Prop>
  /** Inherited rules first, then the record's own. */
  rules: Rule[]
}

export interface KindDef extends RecordDef {
  /** The version of the kind's shape, when it declares one. */
  version?: string
  meta: Record<string, unknown>
  /** `type`, when set, is the document type that names this kind; its `type` prop is that const. */
  document: DocumentSpec & { links: Links }
}

export interface EnumDef extends Named {
  values: EnumValue[]
}

/**
 * An edge between kinds: declared in `relations`, or implied by a ref prop. An end is `['*']`
 * for any kind.
 */
export interface RelationDef extends Named {
  from: string[]
  to: string[]
  /**
   * For an edge a ref stores, implied or declared: the prop of each holding kind. The pairs it
   * allows are that prop's targets on each holder, which a declared `'*'` end does not show.
   */
  via?: string
  inverse?: string
  props: Record<string, Prop>
  meta: Record<string, unknown>
}

/** Whether a relation's end, or a ref's targets, admit `kind`. `'*'` admits any kind. */
export const fits = (end: readonly string[], kind: string): boolean =>
  end[0] === ANY_KIND || end.includes(kind)

/** The ref spec a prop holds, itself or as list items or map values, through aliases. */
export function refSpec(ir: Ir, s: Spec, seen = new Set<string>()): Spec | undefined {
  if (s.ref) return s
  if (s.list) return refSpec(ir, s.list, seen)
  if (s.map) return refSpec(ir, s.map, seen)
  const t = s.type === undefined ? undefined : ir.types[s.type]
  if (!t || !isAlias(t) || seen.has(t.name)) return undefined
  return refSpec(ir, t.spec, seen.add(t.name))
}

/** The name after the pack: `base.Document` is `Document`. */
export const localName = (qualified: string): string => qualified.slice(qualified.indexOf('.') + 1)

/** A kind by qualified name, or by local name when exactly one pack declares it. */
export function findKind(ir: Ir, name: string): KindDef | undefined {
  if (Object.hasOwn(ir.kinds, name)) return ir.kinds[name]
  const hits = Object.values(ir.kinds).filter((k) => localName(k.name) === name)
  return hits.length === 1 ? hits[0] : undefined
}

/** The values an `enum` spec admits: a named enum's or the inline list. */
export const enumValues = (ir: Ir, e: string | string[]): string[] =>
  typeof e === 'string' ? (ir.enums[e]?.values.map((v) => v.value) ?? []) : e
