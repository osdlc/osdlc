/**
 * The `new` verb (the corpus-schema guide's "The new command"): a record skeleton built from a
 * type's schema, and a record file written from it.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { stringify } from 'yaml'

import { rootName, SCHEMA, skipped } from './inherit.ts'
import { fold } from './links.ts'
import {
  asMap,
  chain,
  type Corpus,
  type Data,
  describe,
  idOf,
  idProblem,
  inNarrative,
  load,
  preferredExtension,
  recordFileOf,
  type Type,
} from './validate.ts'

/** How deep a schema is built out, so a recursive `$ref` ends. */
const MAX_DEPTH = 8

/** The text that stands in for an `enum`: its values, one of which the writer picks. */
const placeholder = (values: unknown[]): string =>
  `<${values.map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join(' | ')}>`

/** The schema a local `$ref` (`#/$defs/x`) points at, or undefined. */
function pointer(root: Data, ref: string): unknown {
  if (!ref.startsWith('#/')) return undefined
  let node: unknown = root
  for (const part of ref.slice(2).split('/'))
    node = asMap(node)[part.replace(/~1/g, '/').replace(/~0/g, '~')]
  return node
}

/**
 * `node` and every schema it adds rules from: `allOf`, a `$ref` and, with `branches`, the first
 * `oneOf` or `anyOf` branch, whose rules a value may break by passing another branch.
 */
function parts(node: unknown, root: Data, depth: number, branches: boolean): Data[] {
  const own = asMap(node)
  if (depth > MAX_DEPTH || Object.keys(own).length === 0) return []
  const ref = typeof own['$ref'] === 'string' ? pointer(root, own['$ref']) : undefined
  const more = [
    ref,
    ...(Array.isArray(own['allOf']) ? own['allOf'] : []),
    ...(branches ? ['oneOf', 'anyOf'] : []).map((k) =>
      Array.isArray(own[k]) ? own[k][0] : undefined,
    ),
  ]
  return [own, ...more.flatMap((m) => parts(m, root, depth + 1, branches))]
}

/** What one type's schema says about a value. */
interface Rules {
  /** Every schema that adds rules for the value, a first `oneOf` or `anyOf` branch included. */
  schemas: Data[]
  /** Those that every value must pass: `schemas` without the branches. */
  binding: Data[]
  /** The type's whole schema, which its `$ref`s point into. */
  root: Data
}

/** The rules each type gives the value one step down, whose schemas `under` takes from a schema. */
const step = (rules: Rules[], depth: number, under: (schema: Data) => unknown): Rules[] =>
  rules.map(({ schemas, binding, root }) => ({
    schemas: schemas.flatMap((s) => parts(under(s), root, depth + 1, true)),
    binding: binding.flatMap((s) => parts(under(s), root, depth + 1, false)),
    root,
  }))

/**
 * An object with every required field, in schema order, the furthest type's first, then every other
 * key of a type's `default` object. Such a key is its type's `default` for that field. A `default`
 * object may be for any `oneOf` or `anyOf` branch, so what only the first one requires, in its own
 * type or one further off, is left out.
 */
function object(rules: Rules[], depth: number): Data {
  const out: Data = {}
  const stated = rules.map(({ schemas }) => schemas.find((s) => 'default' in s)?.['default'])
  const defaults = stated.map(asMap)
  if (depth >= MAX_DEPTH)
    return defaults.reduceRight((into, d) => merge(into, structuredClone(d)), out)
  const required = rules
    .map(({ schemas, binding }, i) => (stated.slice(0, i + 1).some(plain) ? binding : schemas))
    .reverse()
    .flat()
    .flatMap((s) => (Array.isArray(s['required']) ? s['required'].map(String) : []))
  for (const name of [...required, ...[...defaults].reverse().flatMap((d) => Object.keys(d))]) {
    if (Object.hasOwn(out, name)) continue
    const field = step(rules, depth, (s) => {
      const properties = asMap(s['properties'])
      return Object.hasOwn(properties, name) ? properties[name] : undefined
    })
    for (const [i, own] of defaults.entries())
      if (Object.hasOwn(own, name)) field[i]?.schemas.unshift({ default: own[name] })
    set(out, name, build(field, depth + 1))
  }
  return out
}

/** Whether `value` has the JSON Schema type `type`. */
const isType = (value: unknown, type: unknown): boolean =>
  type === 'null'
    ? value === null
    : type === 'array'
      ? Array.isArray(value)
      : type === 'object'
        ? plain(value)
        : type === 'integer'
          ? Number.isInteger(value)
          : typeof value === type

/** Whether `schema` allows a value of the type `type`. `number` and `integer` count as one here. */
function allows(schema: Data, type: unknown): boolean {
  const same = (t: unknown): unknown => (t === 'integer' ? 'number' : t)
  const allowed = schema['type']
  return allowed === undefined || [allowed].flat().some((t) => same(t) === same(type))
}

/**
 * Whether `value` passes the rules of `schema` that a type built on another narrows most often, and
 * those of at least one `oneOf` and one `anyOf` branch. `root` is what a `$ref` points into.
 */
function fits(value: unknown, schema: Data, root: Data, depth = 0): boolean {
  const { type, enum: values, minimum, maximum, minLength, maxLength, minItems, maxItems } = schema
  const within = (n: number, min: unknown, max: unknown): boolean =>
    !(typeof min === 'number' && n < min) && !(typeof max === 'number' && n > max)
  return (
    (type === undefined || [type].flat().some((t) => isType(value, t))) &&
    (!Array.isArray(values) || values.some((v) => isDeepStrictEqual(v, value))) &&
    (!('const' in schema) || isDeepStrictEqual(schema['const'], value)) &&
    (typeof value !== 'number' || within(value, minimum, maximum)) &&
    (typeof value !== 'string' || within([...value].length, minLength, maxLength)) &&
    (!Array.isArray(value) || within(value.length, minItems, maxItems)) &&
    (depth >= MAX_DEPTH ||
      [schema['oneOf'], schema['anyOf']].every(
        (branches) =>
          !Array.isArray(branches) ||
          branches.some((branch) =>
            parts(branch, root, 0, false).every((p) => fits(value, p, root, depth + 1)),
          ),
      ))
  )
}

/**
 * The value the rules of a chain of types, nearest first, ask for: the nearest `const`, else the
 * nearest `default`, that fits the rules of every type. A `const` in a `oneOf` or `anyOf` branch is
 * one choice of several, so it counts as a `default` that comes after its own type's. Else a
 * placeholder for the nearest `enum` with values that fit, or an empty value: of the first `type`
 * that every type allows, those the nearest one names first and `null` last, else of the one it
 * names. So a type that only requires, describes or narrows a field leaves its value to the types
 * it builds on. An object holds the required fields of every type and the keys of each `default`
 * object, each chosen the same way.
 */
function build(rules: Rules[], depth: number): unknown {
  const everywhere = rules.flatMap((r) => r.schemas)
  const binding = rules.flatMap((r) => r.binding)
  const passes = (value: unknown): boolean =>
    rules.every((r) => r.binding.every((b) => fits(value, b, r.root)))
  for (const [key, schemas] of [
    ['const', binding] as const,
    ...rules.flatMap((r) => [['default', r.schemas] as const, ['const', r.schemas] as const]),
  ])
    for (const s of schemas) {
      const value = s[key]
      if (value === undefined || !passes(value)) continue
      return key === 'default' && plain(value) ? object(rules, depth) : structuredClone(value)
    }
  for (const { enum: values } of everywhere) {
    const left = Array.isArray(values) ? values.filter(passes) : []
    if (left.length > 0) return placeholder(left)
  }
  const types = (schemas: Data[]): unknown[] => {
    const all = schemas.flatMap((s) => s['type'] ?? [])
    return [...all.filter((t) => t !== 'null'), ...all.filter((t) => t === 'null')]
  }
  for (const { schemas } of rules) {
    const named = types(schemas)
    const allowed = [...named, ...types(everywhere)].find((t) => binding.every((b) => allows(b, t)))
    const type = named.length === 0 ? undefined : (allowed ?? named[0])
    if (type === 'object' || schemas.some((p) => 'properties' in p || 'required' in p))
      return object(rules, depth)
    if (type === 'array') {
      const min = Math.max(0, ...everywhere.map((p) => Number(p['minItems'] ?? 0)))
      const items = step(rules, depth, (s) => s['items'])
      return min > 0 && depth < MAX_DEPTH
        ? Array.from({ length: min }, () => build(items, depth + 1))
        : []
    }
    if (type === 'integer' || type === 'number')
      return Math.max(0, ...everywhere.map((p) => Number(p['minimum'] ?? 0)))
    if (type === 'boolean') return false
    if (type === 'null') return null
    if (type !== undefined) return ''
  }
  return ''
}

/** The loaded corpus at `root` and the type `name` in it. Throws when the corpus cannot be used. */
function find(root: string, name: string): { c: Corpus; type: Type } {
  const c = load(root)
  if (c.fatal.length > 0) throw new Error(c.fatal.join('\n'))
  const type = c.types.get(name)
  if (type === undefined)
    throw new Error(
      `${name}: no such type in ${c.name}; its types: ${[...c.types.keys()].join(', ') || 'none'}`,
    )
  return { c, type }
}

/** See `recordSkeleton`. */
function skeleton(type: Type): Data {
  const rules = chain(type).flatMap(({ schema }) =>
    schema === undefined
      ? []
      : [
          {
            schemas: parts(schema, schema, 0, true),
            binding: parts(schema, schema, 0, false),
            root: schema,
          },
        ],
  )
  const data = build(rules, 0)
  return plain(data) ? data : {}
}

/**
 * The frontmatter of a new record of the type `type` in the corpus at `root`: every required
 * field of the type and of each type it extends or uses, in schema order, furthest type first. A
 * field is its `const` or `default`, a `<a | b>` placeholder for an `enum`, or an empty string,
 * number, boolean or list, and a required object is built out the same way. The keys of a `default`
 * object are in it too. It is a template, not a valid record. Throws when the corpus has an error in its root file or the type is unknown.
 *
 * @experimental
 */
export function recordSkeleton(root: string, type: string): Data {
  return skeleton(find(root, type).type)
}

/**
 * What `newRecord` takes besides the corpus, type and id.
 *
 * @experimental
 */
export interface NewRecordOptions {
  /** Write a record folder, `<type>/<id>/<id>.<ext>` or the type's `x-record-file`, not `<type>/<id>.<ext>`. */
  folder?: boolean
  /**
   * Fields to fill in, over the skeleton: objects merge, anything else replaces. The record must
   * then pass the type's schemas, or nothing is written.
   */
  values?: Data
}

const plain = (x: unknown): x is Data => x !== null && typeof x === 'object' && !Array.isArray(x)

/** Set `key` as an own property, so a `__proto__` key is data and never the prototype. */
const set = (into: Data, key: string, value: unknown): void => {
  Object.defineProperty(into, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

/** `from` merged into `into`: objects merge, anything else replaces. */
const merge = (into: Data, from: Data): Data => {
  for (const [k, v] of Object.entries(from)) {
    const here = Object.hasOwn(into, k) ? into[k] : undefined
    set(into, k, plain(here) && plain(v) ? merge(here, v) : v)
  }
  return into
}

/** Why the validator would not read `file`, in the folder of `type`, as a record, or undefined. */
function whyNoRecord(type: Type, file: string): string | undefined {
  if (inNarrative(type.dir, file)) return 'a folder whose name starts with _ holds narrative'
  if (file.split('/').some(skipped))
    return 'a corpus leaves out node_modules and names that start with .'
  if (rootName(basename(file)) !== undefined) return 'it has the name of a root file'
  if (basename(file, extname(file)) === `${basename(dirname(file))}.schema`)
    return `it has the name of a schema file, which sits in ${SCHEMA}/`
  if (file === `${type.dir}/${recordFileOf(type)}`)
    return "the type folder's own x-record-file documents the type"
  return undefined
}

/**
 * Write a new record `id` of the type `type` in the corpus at `root`, from `recordSkeleton`, and
 * return its path relative to the corpus. The file is `<type>/<id>.<ext>`, `.md` when the corpus's
 * formats allow it, else its first format. With `options.folder` it is a record folder. Throws, one
 * problem a line and writing nothing, when the id breaks the id rules or a type's `x-id-pattern`,
 * when the type has a record of that id or a file is in the way, when the file would be no record
 * (such as one in a folder whose name starts with `_`, or the type folder's own `x-record-file`),
 * when the type's `x-record-file` has an extension outside the corpus's formats, when `find` fails
 * (an unknown type, a fatal root file), or, given `options.values`, when `values.id` is not the
 * record's id or the filled record fails its schemas.
 *
 * @experimental
 */
export function newRecord(
  root: string,
  type: string,
  id: string,
  options: NewRecordOptions = {},
): string {
  const { c, type: t } = find(root, type)
  if (t.abstract)
    throw new Error(
      `${t.schemaFile}: x-abstract: type ${t.name} is abstract, so it holds no records`,
    )
  const types = chain(t)
  const problems: string[] = []
  const bad = idProblem(id)
  // The id the validator derives from this file name; see idOf in validate.ts.
  const derived = idOf(types, id)
  if (bad !== undefined) problems.push(`id: "${id}" ${bad}`)
  else if (derived === undefined)
    for (const u of types)
      if (u.idPattern !== undefined && !u.idPattern.test(id))
        problems.push(`id: "${id}" does not match x-id-pattern ${u.idPattern.source}`)
  const recordId = derived ?? id
  const taken = t.ids.get(fold(recordId))
  if (taken !== undefined) problems.push(`id: "${recordId}" is also ${taken}`)
  if (problems.length > 0) throw new Error(problems.join('\n'))

  const ext = preferredExtension(c.extensions)
  const file =
    options.folder === true
      ? `${t.dir}/${id}/${recordFileOf(t) ?? `${id}${ext}`}`
      : `${t.dir}/${id}${ext}`
  if (!c.extensions.includes(extname(file)))
    throw new Error(`${file}: format: ${extname(file).slice(1)} is not in the corpus's formats`)
  const why = whyNoRecord(t, file)
  if (why !== undefined) throw new Error(`${file}: (file): would be no record: ${why}`)
  if (existsSync(join(root, file))) throw new Error(`${file}: (file): already exists`)

  // `id` leads in key order, and the record's id overrides any id the skeleton built.
  const declaresId = types.some((u) => 'id' in asMap(u.schema?.['properties']))
  const data: Data = declaresId ? { id: recordId, ...skeleton(t) } : skeleton(t)
  if (declaresId) data['id'] = recordId
  if (options.values !== undefined) {
    const stated = options.values['id']
    if (stated !== undefined && (typeof stated !== 'string' || fold(stated) !== fold(recordId)))
      throw new Error(`id: "${String(stated)}" is not the record's id "${recordId}"`)
    merge(data, options.values)
    for (const u of types)
      if (u.validate !== undefined && !u.validate(data))
        for (const e of u.validate.errors ?? [])
          if (e.keyword !== 'if') problems.push(`${file}: ${describe(e)}`)
    if (problems.length > 0) throw new Error([...new Set(problems)].join('\n'))
  }

  // The file's own extension decides its syntax, as an x-record-file may differ from the corpus's.
  const text =
    extname(file) === '.json'
      ? `${JSON.stringify(data, null, 2)}\n`
      : extname(file) === '.yaml'
        ? stringify(data)
        : `---\n${Object.keys(data).length === 0 ? '' : stringify(data)}---\n`
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), text, { flag: 'wx' })
  return file
}
