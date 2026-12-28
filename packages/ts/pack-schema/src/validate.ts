/**
 * The validator: checks a value against a kind of the IR and returns it with defaults
 * filled. Rules see the value after defaults.
 */
import {
  enumValues,
  findKind,
  localName,
  type Ir,
  type KindDef,
  type Links,
  type RecordDef,
} from './ir.ts'
import { foreignKey, isAlias } from './names.ts'
import type { Rule, Spec } from './pack.ts'
import { evaluateRule, ruleMessage, ruleOf } from './rules.ts'
import { constraints, read, regex } from './values.ts'
import { refPattern } from './wikilink.ts'

/**
 * One way a value fails. `rule` is the constraint that failed: `required`, `pattern`, `contains`, …
 *
 * @experimental
 */
export interface Issue {
  /** A JSON pointer into the value: `/tags/0`. Empty for the value itself. */
  path: string
  message: string
  rule: string
}

/**
 * What a validator returns: the value with defaults filled when it is valid, else the issues.
 *
 * @experimental
 */
export type Result<T> =
  { ok: true; value: T; issues: [] } | { ok: false; value: unknown; issues: Issue[] }

/**
 * Checks a value of `kind`. Typed by a kind→type map, such as a pack's generated `Kinds`.
 *
 * @experimental
 */
export type Validate<K> = <N extends keyof K & string>(kind: N, value: unknown) => Result<K[N]>

/**
 * Options for `createValidator`.
 *
 * @experimental
 */
export interface ValidatorOptions {
  /** The pack whose local kind names win when another pack shares one. */
  pack?: string
}

/**
 * A validator over `ir`. A kind is named qualified (`intent.principle`) or by its local name:
 * one in `options.pack`, else one only one pack declares.
 *
 * @experimental
 */
export function createValidator<K = Record<string, unknown>>(
  ir: Ir,
  options: ValidatorOptions = {},
): Validate<K> {
  const kinds = new Map<string, KindDef>()
  for (const name of Object.keys(ir.kinds))
    for (const n of [name, localName(name)]) {
      const def = findKind(ir, n)
      if (def) kinds.set(n, def)
    }
  for (const def of Object.values(ir.kinds))
    if (def.pack === options.pack) kinds.set(localName(def.name), def)
  const memo = newMemo(ir)
  return <N extends keyof K & string>(kind: N, value: unknown): Result<K[N]> => {
    const def = kinds.get(kind)
    if (!def)
      return {
        ok: false,
        value,
        issues: [{ path: '', message: `unknown kind '${kind}'`, rule: 'kind' }],
      }
    const ctx = newCtx(ir, memo, def.document.links, def.document.crossProject)
    const out = record(ctx, def, value, '')
    return ctx.issues.length
      ? { ok: false, value: out, issues: ctx.issues }
      : { ok: true, value: out as K[N], issues: [] }
  }
}

/**
 * The issues of one value against one spec, refs encoded as `links` says, and with a project
 * before the id admitted when `crossProject` is set.
 *
 * @experimental
 */
export function checkValue(
  ir: Ir,
  spec: Spec,
  value: unknown,
  links: Links = 'id',
  crossProject = false,
): Issue[] {
  const ctx = newCtx(ir, newMemo(ir), links, crossProject)
  check(ctx, spec, value, '')
  return ctx.issues
}

/** `value`, which `spec` admits, with the defaults of the records in it filled as the validator does. */
export function fillDefaults(ir: Ir, spec: Spec, value: unknown, links: Links): unknown {
  return check(newCtx(ir, newMemo(ir), links), spec, value, '')
}

interface Ctx {
  ir: Ir
  /** The ref encoding to check against: `links` and `crossProject`, as in `DocumentSpec`. */
  links: Links
  crossProject: boolean
  /** The ref patterns of that encoding, by spec. */
  refs: Map<Spec, RegExp>
  issues: Issue[]
  memo: Memo
}

/** What a validator works out once per spec, or once per IR, rather than once per value. */
interface Memo {
  /** Each ref encoding's patterns, by spec; the encoding is keyed `<links>:<crossProject>`. */
  refs: Map<string, Map<Spec, RegExp>>
  enums: Map<Spec, Set<unknown>>
  /** A key `<pack>.<prop>` whose pack is not loaded: an augment this reader lacks. */
  foreign: (key: string) => boolean
}

const newMemo = (ir: Ir): Memo => ({
  refs: new Map(),
  enums: new Map(),
  foreign: foreignKey(ir),
})

const newCtx = (ir: Ir, memo: Memo, links: Links, crossProject = false): Ctx => ({
  ir,
  links,
  crossProject,
  refs: once(memo.refs, `${links}:${crossProject}`, () => new Map()),
  issues: [],
  memo,
})

function once<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let v = map.get(key)
  if (v === undefined) map.set(key, (v = make()))
  return v
}

const issue = (ctx: Ctx, path: string, message: string, rule: string) =>
  void ctx.issues.push({ path, message, rule })

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)

const pointer = (path: string, key: string | number) =>
  `${path}/${String(key).replaceAll('~', '~0').replaceAll('/', '~1')}`

function record(ctx: Ctx, def: RecordDef, value: unknown, path: string): unknown {
  if (!isObject(value)) return (issue(ctx, path, 'must be an object', 'type'), value)
  // Collected as entries, so a `__proto__` key is a key like any other.
  const entries: [string, unknown][] = []
  for (const [k, p] of Object.entries(def.props)) {
    const given = read(value, k)
    const v = given === undefined ? structuredClone(p.default) : given
    if (v === undefined) {
      if (p.required) issue(ctx, pointer(path, k), 'is required', 'required')
      continue
    }
    entries.push([k, check(ctx, p, v, pointer(path, k))])
  }
  for (const k of Object.keys(value))
    if (!Object.hasOwn(def.props, k)) {
      if (def.strict && !ctx.memo.foreign(k))
        issue(ctx, pointer(path, k), `is not a property of ${def.name}`, 'strict')
      else entries.push([k, value[k]])
    }
  const out: Record<string, unknown> = Object.fromEntries(entries)
  for (const r of def.rules) rule(ctx, r, out, path)
  return out
}

const BUILTIN: Record<string, (v: unknown) => boolean> = {
  string: (v) => typeof v === 'string',
  integer: (v) => Number.isInteger(v),
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  boolean: (v) => typeof v === 'boolean',
}

/** Check `value` against `spec`, returning it with defaults filled in nested records. */
function check(ctx: Ctx, spec: Spec, value: unknown, path: string): unknown {
  if (value === null && spec.nullable) return value
  let v = value
  const fail = (message: string, rule = 'type') => issue(ctx, path, message, rule)
  if (spec.type !== undefined) {
    const builtin = BUILTIN[spec.type]
    const named = ctx.ir.types[spec.type]
    if (builtin) {
      if (!builtin(v)) fail(`must be ${spec.type === 'integer' ? 'an' : 'a'} ${spec.type}`)
    } else if (named)
      v = isAlias(named) ? check(ctx, named.spec, v, path) : record(ctx, named, v, path)
  } else if (spec.enum !== undefined) {
    const e = spec.enum
    const values = once(ctx.memo.enums, spec, () => new Set(enumValues(ctx.ir, e)))
    if (!values.has(v)) fail(`must be one of ${[...values].join(', ')}`, 'enum')
  } else if ('const' in spec) {
    if (v !== spec.const) fail(`must be ${JSON.stringify(spec.const)}`, 'const')
  } else if (spec.list) {
    if (!Array.isArray(v)) fail('must be a list')
    else v = v.map((item, i) => check(ctx, spec.list!, item, pointer(path, i)))
  } else if (spec.map) {
    if (!isObject(v)) fail('must be a map')
    else
      v = Object.fromEntries(
        Object.entries(v).map(([k, x]) => [k, check(ctx, spec.map!, x, pointer(path, k))]),
      )
  } else if (spec.ref) {
    const targets = spec.ref
    const re = once(ctx.refs, spec, () =>
      regex(refPattern(ctx.ir, targets, ctx.links, { crossProject: ctx.crossProject })),
    )
    if (typeof v !== 'string' || !re.test(v))
      fail(
        `must be a ${ctx.links === 'wikilink' ? 'wikilink' : 'ref'} to ${targets.join(' or ')} (${re.source})`,
        'ref',
      )
  }
  constraints(spec, v, fail)
  return v
}

/** One rule over a record's value after defaults, its failure as an issue at the prop. */
function rule(ctx: Ctx, r: Rule, obj: Record<string, unknown>, path: string): void {
  const at = pointer(path, ruleOf(r)[1].prop)
  const f = evaluateRule(r, obj, (spec, v) => {
    // Check in place, then take back what the spec reported: the rule reports it once.
    const n = ctx.issues.length
    check(ctx, spec, v, at)
    const first = ctx.issues[n]
    ctx.issues.length = n
    return first
  })
  if (!f) return
  // A matchesWhen names the failing item's own path, so a list spec names the bad entry.
  issue(ctx, f.issue?.path ?? at, f.body.message ?? ruleMessage(f), f.rule)
}
