/**
 * TypeScript types for one pack: a type per kind, record, alias and enum it declares, the
 * `Kind` and `Relation` unions, and `Kinds` and `Relations` maps (of its `relations` block, less
 * those a ref stores). A type from another pack is written inline, so the file imports nothing. A
 * property is optional only when it is neither required nor defaulted: the types describe a value
 * after validation.
 */
import { enumValues, localName, type AliasDef, type Ir, type RecordDef } from '../ir.ts'
import { isAlias, pascal } from '../names.ts'
import type { Prop, Spec } from '../pack.ts'

const SCALARS: Record<string, string> = {
  string: 'string',
  integer: 'number',
  number: 'number',
  boolean: 'boolean',
}

const doc = (text: string | undefined, indent = '') =>
  text === undefined ? '' : `${indent}/** ${text.replaceAll('*/', '*\\/')} */\n`

/** A declaration's comment: its text, and the `tag` line under it. */
const block = (text: string | undefined, tag: string | undefined) => {
  if (tag === undefined) return doc(text)
  if (text === undefined) return `/** ${tag} */\n`
  const lines = [...text.replaceAll('*/', '*\\/').trimEnd().split('\n'), '', tag]
  return `/**\n${lines.map((l) => ` * ${l}`.trimEnd()).join('\n')}\n */\n`
}

const key = (k: string) => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? k : `'${k}'`)
const literal = (v: unknown) =>
  typeof v === 'string'
    ? `'${JSON.stringify(v).slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'")}'`
    : JSON.stringify(v)
const union = (values: unknown[]) => values.map(literal).join(' | ')

/**
 * Whether an alias reaches itself through aliases alone, as `Tree: { map: { type: Tree } }` does;
 * with `lists` false, by a path that passes no list.
 */
function containsItself(ir: Ir, alias: AliasDef, lists: boolean): boolean {
  const seen = new Set<string>()
  const reaches = (s: Spec): boolean => {
    if (s.list) return lists && reaches(s.list)
    if (s.map) return reaches(s.map)
    const t = s.type === undefined ? undefined : ir.types[s.type]
    if (!t || !isAlias(t)) return false
    if (t.name === alias.name) return true
    return !seen.has(t.name) && (seen.add(t.name), reaches(t.spec))
  }
  return reaches(alias.spec)
}

/**
 * The TypeScript source for one pack: an interface for each kind and record, a type for each alias
 * and enum, the unions `Kind` and `Relation`, and the maps `Kinds` and `Relations`. While the
 * pack's version is 0.x, each is tagged `@experimental`, because a minor release may change it.
 *
 * @experimental
 */
export function emitTypes(ir: Ir, pack: string): string {
  const own = (def: { pack: string }) => def.pack === pack
  const tag = ir.packs[pack]?.version.startsWith('0.') ? '@experimental' : undefined

  // The names this file declares that hide a global the emitted types use.
  const hidden = new Set([
    ...[...Object.values(ir.types), ...Object.values(ir.enums)]
      .filter(own)
      .map((d) => localName(d.name)),
    ...Object.values(ir.kinds)
      .filter(own)
      .map((k) => pascal(localName(k.name))),
  ])
  // Set while an alias that contains itself, not in a list, is written: TypeScript resolves a
  // `Record`'s arguments at once, so `type T = Record<string, T>` is an error where an index
  // signature or an array of `T` is not.
  let recursive = false

  // Another pack's types written inline, outermost first; one that contains itself is `unknown`
  // where it recurs.
  const inlining: string[] = []

  const ts = (s: Spec): string => (s.nullable ? `${shape(s)} | null` : shape(s))

  function shape(s: Spec): string {
    if (s.type !== undefined) {
      const named = ir.types[s.type]
      if (!named) return SCALARS[s.type] ?? 'unknown'
      if (own(named)) return localName(named.name)
      // An alias in a record's cycle is written through: the record is where the cycle is cut.
      if (isAlias(named) && !containsItself(ir, named, true)) return ts(named.spec)
      if (inlining.includes(named.name)) return 'unknown'
      inlining.push(named.name)
      const out = isAlias(named) ? ts(named.spec) : inline(named)
      inlining.pop()
      return out
    }
    if (s.enum !== undefined)
      return typeof s.enum === 'string' && own(ir.enums[s.enum]!)
        ? localName(s.enum)
        : union(enumValues(ir, s.enum))
    if ('const' in s) return literal(s.const)
    if (s.list) {
      const item = ts(s.list)
      if (!/[|&{]/.test(item)) return `${item}[]`
      return hidden.has('Array') ? `(${item})[]` : `Array<${item}>`
    }
    if (s.map)
      return recursive || hidden.has('Record')
        ? `{ [key: string]: ${ts(s.map)} }`
        : `Record<string, ${ts(s.map)}>`
    return 'string'
  }

  const optional = (p: Prop) => !p.required && p.default === undefined
  const field = (k: string, p: Prop) => `${key(k)}${optional(p) ? '?' : ''}: ${ts(p)}`
  const inline = (r: RecordDef) =>
    `{ ${Object.entries(r.props)
      .map(([k, p]) => field(k, p))
      .join('; ')} }`
  const body = (props: Record<string, Prop>) =>
    Object.entries(props)
      .map(([k, p]) => `${doc(p.description, '  ')}  ${field(k, p)}\n`)
      .join('')
  const iface = (name: string, description: string | undefined, props: Record<string, Prop>) =>
    `${block(description, tag)}export interface ${name} {${Object.keys(props).length ? `\n${body(props)}` : ''}}\n`

  const out: string[] = [`// Generated by @osdlc/pack-schema from pack '${pack}'. Do not edit.\n`]
  for (const e of Object.values(ir.enums).filter(own))
    out.push(
      `${block(e.description, tag)}export type ${localName(e.name)} = ${union(e.values.map((v) => v.value))}\n`,
    )
  for (const t of Object.values(ir.types).filter(own)) {
    recursive = isAlias(t) && containsItself(ir, t, false)
    out.push(
      isAlias(t)
        ? `${block(t.description, tag)}export type ${localName(t.name)} = ${ts(t.spec)}\n`
        : iface(localName(t.name), t.description, t.props),
    )
  }
  recursive = false
  const kinds = Object.values(ir.kinds).filter(own)
  for (const k of kinds) out.push(iface(pascal(localName(k.name)), k.description, k.props))
  // A relation a ref stores is in its kind's type already, as the ref prop.
  const relations = Object.values(ir.relations).filter((r) => own(r) && r.via === undefined)
  for (const r of relations)
    out.push(iface(`${pascal(localName(r.name))}Props`, r.description, r.props))

  const names = (defs: { name: string }[]) =>
    defs.length ? union(defs.map((d) => localName(d.name))) : 'never'
  const map = (defs: { name: string }[], suffix: string) =>
    defs.map((d) => `  ${localName(d.name)}: ${pascal(localName(d.name))}${suffix}\n`).join('')
  out.push(`${block('The kinds this pack declares.', tag)}export type Kind = ${names(kinds)}\n`)
  out.push(
    `${block("Each kind's type.", tag)}export interface Kinds {${kinds.length ? `\n${map(kinds, '')}` : ''}}\n`,
  )
  out.push(
    `${block('The relations this pack declares, but those a ref stores.', tag)}export type Relation = ${names(relations)}\n`,
  )
  out.push(
    `${block("Each such relation's properties.", tag)}export interface Relations {${relations.length ? `\n${map(relations, 'Props')}` : ''}}\n`,
  )
  return out.join('\n')
}
