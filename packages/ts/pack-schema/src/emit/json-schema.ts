/**
 * JSON Schema 2020-12 for one kind. Named types and enums go to `$defs` under their
 * qualified names; a kind's own properties are inline, flattened as the IR holds them.
 */
// oxlint-disable unicorn/no-thenable -- JSON Schema's if/then keywords, not promises.
import { enumValues, findKind, type Ir, type RecordDef } from '../ir.ts'
import { admitsNull, foreignKeySource, isAlias } from '../names.ts'
import { refPattern } from '../wikilink.ts'
import {
  CONSTRAINT_BASE,
  type Links,
  type Prop,
  type Rule,
  type Spec,
  type Where,
} from '../pack.ts'

/**
 * A JSON Schema document, as a plain object.
 *
 * @experimental
 */
export type JsonSchema = Record<string, unknown>

/**
 * Options for `emitJsonSchema`.
 *
 * @experimental
 */
export interface JsonSchemaOptions {
  /** How refs are written; default the kind's `document.links`. */
  links?: Links
  /** Emit `default` keywords. Default true. */
  defaults?: boolean
  /** Emit `description` keywords. Default true. */
  descriptions?: boolean
}

/** Constraints copied as the JSON Schema keyword of the same name; `unique` is `uniqueItems`. */
const CONSTRAINTS = (Object.keys(CONSTRAINT_BASE) as (keyof typeof CONSTRAINT_BASE)[]).filter(
  (k) => k !== 'unique',
)

/**
 * The JSON Schema 2020-12 for one kind, with the types it uses in `$defs`.
 *
 * @experimental
 */
export function emitJsonSchema(ir: Ir, kind: string, options: JsonSchemaOptions = {}): JsonSchema {
  const def = findKind(ir, kind)
  if (!def) throw new Error(`unknown kind '${kind}'`)
  const { links = def.document.links, defaults = true, descriptions = true } = options
  const { crossProject } = def.document
  const describe = (d: string | undefined) =>
    descriptions && d !== undefined ? { description: d } : {}
  const defs: Record<string, JsonSchema> = {}
  // A strict record admits a key `<pack>.<prop>` of a pack not loaded here: an augment this
  // reader lacks. A loaded pack's augments are declared, so any other key of its is an error.
  const foreign = { [foreignKeySource(ir)]: true }

  const ref = (name: string, make: () => JsonSchema): JsonSchema => {
    if (!Object.hasOwn(defs, name)) {
      defs[name] = {} // a placeholder, so a record that refers to itself stops here
      defs[name] = make()
    }
    return { $ref: `#/$defs/${name}` }
  }

  function spec(s: Spec): JsonSchema {
    const out: JsonSchema = describe(s.description)
    if (s.nullable) {
      const { description: _, nullable: __, ...inner } = s
      return { ...out, anyOf: [spec(inner), { type: 'null' }] }
    }
    if (s.type !== undefined) {
      const named = ir.types[s.type]
      if (!named) out.type = s.type
      else
        Object.assign(
          out,
          ref(s.type, () => (isAlias(named) ? spec(named.spec) : record(named))),
        )
    } else if (typeof s.enum === 'string') {
      const values = enumValues(ir, s.enum)
      Object.assign(
        out,
        ref(s.enum, () => ({ type: 'string', enum: values })),
      )
    } else if (s.enum) Object.assign(out, { type: 'string', enum: s.enum })
    else if ('const' in s) out.const = s.const
    else if (s.list) Object.assign(out, { type: 'array', items: spec(s.list) })
    else if (s.map) Object.assign(out, { type: 'object', additionalProperties: spec(s.map) })
    else if (s.ref)
      Object.assign(out, {
        type: 'string',
        pattern: refPattern(ir, s.ref, links, { crossProject }),
      })
    for (const k of CONSTRAINTS) if (s[k] !== undefined) out[k] = s[k]
    if (s.unique) out.uniqueItems = true
    return out
  }

  const prop = (p: Prop): JsonSchema =>
    p.default === undefined || !defaults ? spec(p) : { ...spec(p), default: p.default }

  function record(r: RecordDef): JsonSchema {
    const props = Object.entries(r.props)
    const required = props.filter(([, p]) => p.required && p.default === undefined).map(([k]) => k)
    // A prop its default fills is always given, so nothing requires it.
    const rules = r.rules.filter(
      (x) => !('requiredWhen' in x) || r.props[x.requiredWhen.prop]?.default === undefined,
    )
    return {
      ...describe(r.description),
      type: 'object',
      properties: Object.fromEntries(props.map(([k, p]) => [k, prop(p)])),
      ...(required.length && { required }),
      ...(r.strict && { patternProperties: foreign, additionalProperties: false }),
      ...(rules.length && { allOf: rules.map((x) => rule(x, r)) }),
    }
  }

  function rule(r: Rule, of: RecordDef): JsonSchema {
    const when = (where: Where) => whereSchema(where, of)
    if ('requiredWhen' in r)
      return { if: when(r.requiredWhen.where), then: { required: [r.requiredWhen.prop] } }
    if ('allowedWhen' in r)
      return { if: { required: [r.allowedWhen.prop] }, then: when(r.allowedWhen.where) }
    if ('forbiddenWhen' in r)
      return {
        if: when(r.forbiddenWhen.where),
        then: { not: { required: [r.forbiddenWhen.prop] } },
      }
    if ('matchesWhen' in r)
      return {
        if: when(r.matchesWhen.where),
        then: { properties: { [r.matchesWhen.prop]: spec(r.matchesWhen.spec) } },
      }
    const { prop, pattern, min = 1, max } = r.contains
    const list = {
      type: 'array',
      contains: { type: 'string', pattern },
      minContains: min,
      ...(max !== undefined && { maxContains: max }),
    }
    // A null has no items to count: the rule holds for it, as in the validator.
    const nullable = admitsNull(ir, of.props[prop]!)
    return { properties: { [prop]: nullable ? { anyOf: [list, { type: 'null' }] } : list } }
  }

  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: def.name,
    ...record(def),
    ...(Object.keys(defs).length && { $defs: defs }),
  }
}

/**
 * The `if` that holds when every property of `where` has its value. A property left out has its
 * default, as in the validator, so it may be absent when the default is one of the values.
 */
const whereSchema = (where: Where, { props }: RecordDef): JsonSchema => {
  const required = Object.entries(where).flatMap(([k, v]) =>
    ([v].flat() as unknown[]).includes(props[k]?.default) ? [] : [k],
  )
  return {
    properties: Object.fromEntries(
      Object.entries(where).map(([k, v]) => [k, Array.isArray(v) ? { enum: v } : { const: v }]),
    ),
    ...(required.length && { required }),
  }
}
