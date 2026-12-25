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

/** `node` and every schema it adds rules from through `allOf` and `$ref`, its branches left out. */
function parts(node: unknown, root: Data, depth = 0): Data[] {
  const own = asMap(node)
  if (depth > MAX_DEPTH || Object.keys(own).length === 0) return []
  const ref = typeof own['$ref'] === 'string' ? pointer(root, own['$ref']) : undefined
  const more = [ref, ...(Array.isArray(own['allOf']) ? own['allOf'] : [])]
  return [own, ...more.flatMap((m) => parts(m, root, depth + 1))]
}

/** What one type's schema says about a value. */
interface Rules {
  /** Every schema the value must pass; `choose` adds a branch of each `oneOf` and `anyOf`. */
  schemas: Data[]
  /** The type's whole schema, which its `$ref`s point into. */
  root: Data
}

/** The `oneOf` and `anyOf` lists of `schema`. */
const unions = (schema: Data): unknown[][] =>
  [schema['oneOf'], schema['anyOf']].filter((u) => Array.isArray(u))

/** The schema of the field `name` in `schema`. */
const property = (schema: Data, name: string): unknown => {
  const properties = asMap(schema['properties'])
  return Object.hasOwn(properties, name) ? properties[name] : undefined
}

/** The fields `schema` requires. */
const requiredBy = (schema: Data): string[] =>
  Array.isArray(schema['required']) ? schema['required'].map(String) : []

/** Whether `schema` describes the fields of an object. */
const describesFields = (schema: Data): boolean => 'properties' in schema || 'required' in schema

/** Whether the skeleton of a value with `schema` is an object. */
const isObjectSchema = (schema: Data): boolean =>
  schema['type'] === 'object' || describesFields(schema)

/** The rules each type gives the value one step down, whose schemas `under` takes from a schema. */
const step = (rules: Rules[], under: (schema: Data) => unknown): Rules[] =>
  rules.map(({ schemas, root }) => ({
    schemas: schemas.flatMap((s) => parts(under(s), root)),
    root,
  }))

/** The first `default` of each type, nearest type first. */
const defaults = (rules: Rules[]): unknown[] =>
  rules.map(({ schemas }) => schemas.find((s) => 'default' in s)?.['default'])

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

/** Whether `value` passes the rules of `schema` that a type built on another narrows most often. */
function fits(value: unknown, schema: Data): boolean {
  const { type, enum: values, minimum, maximum, minLength, maxLength, minItems, maxItems } = schema
  const within = (n: number, min: unknown, max: unknown): boolean =>
    !(typeof min === 'number' && n < min) && !(typeof max === 'number' && n > max)
  return (
    (type === undefined || [type].flat().some((t) => isType(value, t))) &&
    (!Array.isArray(values) || values.some((v) => isDeepStrictEqual(v, value))) &&
    (!('const' in schema) || isDeepStrictEqual(schema['const'], value)) &&
    (typeof value !== 'number' || within(value, minimum, maximum)) &&
    (typeof value !== 'string' || within([...value].length, minLength, maxLength)) &&
    (!Array.isArray(value) || within(value.length, minItems, maxItems))
  )
}

/** The keywords `accepts` checks in full, and those that check nothing. A `not` is in neither. */
const CHECKED = new Set(
  '$ref $comment title description default examples type enum const minimum maximum minLength maxLength minItems maxItems required properties allOf anyOf'.split(
    ' ',
  ),
)

/** Whether `accepts` checks every keyword of `node`, so what it takes does pass `node`. */
function exact(node: unknown, root: Data, seen: Data[] = []): boolean {
  return parts(node, root).every(
    (s) =>
      !seen.includes(s) &&
      (typeof s['$ref'] !== 'string' || pointer(root, s['$ref']) !== undefined) &&
      Object.keys(s).every((k) => CHECKED.has(k)) &&
      [...unions(s).flat(), ...Object.values(asMap(s['properties']))].every((n) =>
        exact(n, root, [...seen, s]),
      ),
  )
}

/**
 * Whether `value` fits `node`, its branches and the fields an object holds. `more` names fields an
 * object gets as well, their values not known. With `whole` it must have every required field, and
 * with `sure` no rule may hang on a value not known. With `known` a field that a schema describes
 * and `value` does not hold counts as not known too, where `sure` takes it as absent. `seen` holds
 * the schemas on the way, so a recursive one ends.
 */
function accepts(
  value: unknown,
  node: unknown,
  root: Data,
  more: string[] = [],
  how: 'partly' | 'whole' | 'sure' | 'known' = 'partly',
  seen: Data[] = [],
): boolean {
  if (node === false) return false
  const all = parts(node, root)
  return all.every((s) => {
    if (seen.includes(s)) return true
    if (!fits(value, s)) return false
    const inside = (b: unknown, names: string[], as: typeof how): boolean =>
      accepts(value, b, root, names, as, [...seen, s])
    if (!unions(s).every((u) => u.some((b) => inside(b, more, how)))) return false
    // A record that takes this branch gets the fields the branch requires too.
    const gets = [...more, ...all.flatMap(requiredBy)]
    if ('not' in s && exact(s['not'], root) && inside(s['not'], gets, 'sure')) return false
    if (!plain(value)) return true
    const names = [...Object.keys(value), ...more]
    const closed = s['additionalProperties'] === false && s['patternProperties'] === undefined
    const field = (name: string): boolean => {
      const under = property(s, name)
      if (Object.hasOwn(value, name)) return accepts(value[name], under, root, [], how)
      return under !== false && how !== 'sure' && how !== 'known'
    }
    return (
      (how === 'partly' || requiredBy(s).every((name) => names.includes(name))) &&
      (how !== 'known' || Object.keys(asMap(s['properties'])).every((n) => names.includes(n))) &&
      names.every((name) => (Object.hasOwn(asMap(s['properties']), name) ? field(name) : !closed))
    )
  })
}

/**
 * What the types say an object holds: the keys of their `default` objects, and the `default` and
 * `const` of each field it gets, the nearest type's first and a `const` before a `default`. `also`
 * names fields it gets besides those the types require.
 */
function held(rules: Rules[], also: string[] = []): Data {
  const out: Data = {}
  const needed = [...rules.flatMap((r) => r.schemas.flatMap(requiredBy)), ...also]
  const add = (name: string, key: 'const' | 'default', i: number): void => {
    const field = step(rules, (s) => property(s, name))
    const value = field[i]?.schemas.find((s) => key in s)?.[key]
    if (value !== undefined && passes(value, field)) set(out, name, structuredClone(value))
  }
  const own = defaults(rules)
  for (const i of [...rules.keys()].reverse()) {
    for (const name of needed) add(name, 'default', i)
    merge(out, structuredClone(asMap(own[i])))
  }
  for (const i of [...rules.keys()].reverse())
    for (const name of [...needed, ...Object.keys(out)]) add(name, 'const', i)
  return out
}

/** Whether every rule allows `value`; of an object, only those for the object itself count. */
const passes = (value: unknown, rules: Rules[]): boolean =>
  rules.every((r) =>
    r.schemas.every((s) => (plain(value) ? fits(value, s) : accepts(value, s, r.root))),
  )

/** Whether the `const`, `enum` or `type` of `node`, and of each field an object gets, passes `rules`. */
function possible(node: unknown, root: Data, rules: Rules[], depth = 0): boolean {
  if (node === false) return false
  const all = parts(node, root)
  const open = ({ const: only, enum: values, type }: Data): boolean => {
    if (only !== undefined) return passes(only, rules)
    if (Array.isArray(values)) return values.some((v) => passes(v, rules))
    const every = (t: unknown): boolean => rules.every((r) => r.schemas.every((s) => allows(s, t)))
    return type === undefined || [type].flat().some(every)
  }
  if (!all.every(open)) return false
  const names = depth === 0 ? [...all, ...rules.flatMap((r) => r.schemas)].flatMap(requiredBy) : []
  return names.every((name) => {
    const under = (s: Data): unknown => property(s, name)
    const field = step(rules, under)
    return all.every((p) => possible(under(p), root, field, depth + 1))
  })
}

/**
 * Add to each type's schemas one branch of every `oneOf` and `anyOf` in them, one that the other
 * rules allow if there is any, and rather one that takes what the types state an object holds, the
 * fields the branch itself requires included. Of those the first that takes a value the types
 * state, which is a `const`, a `default`, an `enum` value or what an object holds, in that order,
 * and then rather a branch that asks for no further field. Else the first that is not only `null`,
 * else the first. `done` holds the schemas read already, and gets those read here.
 */
function choose(rules: Rules[], done: Set<Data>): void {
  const describesObject = (): boolean => rules.some((r) => r.schemas.some(describesFields))
  const stated = (): unknown[] => {
    const all = rules.flatMap((r) => r.schemas)
    return [
      ...all.flatMap((s) => ('const' in s ? [s['const']] : [])),
      ...all.flatMap((s) =>
        'default' in s ? [plain(s['default']) ? held(rules) : s['default']] : [],
      ),
      ...all.flatMap((s) => (Array.isArray(s['enum']) ? s['enum'] : [])),
      ...(describesObject() ? [held(rules)] : []),
    ].filter((value) => passes(value, rules))
  }
  const pick = (union: unknown[], root: Data): unknown => {
    const more = rules.flatMap((r) => r.schemas.flatMap(requiredBy))
    const allowed = union.filter((b) => possible(b, root, rules))
    // A null or another scalar that the types state is no object, so what one holds says nothing.
    const isObject = describesObject() && stated().every(plain)
    const suited = allowed.filter((b) => {
      const own = parts(b, root).flatMap(requiredBy)
      return (own.length === 0 && !isObject) || accepts(held(rules, own), b, root, more)
    })
    const from = [suited, allowed, union].find((list) => list.length > 0) ?? []
    for (const value of stated())
      for (const how of ['whole', 'partly'] as const) {
        const taken = from.find((b) => accepts(value, b, root, more, how))
        if (taken !== undefined) return taken
      }
    const onlyNull = (b: unknown): boolean =>
      parts(b, root).some((p) => p['type'] === 'null' || p['const'] === null)
    return from.find((b) => !onlyNull(b)) ?? from[0]
  }
  for (const { schemas, root } of rules) {
    // The list grows while it is read, as a branch can hold branches.
    for (const s of schemas) {
      if (done.has(s)) continue
      done.add(s)
      for (const union of unions(s)) schemas.push(...parts(pick(union, root), root))
    }
  }
}

/**
 * Add to each type's schemas the `then` or the `else` of every `if` in them that is settled by what
 * is known of the object: `values`, and the `const` and `default` of the fields it gets. An `if`
 * that hangs on a value not known, or holds a keyword `accepts` does not check, adds neither. Nor
 * does one on a value that may be no object: `values` is undefined and no rule describes one.
 * `done` holds the schemas whose `if` is settled. Returns whether it added any schema.
 */
function route(rules: Rules[], values: Data | undefined, done: Set<Data>): boolean {
  if (values === undefined && !rules.some((r) => r.schemas.some(isObjectSchema))) return false
  let added = false
  for (const { schemas, root } of rules)
    // The list grows while it is read, as a branch can hold an `if`.
    for (const s of schemas) {
      if (!('if' in s) || done.has(s) || !exact(s['if'], root)) continue
      const known = merge(held(rules), structuredClone(values ?? {}))
      const more = rules.flatMap((r) => r.schemas.flatMap(requiredBy))
      const passes = (how: 'partly' | 'known'): boolean => accepts(known, s['if'], root, more, how)
      const taken = passes('known') ? 'then' : passes('partly') ? undefined : 'else'
      if (taken === undefined) continue
      done.add(s)
      const branch = parts(s[taken], root)
      schemas.push(...branch)
      added ||= branch.length > 0
    }
  return added
}

/**
 * An object with every required field, in schema order, the furthest type's first, then every other
 * key of a type's `default` object. Such a key is its type's `default` for that field. `values` are
 * the object's fields known beforehand, if any are.
 */
function object(rules: Rules[], depth: number, values: Data = {}): Data {
  const out: Data = {}
  const stated = defaults(rules).map(asMap)
  if (depth >= MAX_DEPTH)
    return stated.reduceRight((into, d) => merge(into, structuredClone(d)), out)
  const required = [...rules]
    .reverse()
    .flatMap((r) => r.schemas)
    .flatMap(requiredBy)
  for (const name of [...required, ...[...stated].reverse().flatMap((d) => Object.keys(d))]) {
    if (Object.hasOwn(out, name)) continue
    const field = step(rules, (s) => property(s, name))
    for (const [i, own] of stated.entries())
      if (Object.hasOwn(own, name)) field[i]?.schemas.unshift({ default: own[name] })
    const known = Object.hasOwn(values, name) ? values[name] : undefined
    set(out, name, build(field, depth + 1, plain(known) ? known : undefined))
  }
  return out
}

/**
 * The value the rules of a chain of types, nearest first, ask for: the nearest `const`, else the
 * nearest `default`, that fits the rules of every type, the branches `choose` takes included. Else
 * a placeholder for the nearest `enum` with values that fit, or an empty value: of the first `type`
 * that every type allows, those the nearest one names first and `null` last, else of the one it
 * names. So a type that only requires, describes or narrows a field leaves its value to the types
 * it builds on. An object holds the required fields of every type and the keys of each `default`
 * object, each chosen the same way. `values`, the fields of an object known beforehand, only settle
 * which `if` branches apply. They are undefined when it is not known that the value is an object.
 */
function build(rules: Rules[], depth: number, values?: Data): unknown {
  const chosen = new Set<Data>()
  const routed = new Set<Data>()
  // A branch of one kind can hold, or settle, one of the other.
  do choose(rules, chosen)
  while (route(rules, values, routed))
  const everywhere = rules.flatMap((r) => r.schemas)
  const fitsAll = (value: unknown): boolean => everywhere.every((s) => fits(value, s))
  for (const key of ['const', 'default'])
    for (const s of everywhere) {
      const value = s[key]
      if (value === undefined || !fitsAll(value)) continue
      return key === 'default' && plain(value)
        ? object(rules, depth, values)
        : structuredClone(value)
    }
  for (const { enum: values } of everywhere) {
    const left = Array.isArray(values) ? values.filter(fitsAll) : []
    if (left.length > 0) return placeholder(left)
  }
  const types = (schemas: Data[]): unknown[] => {
    const all = schemas.flatMap((s) => s['type'] ?? [])
    return [...all.filter((t) => t !== 'null'), ...all.filter((t) => t === 'null')]
  }
  for (const { schemas } of rules) {
    const named = types(schemas)
    const allowed = [...named, ...types(everywhere)].find((t) =>
      everywhere.every((s) => allows(s, t)),
    )
    const type = named.length === 0 ? undefined : (allowed ?? named[0])
    if (type === 'object' || schemas.some(describesFields)) return object(rules, depth, values)
    if (type === 'array') {
      const min = Math.max(0, ...everywhere.map((p) => Number(p['minItems'] ?? 0)))
      return min > 0 && depth < MAX_DEPTH
        ? Array.from({ length: min }, () =>
            build(
              step(rules, (s) => s['items']),
              depth + 1,
            ),
          )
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

/** The loaded corpus at `root` and the type `name` in it, or that `uses` gives with no folder yet. Throws when the corpus cannot be used. */
function find(root: string, name: string): { c: Corpus; type: Type } {
  const c = load(root)
  if (c.fatal.length > 0) throw new Error(c.fatal.join('\n'))
  const type = c.types.get(name) ?? c.folderless.get(name)
  if (type === undefined)
    throw new Error(
      `${name}: no such type in ${c.name}; its types: ${[...c.types.keys(), ...c.folderless.keys()].join(', ') || 'none'}`,
    )
  return { c, type }
}

/** See `recordSkeleton`. */
function skeleton(type: Type, values: Data): Data {
  const rules = chain(type).flatMap(({ schema }) =>
    schema === undefined ? [] : [{ schemas: parts(schema, schema), root: schema }],
  )
  const data = build(rules, 0, values)
  return plain(data) ? data : {}
}

/**
 * The frontmatter of a new record of the type `type` in the corpus at `root`: every required
 * field of the type and of each type it extends or uses, in schema order, furthest type first. A
 * field is its `const` or `default`, a `<a | b>` placeholder for an `enum`, or an empty string,
 * number, boolean or list, and a required object is built out the same way. The keys of a `default`
 * object are in it too. It is a template, not a valid record.
 *
 * `values` holds the fields already known, such as the field that says which kind of record it is.
 * They are in the result, over the skeleton, and with the schemas' own `const` and `default` values
 * they settle each `if`: the fields its `then` or `else` requires are in the result too. An `if` on
 * a field whose value is not known adds none.
 *
 * Throws when the corpus has an error in its root file or the type is unknown.
 *
 * @experimental
 */
export function recordSkeleton(root: string, type: string, values: Data = {}): Data {
  return merge(skeleton(find(root, type).type, values), structuredClone(values))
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
  const known = { ...options.values, ...(declaresId ? { id: recordId } : {}) }
  const built = skeleton(t, known)
  const data: Data = declaresId ? { id: recordId, ...built } : built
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
