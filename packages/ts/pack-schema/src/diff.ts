/**
 * Comparing two versions of a pack's `pack.json`: what changed, and the smallest version bump
 * the changes need. Not part of the public API: the `diff` command is.
 *
 * A change is `breaking` when a value that was valid may fail, or a name a consumer may use is
 * gone. Whatever this module cannot show to be harmless is breaking: a changed pattern, say, or a
 * key it does not know. Only the two files are read, so what a pack inherits from a pack it
 * requires is not seen.
 */
import semver from 'semver'
import { ANY_KIND, ruleSpec } from './pack.ts'
import type {
  DocumentSpec,
  EnumValue,
  KindDecl,
  Pack,
  Prop,
  RecordDecl,
  RelationDecl,
  Rule,
  Spec,
} from './pack.ts'
import { canonical } from './values.ts'

/** What a change does to a consumer: breaks it, gives it something new, or neither. */
export const LEVELS = ['breaking', 'addition', 'patch'] as const
export type Level = (typeof LEVELS)[number]

export const BUMPS = ['major', 'minor', 'patch', 'none'] as const
export type Bump = (typeof BUMPS)[number]

export interface Change {
  level: Level
  /** Where in `pack.json`: `kinds.note.props.state`. Empty for the pack as a whole. */
  path: string
  message: string
}

export interface PackDiff {
  /** The breaking changes first, then the additions, each in the order of the files. */
  changes: Change[]
  /** The smallest bump the changes need. */
  bump: Bump
  /** The smallest version that makes that bump. */
  needs: string
  /** Whether the new version is `needs` or later. */
  ok: boolean
}

/** Compare two versions of one pack. Both versions must be semver. */
export function diffPacks(from: Pack, to: Pack): PackDiff {
  const found = changes(from, to)
  const level = LEVELS.find((l) => found.some((c) => c.level === l))
  const bump = bumpFor(level, from.version)
  const needs = bump === 'none' ? from.version : semver.inc(from.version, bump)!
  // A prerelease counts as the release it leads to, once it is later than the old version.
  const { major, minor, patch } = semver.parse(to.version)!
  const ok =
    bump === 'none'
      ? semver.gte(to.version, needs)
      : semver.gt(to.version, from.version) && semver.gte(`${major}.${minor}.${patch}`, needs)
  return {
    changes: found.sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level)),
    bump,
    needs,
    ok,
  }
}

/** The bump a level needs. While a pack is 0.x, a minor release may break it. */
function bumpFor(level: Level | undefined, version: string): Bump {
  if (level === undefined) return 'none'
  if (level === 'breaking' && semver.major(version) > 0) return 'major'
  return level === 'patch' ? 'patch' : 'minor'
}

const show = (v: unknown): string => JSON.stringify(v) ?? 'unset'

const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b)

const get = <T>(o: Record<string, T> | undefined, key: string): T | undefined =>
  o && Object.hasOwn(o, key) ? o[key] : undefined

const union = (a: object | undefined, b: object | undefined): string[] => [
  ...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]),
]

function changes(from: Pack, to: Pack): Change[] {
  const out: Change[] = []
  const add = (level: Level, path: string, message: string) =>
    void out.push({ level, path, message })

  /** Each entry of two maps: one only `a` has is removed, one only `b` has is added. */
  function entries<T>(
    a: Record<string, T> | undefined,
    b: Record<string, T> | undefined,
    path: string,
    both: (a: T, b: T, path: string) => void,
    onlyIn: {
      a?: (a: T, path: string, key: string) => void
      b?: (b: T, path: string, key: string) => void
    } = {},
  ): void {
    for (const key of union(a, b)) {
      const [x, y] = [get(a, key), get(b, key)]
      const at = `${path}.${key}`
      if (x !== undefined && y !== undefined) both(x, y, at)
      else if (x !== undefined) (onlyIn.a ?? (() => add('breaking', at, 'removed')))(x, at, key)
      else if (y !== undefined) (onlyIn.b ?? (() => add('addition', at, 'added')))(y, at, key)
    }
  }

  /** Text and free-form keys, which no check reads. */
  function docs<T extends object>(a: T, b: T, keys: (keyof T & string)[], path: string): void {
    for (const k of keys) if (!same(a[k], b[k])) add('patch', path ? `${path}.${k}` : k, 'changed')
  }

  /** A key whose every change breaks a consumer. */
  function fixed(a: unknown, b: unknown, path: string): void {
    if (!same(a, b)) add('breaking', path, `changed from ${show(a)} to ${show(b)}`)
  }

  /** A set of names, where fewer is breaking and more is an addition; `*` admits any. */
  function names(a: string[], b: string[], path: string): void {
    const any = [a.includes(ANY_KIND), b.includes(ANY_KIND)]
    if (any[0] && any[1]) return
    if (any[0]) return add('breaking', path, `narrowed from any kind to ${b.join(', ')}`)
    if (any[1]) return add('addition', path, 'widened to any kind')
    values(a, b, path)
  }

  function values(a: string[], b: string[], path: string): void {
    for (const v of a) if (!b.includes(v)) add('breaking', path, `'${v}' removed`)
    for (const v of b) if (!a.includes(v)) add('addition', path, `'${v}' added`)
  }

  function spec(a: Spec, b: Spec, path: string): void {
    for (const key of union(a, b)) {
      const k = key as keyof Prop
      const [x, y] = [(a as Prop)[k], (b as Prop)[k]]
      const at = `${path}.${k}`
      // A prop's own keys: `prop` reads them together.
      if (k === 'required' || k === 'default' || same(x, y)) continue
      if (k === 'description') add('patch', at, 'changed')
      else if (k === 'ref' && x && y) names(x as string[], y as string[], at)
      else if (k === 'enum' && Array.isArray(x) && Array.isArray(y)) values(x, y, at)
      else if ((k === 'list' || k === 'map') && x && y) spec(x as Spec, y as Spec, at)
      else if (k === 'type' && x === 'integer' && y === 'number')
        add('addition', at, 'widened from integer to number')
      else if (k === 'nullable' || k === 'unique') {
        // Absent is false. `nullable` lets a value in; `unique` keeps one out.
        if (Boolean(x) === Boolean(y)) continue
        add(Boolean(y) === (k === 'nullable') ? 'addition' : 'breaking', at, y ? 'set' : 'removed')
      } else if (LOOSER[k]) {
        const looser = y === undefined || (x !== undefined && LOOSER[k](x as number, y as number))
        add(looser ? 'addition' : 'breaking', at, `changed from ${show(x)} to ${show(y)}`)
      } else add('breaking', at, `changed from ${show(x)} to ${show(y)}`)
    }
  }

  function prop(a: Prop, b: Prop, path: string): void {
    spec(a, b, path)
    if (!needed(a) && needed(b)) add('breaking', path, 'now required')
    else if (needed(a) && !needed(b)) add('addition', path, 'no longer required')
    if (same(a.default, b.default)) return
    // Without its default, or with another, a value that leaves the prop out reads differently.
    if (a.default === undefined) add('addition', `${path}.default`, `set to ${show(b.default)}`)
    else fixed(a.default, b.default, `${path}.default`)
  }

  const newProp = (b: Prop, path: string) =>
    add(
      needed(b) ? 'breaking' : 'addition',
      path,
      needed(b) ? 'added, and it is required' : 'added',
    )

  const props = (a: Props | undefined, b: Props | undefined, path: string) =>
    entries(a, b, `${path}.props`, prop, { b: newProp })

  function record(a: RecordDecl, b: RecordDecl, path: string): void {
    docs(a, b, ['description'], path)
    fixed(a.extends ?? [], b.extends ?? [], `${path}.extends`)
    // Unset takes `strict` from the bases, one of which may set it.
    const strict = (r: RecordDecl) => r.strict ?? (r.extends?.length ? undefined : false)
    const [s, t] = [strict(a), strict(b)]
    if (s !== t)
      add(
        t === false || s === true ? 'addition' : 'breaking',
        `${path}.strict`,
        `changed from ${s ?? 'inherited'} to ${t ?? 'inherited'}`,
      )
    // A prop a record stops or starts declaring may stand in a base of this pack, where the
    // inherited one is what it is compared with.
    entries(a.props, b.props, `${path}.props`, prop, {
      a: (x, at, key) => {
        const base = inherited(to, b, key)
        if (base) prop(x, base, at)
        else add('breaking', at, 'removed')
      },
      b: (y, at, key) => {
        const base = inherited(from, a, key)
        if (base) prop(base, y, at)
        else newProp(y, at)
      },
    })
    rules(a.rules ?? [], b.rules ?? [], `${path}.rules`)
  }

  function rules(a: Rule[], b: Rule[], path: string): void {
    const [was, now] = [a.map(checks), b.map(checks)]
    for (const [i, r] of a.entries())
      if (!now.includes(was[i]!)) add('addition', path, `removed ${show(r)}`)
    for (const [i, r] of b.entries())
      if (!was.includes(now[i]!)) add('breaking', path, `added ${show(r)}`)
      else if (!a.some((x) => same(x, r))) add('patch', `${path}.${i}`, 'wording changed')
  }

  function kind(a: KindDecl, b: KindDecl, path: string): void {
    record(a, b, path)
    docs(a, b, ['meta'], path)
    if (a.version !== b.version)
      add('addition', `${path}.version`, `changed from ${show(a.version)} to ${show(b.version)}`)
    const [x, y] = [binding(a.document), binding(b.document)]
    for (const k of union(x, y)) fixed(x[k], y[k], `${path}.document.${k}`)
  }

  function enumeration(a: EnumValue[], b: EnumValue[], path: string): void {
    values(
      a.map((v) => v.value),
      b.map((v) => v.value),
      path,
    )
    for (const v of a) {
      const w = b.find((x) => x.value === v.value)
      if (w) docs(v, w, ['description', 'meta'], `${path}.${v.value}`)
    }
  }

  function relation(a: RelationDecl, b: RelationDecl, path: string): void {
    docs(a, b, ['description', 'meta'], path)
    names(a.from, b.from, `${path}.from`)
    names(a.to, b.to, `${path}.to`)
    fixed(a.inverse, b.inverse, `${path}.inverse`)
    props(a.props, b.props, path)
  }

  docs(from, to, ['description'], '')
  entries(
    from.requires,
    to.requires,
    'requires',
    (a, b, at) => {
      if (a !== b)
        add(semver.subset(a, b) ? 'addition' : 'breaking', at, `changed from ${a} to ${b}`)
    },
    { b: (range, at) => add('breaking', at, `added, at ${range}`) },
  )
  entries(from.enums, to.enums, 'enums', enumeration)
  entries(from.aliases, to.aliases, 'aliases', spec)
  entries(from.records, to.records, 'records', record)
  entries(from.kinds, to.kinds, 'kinds', kind)
  entries(from.relations, to.relations, 'relations', relation)
  // A new target adds props to a kind or record that has values already.
  const augmented = union(from.augment, to.augment)
  for (const t of augmented)
    props(get(from.augment, t)?.props, get(to.augment, t)?.props, `augment.${t}`)

  // Order is all that is left to differ: of declarations, props, enum values or ref targets.
  const content = (p: Pack) => JSON.stringify({ ...p, version: undefined })
  if (!out.length && content(from) !== content(to))
    add('patch', '', 'written differently, such as in another order')
  return out
}

type Props = Record<string, Prop>

/** The bounds, each with whether a change from `a` to `b` admits all it did. */
const LOOSER: Partial<Record<string, (a: number, b: number) => boolean>> = {
  minLength: (a, b) => b < a,
  minimum: (a, b) => b < a,
  minItems: (a, b) => b < a,
  maxLength: (a, b) => b > a,
  maximum: (a, b) => b > a,
  maxItems: (a, b) => b > a,
  pattern: () => false,
  format: () => false,
}

/** Whether a value must give the prop: a default stands in for one it leaves out. */
const needed = (p: Prop): boolean => p.required === true && p.default === undefined

/** The prop `key` that `r` takes from the records of `pack` it extends, the last one winning. */
function inherited(
  pack: Pack,
  r: RecordDecl,
  key: string,
  seen: readonly string[] = [],
): Prop | undefined {
  for (const base of [...(r.extends ?? [])].reverse()) {
    if (!base.startsWith(`${pack.pack}.`) || seen.includes(base)) continue
    const b = get(pack.records, base.slice(pack.pack.length + 1))
    const hit = b && (get(b.props, key) ?? inherited(pack, b, key, [...seen, base]))
    if (hit) return hit
  }
  return undefined
}

/** A rule as what it checks: without its message, or the description of the spec it holds. */
function checks(rule: Rule): string {
  const [name, { message: _, ...body }] = Object.entries(rule)[0] as [string, { message?: string }]
  const s = ruleSpec(rule)
  return canonical({ [name]: s ? { ...body, spec: undescribed(s) } : body })
}

/** A spec without its descriptions: `canonical` leaves out a key that is undefined. */
function undescribed(s: Spec): object {
  return {
    ...s,
    description: undefined,
    ...(s.list && { list: undescribed(s.list) }),
    ...(s.map && { map: undescribed(s.map) }),
  }
}

/** A document binding with its defaults filled in, so writing one out is no change. */
function binding(d: DocumentSpec | undefined): Record<string, unknown> {
  const folder = d?.folder ?? d?.type
  return { ...d, links: d?.links ?? 'id', ...(folder !== undefined && { folder }) }
}
