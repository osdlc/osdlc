/**
 * `@osdlc/pack-schema/zod`: a zod schema for one kind or record of the IR, for a consumer
 * that reads values through zod (`.safeParse`, `.shape`, `z.toJSONSchema`). By default it
 * accepts what the validator accepts, but for zod's own readings of `integer` (`int()`, which
 * admits only safe integers), `date-time` (`datetime({ offset: true })`, beside any pattern) and
 * `uri` (`url()`, WHATWG); rules see the parsed value, defaults filled. `zodNative` gives zod's
 * own semantics throughout.
 *
 * What the pack format cannot say a consumer adds as options: a prop's or a named type's
 * schema in place of the built one, a rule's check in place of the built one, and its own
 * wording of each rule's failure.
 */
import { z } from 'zod'
import { enumValues, findKind, type AliasDef, type Ir, type Links, type RecordDef } from '../ir.ts'
import { foreignKey, isAlias } from '../names.ts'
import { CONSTRAINT_BASE, type Prop, type Rule, type Spec } from '../pack.ts'
import { evaluateRule, ruleMessage, ruleOf, type RuleFailure, type RuleName } from '../rules.ts'
import { fillDefaults } from '../validate.ts'
import { constraints, hasRepeats, regex } from '../values.ts'
import { refPattern } from '../wikilink.ts'

/**
 * A prop's schema from the consumer. A function is given the built base schema (constraints
 * and `nullable` applied) and returns the base to use; `default`, `optional` and
 * `description` are applied after it, so the pack's still hold. `{ schema }` is given the
 * whole built schema and returns the prop's schema as is.
 *
 * @experimental
 */
export type PropOverlay =
  | ((base: z.ZodType, prop: Prop) => z.ZodType)
  | { schema: (built: z.ZodType, prop: Prop) => z.ZodType }

/**
 * A rule's check from the consumer, given the parsed value, zod's context and the rule.
 *
 * @experimental
 */
export type RuleCheck = (value: Record<string, unknown>, ctx: z.RefinementCtx, rule: Rule) => void

/**
 * What a `matchesWhen` spec's zod schema reported first.
 *
 * @experimental
 */
export type ZodSpecIssue = z.core.$ZodIssue

/**
 * Helpers a message function may use.
 *
 * @experimental
 */
export interface MessageHelpers {
  /** A spec's pattern as this emitter spells it: a ref's built pattern, else its `pattern`. */
  pattern: (spec: Spec) => string | undefined
}

/**
 * A rule's failure in the consumer's words, by rule. A rule's own `message` in the pack
 * wins over these; a rule with neither takes the validator's wording.
 *
 * @experimental
 */
export type ZodMessages = {
  [N in RuleName]?: (
    failure: Extract<RuleFailure<ZodSpecIssue>, { rule: N }>,
    value: Record<string, unknown>,
    helpers: MessageHelpers,
  ) => string
} & {
  /** A `unique` list's failure, given the prop's name. */
  unique?: (prop: string) => string
}

/**
 * Options for `emitZod`: messages, prop overlays and how rules are checked.
 *
 * @experimental
 */
export interface ZodOptions {
  /** How refs are written. Default: the kind's `document.links`; `id` for a record. */
  links?: Links
  /** Admit a project before a ref's id. Default: the kind's `document.crossProject`; false for a record. */
  crossProject?: boolean
  /** Spell ref patterns with capture groups; see `RefPatternOptions.capture`. */
  capture?: boolean
  /** Named types' schemas in place of the built ones, by qualified name, wherever used. */
  types?: Record<string, z.ZodType>
  /** Props of the emitted kind or record (not of nested records), by name. */
  props?: Record<string, PropOverlay>
  /** Rules of the emitted kind or record, keyed `<rule>:<prop>` (`contains:tags`). */
  rules?: Record<string, RuleCheck>
  messages?: ZodMessages
  /**
   * How a strict record treats a key `<pack>.<prop>` of a pack the IR does not hold.
   * `ignore` (the default), as the validator does: it passes through. `reject`: every
   * undeclared key is an error, and the record is a `z.strictObject`.
   */
  foreign?: 'ignore' | 'reject'
  /**
   * zod's own string semantics, as a consumer that predates the harness reads: patterns
   * without the `u` flag (zod quotes them in messages), `datetime({ offset: true })` in place of a `date-time`
   * prop's pattern, a non-strict record that strips undeclared keys (`z.object`), rules
   * skipped when a prop fails to parse, and constraints zod has no method for on the built
   * schema dropped. Off, the schema reads values as the validator does.
   */
  zodNative?: boolean
}

/**
 * A kind (qualified or local name) or a record (qualified) as a zod object schema.
 *
 * @experimental
 */
export function emitZod(ir: Ir, name: string, options: ZodOptions = {}): z.ZodObject {
  const kind = findKind(ir, name)
  const top = kind ?? ir.types[name]
  if (!top || isAlias(top)) throw new Error(`unknown kind or record '${name}'`)
  const links = options.links ?? kind?.document.links ?? 'id'
  const messages = options.messages ?? {}
  const foreign = foreignKey(ir)
  const pattern = (s: Spec) =>
    s.ref
      ? refPattern(ir, s.ref, links, {
          capture: options.capture ?? false,
          crossProject: options.crossProject ?? kind?.document.crossProject,
        })
      : s.pattern
  const unique = messages.unique ?? (() => 'must not repeat an item')
  const native = options.zodNative === true
  const re = native ? (source: string) => new RegExp(source) : regex
  // Named records by name, built once; one that contains itself is a z.lazy where it recurs.
  const named = new Map<string, z.ZodType | undefined>()
  // Aliases being built, outermost first; one that contains itself is a z.lazy where it recurs.
  const aliases = new Map<string, { schema?: z.ZodType }>()

  const keys = top.rules.map((r) => ruleKey(r))
  for (const k of Object.keys(options.props ?? {}))
    if (!Object.hasOwn(top.props, k)) throw new Error(`${top.name} has no prop '${k}'`)
  for (const k of Object.keys(options.rules ?? {}))
    if (keys.filter((r) => r === k).length !== 1)
      throw new Error(`${top.name} must have exactly one rule '${k}' to replace`)

  return record(top, true)

  function record(def: RecordDef, isTop: boolean): z.ZodObject {
    const shape: Record<string, z.ZodType> = {}
    for (const [k, p] of Object.entries(def.props))
      shape[k] = prop(p, k, isTop ? options.props?.[k] : undefined)
    const ignore = def.strict && options.foreign !== 'reject'
    const obj = !def.strict
      ? native
        ? z.object(shape)
        : z.looseObject(shape)
      : ignore
        ? z.object(shape).catchall(z.unknown())
        : z.strictObject(shape)
    const checks = def.rules.map((r) => {
      const custom = isTop ? options.rules?.[ruleKey(r)] : undefined
      return custom ? (v: Fm, ctx: z.RefinementCtx) => custom(v, ctx, r) : check(r)
    })
    if (ignore)
      checks.unshift((v, ctx) => {
        // What z.strictObject reports, for every undeclared key but another pack's.
        const extra = Object.keys(v).filter((k) => !Object.hasOwn(def.props, k) && !foreign(k))
        if (extra.length) ctx.addIssue({ code: 'unrecognized_keys', keys: extra, input: v })
      })
    if (!checks.length) return obj
    const all = (value: unknown, ctx: z.RefinementCtx) => {
      for (const c of checks) c(value as Fm, ctx)
    }
    // zod skips a refinement once a prop has failed; the validator checks rules regardless.
    return native ? obj.superRefine(all) : obj.superRefine(all, { when: (p) => isFm(p.value) })
  }

  function prop(p: Prop, name: string, overlay: PropOverlay | undefined): z.ZodType {
    const built = spec(p, name)
    if (overlay && typeof overlay !== 'function') return overlay.schema(wrap(built, p), p)
    return wrap(overlay ? overlay(built, p) : built, p, overlay === undefined)
  }

  /** `default`, else `optional` when not required, then `description`: the order zod reads them. */
  function wrap(schema: z.ZodType, p: Prop, builtHere = false): z.ZodType {
    let s = schema
    if (p.default !== undefined) {
      // zod does not parse a default, so the defaults of a record inside it are filled here, where
      // the consumer has put no schema of its own in place of the pack's.
      const fill = builtHere && !native && !holdsReplaced(p)
      const value = fill ? fillDefaults(ir, p, p.default, links) : p.default
      s = s.default(() => structuredClone(value) as never)
    } else if (!p.required) s = s.optional()
    return p.description === undefined ? s : s.describe(p.description)
  }

  function spec(s: Spec, name: string): z.ZodType {
    const out = constrain(shapeOf(s, name), s, name)
    return s.nullable ? z.union([out, z.null()]) : out
  }

  function shapeOf(s: Spec, name: string): z.ZodType {
    if (s.type !== undefined) {
      const own = options.types?.[s.type]
      if (own) return own
      const t = ir.types[s.type]
      if (t) return isAlias(t) ? alias(t, name) : namedRecord(t)
      const builtin = BUILTIN[s.type]
      if (!builtin) throw new Error(`unknown type '${s.type}'`)
      return builtin()
    }
    if (s.enum !== undefined) return z.enum(enumValues(ir, s.enum) as [string, ...string[]])
    if ('const' in s) return z.literal(s.const as string)
    if (s.list) return z.array(spec(s.list, name))
    if (s.map) return z.record(z.string(), spec(s.map, name))
    return z.string().regex(re(pattern(s)!))
  }

  /** Whether a spec holds, at any depth, a named type `options.types` replaces. */
  function holdsReplaced(s: Spec, seen = new Set<string>()): boolean {
    const inner = s.list ?? s.map
    if (inner) return holdsReplaced(inner, seen)
    if (s.type === undefined || seen.has(s.type)) return false
    if (options.types?.[s.type]) return true
    seen.add(s.type)
    const t = ir.types[s.type]
    if (!t) return false
    return isAlias(t)
      ? holdsReplaced(t.spec, seen)
      : Object.values(t.props).some((p) => holdsReplaced(p, seen))
  }

  function alias(def: AliasDef, name: string): z.ZodType {
    const outer = aliases.get(def.name)
    if (outer) return z.lazy(() => outer.schema!)
    const here: { schema?: z.ZodType } = {}
    aliases.set(def.name, here)
    here.schema = spec(def.spec, name)
    aliases.delete(def.name)
    return here.schema
  }

  function namedRecord(def: RecordDef): z.ZodType {
    if (named.has(def.name)) return named.get(def.name) ?? z.lazy(() => named.get(def.name)!)
    named.set(def.name, undefined)
    const out = record(def, false)
    named.set(def.name, out)
    return out
  }

  /**
   * A spec's constraints on its value's schema; a string's format checks come before its
   * length. On a schema zod has no method for (a nullable alias, a `types` overlay, an enum),
   * they are one refinement with the validator's reading, so none is lost.
   */
  function constrain(base: z.ZodType, s: Spec, name: string): z.ZodType {
    if (base instanceof z.ZodString) {
      let out = base
      // zodNative: a date-time's pattern says what zod's datetime says; one check, not two.
      if (s.pattern !== undefined && !(native && s.format === 'date-time'))
        out = out.regex(re(s.pattern))
      if (s.format === 'date-time') out = out.datetime({ offset: true })
      if (s.format === 'date') out = out.date()
      if (s.format === 'uri') out = out.url()
      // zod counts length in code points, as the validator and JSON Schema do.
      if (s.minLength !== undefined) out = out.min(s.minLength)
      if (s.maxLength !== undefined) out = out.max(s.maxLength)
      return out
    }
    if (base instanceof z.ZodNumber) {
      let out = base
      if (s.minimum !== undefined) out = out.min(s.minimum)
      if (s.maximum !== undefined) out = out.max(s.maximum)
      return out
    }
    if (base instanceof z.ZodArray) {
      let out: z.ZodType = base
      if (s.minItems !== undefined) out = (out as z.ZodArray).min(s.minItems)
      if (s.maxItems !== undefined) out = (out as z.ZodArray).max(s.maxItems)
      if (s.unique)
        out = out.refine((a) => !hasRepeats(a as unknown[]), {
          message: unique(name),
        })
      return out
    }
    return native || !hasConstraint(s) ? base : refined(base, s)
  }

  /** `s`'s constraints as one refinement, worded as the validator words them. */
  function refined(base: z.ZodType, s: Spec): z.ZodType {
    return base.superRefine((v, ctx) =>
      constraints(s, v, (message) => ctx.addIssue({ code: 'custom', message })),
    )
  }

  function check(r: Rule): (value: Fm, ctx: z.RefinementCtx) => void {
    const [, body] = ruleOf(r)
    const want = 'matchesWhen' in r ? spec(r.matchesWhen.spec, body.prop) : undefined
    const test = (_: Spec, v: unknown) => {
      const res = want!.safeParse(v)
      return res.success ? undefined : res.error.issues[0]
    }
    return (value, ctx) => {
      const f = evaluateRule(r, value, test)
      if (!f) return
      const words = messages[f.rule] as
        ((f: RuleFailure<ZodSpecIssue>, v: Fm, h: MessageHelpers) => string) | undefined
      ctx.addIssue({
        code: 'custom',
        path: [body.prop, ...(f.issue?.path ?? [])],
        message: body.message ?? words?.(f, value, { pattern }) ?? ruleMessage(f),
      })
    }
  }
}

type Fm = Record<string, unknown>

const ruleKey = (r: Rule): string => {
  const [name, body] = ruleOf(r)
  return `${name}:${body.prop}`
}

const isFm = (v: unknown): v is Fm => v !== null && typeof v === 'object' && !Array.isArray(v)

const hasConstraint = (s: Spec): boolean =>
  (Object.keys(CONSTRAINT_BASE) as (keyof typeof CONSTRAINT_BASE)[]).some((k) => s[k] !== undefined)

const BUILTIN: Record<string, () => z.ZodType> = {
  string: () => z.string(),
  integer: () => z.number().int(),
  number: () => z.number(),
  boolean: () => z.boolean(),
}
