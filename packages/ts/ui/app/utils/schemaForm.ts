/** @experimental */
// The pure half of `DsSchemaForm`: a JSON Schema read as a tree of form nodes, and a value changed
// at one JSON pointer without touching any other place. No function compiles a schema or checks a
// value against one; the host's engine checks values. A union's branch is read from the value.
// The rules the components share are here too: which keys an object draws, a field's label, where
// an issue is drawn, and the context `DsSchemaForm` hands its nodes. What only the components read
// is in `schemaForm/internal.ts`, out of Nuxt's auto-imports.
import type { Component, InjectionKey } from 'vue'

import type { SchemaRowIds } from '../composables/useSchemaRowIds'
import {
  SCHEMA_FORM_KEYWORDS,
  schemaFormDefinition,
  schemaFormUnescape,
} from './schemaForm/internal'

/** A JSON Schema, draft 7 or 2020-12, as parsed JSON. */
export type DsSchema = Record<string, unknown>

export interface DsSchemaIssue {
  path: string
  severity: 'error' | 'warning' | 'info'
  message: string
}

export type DsSchemaKind =
  | 'object'
  | 'map'
  | 'list'
  | 'tagged-union'
  | 'union'
  | 'enum'
  | 'open-enum'
  | 'string'
  | 'number'
  | 'boolean'
  | 'json'

/**
 * A host's field: the component `DsSchemaForm` draws where `match` fits, in place of a leaf's
 * control or above a part's generated controls.
 */
export interface DsSchemaField {
  /** A JSON pointer with `*` for one segment, the name of a definition, or a `format`. */
  match: { pointer?: string; definition?: string; format?: string }
  /** Takes `DsSchemaFieldProps` and emits `DsSchemaFieldEmits`. */
  component: Component
  /** False when the field cannot hold this value: the generated controls are shown in its place. */
  accepts?: (value: unknown) => boolean
}

/**
 * What the form gives a host's field. A field declares them whole, read or not,
 * `defineProps<DsSchemaFieldProps>()`, so none lands on its root element as an attribute. One that
 * reads its value as a type its `accepts` lets through narrows it: `DsSchemaFieldProps & {
 * modelValue: T }`. Not generic: Vue's compiler keeps the props it resolves for one use of a
 * generic type for every other.
 */
export interface DsSchemaFieldProps {
  /** The value at `pointer`. */
  modelValue: unknown
  /** The node's schema, its `$ref` followed. */
  schema: DsSchema
  /** Where the field is drawn: what it emits as `update:modelValue` is written here. */
  pointer: string
  /** The label the node's generated control would have. */
  label: string
  /** The issues at `pointer` and under it. */
  issues: readonly DsSchemaIssue[]
  /** The form's: while it is true, nothing the field emits is written. */
  readonly: boolean
}

/** What a host's field emits: `defineEmits<DsSchemaFieldEmits<T>>()`. */
export interface DsSchemaFieldEmits<T = unknown> {
  /** The value to write at the field's pointer. */
  'update:modelValue': [value: T]
  /**
   * `true` while the field holds input it has not written, `false` once it writes or lets go. A
   * field that never emits it never holds.
   */
  'update:held': [holds: boolean]
}

/**
 * Input the form shows that is not in its value, at `pointer`: a raw block's text that does not
 * parse (`unparsed`), or a host's field or a generated leaf that holds what it has not written,
 * or a map's row that shows a refused name (`held`).
 */
export interface DsSchemaUnwritten {
  pointer: string
  source: 'unparsed' | 'held'
}

const KNOWN = new Set(SCHEMA_FORM_KEYWORDS)

/** The keywords beside a `$ref` carried onto its target: the place's own label and help. */
const CARRIED = new Set(['title', 'description', 'default'])

/** Whether a value is a JSON object: not `null`, not an array. */
export const schemaFormIsObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Equal as JSON, key order included. */
export function schemaFormSameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) && a.length === b.length && a.every((x, i) => schemaFormSameJson(x, b[i]))
    )
  }
  if (!schemaFormIsObject(a) || !schemaFormIsObject(b)) return false
  const ak = Object.keys(a)
  const bk = Object.keys(b)
  return (
    ak.length === bk.length && ak.every((k, i) => k === bk[i] && schemaFormSameJson(a[k], b[k]))
  )
}

/** A pointer's segments, each unescaped. Throws on text that is not a pointer. */
export function schemaFormSegments(pointer: string): string[] {
  if (pointer === '') return []
  if (!pointer.startsWith('/')) throw new Error(`Not a JSON pointer: "${pointer}"`)
  return pointer.slice(1).split('/').map(schemaFormUnescape)
}

/**
 * The pointer of the node that holds the one at `pointer`: `''` for a top-level key and for the
 * root.
 */
export const schemaFormParent = (pointer: string): string =>
  pointer.slice(0, Math.max(pointer.lastIndexOf('/'), 0))

/** Whether `pointer` is strictly under `part`: `/a/b` is under `/a`, `/ab` and `/a` are not. */
export const schemaFormIsUnder = (pointer: string, part: string): boolean =>
  pointer.startsWith(`${part}/`)

/** Whether `pointer` is at `at` or under it: `/a` and `/a/b` are, `/ab` is not. */
export const schemaFormUnder = (pointer: string, at: string): boolean =>
  pointer === at || schemaFormIsUnder(pointer, at)

/** The index a segment names in `list`, or -1. With `append`, one past the end is an index. */
function indexOf(list: readonly unknown[], segment: string, append: boolean): number {
  if (!/^(0|[1-9]\d*)$/.test(segment)) return -1
  const i = Number(segment)
  return i < list.length || (append && i === list.length) ? i : -1
}

/**
 * `schema` with a local `$ref` followed, as often as it takes. Throws on a `$ref` that is not
 * local, or that names no schema: nothing, or text whose `%` escapes do not decode. The `title`,
 * `description` and `default` written beside a `$ref`, at the place that uses a definition, win
 * over the target's; any other keyword beside it is read past. A cycle of `$ref`s with nothing
 * between them ends as any JSON: `{}` with the `title`, `description` and `default` carried from
 * beside them.
 */
export function schemaFormResolve(root: DsSchema, schema: DsSchema): DsSchema {
  let at = schema
  let beside: DsSchema | undefined
  const seen = new Set<string>()
  while (typeof at.$ref === 'string') {
    const ref = at.$ref
    for (const [key, v] of Object.entries(at)) {
      if (CARRIED.has(key) && !(beside && Object.hasOwn(beside, key))) (beside ??= {})[key] = v
    }
    if (seen.has(ref)) return { ...beside }
    seen.add(ref)
    if (!ref.startsWith('#')) throw new Error(`Only a local $ref is read: "${ref}"`)
    const target = refTarget(root, ref)
    if (!schemaFormIsObject(target)) throw new Error(`The $ref "${ref}" names no schema`)
    at = target
  }
  return beside ? { ...at, ...beside } : at
}

/** What a local `$ref` names in `root`, or undefined: also for text that is not a pointer. */
function refTarget(root: DsSchema, ref: string): unknown {
  let pointer: string
  try {
    pointer = decodeURIComponent(ref.slice(1))
  } catch {
    return undefined
  }
  return pointer === '' || pointer.startsWith('/') ? schemaFormGet(root, pointer) : undefined
}

/**
 * The branches of an `anyOf` as it holds them, `$ref` and all: each object, and `{}` for a `true`,
 * which is any value. Undefined where there is no `anyOf`, or no branch in it.
 */
function anyOfBranches(s: DsSchema): DsSchema[] | undefined {
  if (!Array.isArray(s.anyOf)) return undefined
  const branches = s.anyOf.flatMap((b): DsSchema[] =>
    b === true ? [{}] : schemaFormIsObject(b) ? [b] : [],
  )
  return branches.length > 0 ? branches : undefined
}

/** The branches of an `anyOf`, each resolved, or undefined where there is none. */
function branchesOf(root: DsSchema, s: DsSchema): DsSchema[] | undefined {
  return anyOfBranches(s)?.map((b) => schemaFormResolve(root, b))
}

const namesNull = (s: DsSchema) =>
  s.type === 'null' || (Array.isArray(s.type) && s.type.includes('null'))

const hasEnum = (s: DsSchema): s is DsSchema & { enum: unknown[] } => Array.isArray(s.enum)

const isPlainString = (s: DsSchema) => s.type === 'string' && !hasEnum(s) && !('const' in s)

/** The index of the `enum` branch of an `anyOf` of one `enum` and one plain string, else -1. */
function openEnumIndex(branches: readonly DsSchema[]): number {
  if (branches.length !== 2) return -1
  const e = branches.findIndex(hasEnum)
  return e >= 0 && isPlainString(branches[1 - e]!) ? e : -1
}

export function schemaFormKind(root: DsSchema, schema: DsSchema): DsSchemaKind {
  const s = schemaFormResolve(root, schema)
  const branches = branchesOf(root, s)
  if (Object.keys(s).some((k) => !KNOWN.has(k)) || namesNull(s) || branches?.some(namesNull)) {
    return 'json'
  }
  if (hasEnum(s) || 'const' in s) return 'enum'
  if (branches) {
    if (openEnumIndex(branches) >= 0) return 'open-enum'
    return schemaFormTag(root, s) === undefined ? 'union' : 'tagged-union'
  }
  if (Array.isArray(s.type)) return 'union'
  switch (s.type) {
    case 'object':
      return schemaFormIsObject(s.properties) || s.additionalProperties === false ? 'object' : 'map'
    case 'array':
      return schemaFormIsObject(s.items) ? 'list' : 'json'
    case 'string':
      return 'string'
    case 'number':
    case 'integer':
      return 'number'
    case 'boolean':
      return 'boolean'
    default:
      return 'json'
  }
}

const NO_TAG = Symbol('no tag')

/** The schema an object's `properties` names for `key`, its own key only, or undefined. */
export function schemaFormPropertyOf(schema: DsSchema, key: string): DsSchema | undefined {
  const { properties } = schema
  if (!schemaFormIsObject(properties) || !Object.hasOwn(properties, key)) return undefined
  const p = properties[key]
  return schemaFormIsObject(p) ? p : undefined
}

/** How deep a union is read inside its own branches before the reading stops. */
const UNION_DEPTH = 16

/** The `const` a branch holds at `key`, or `NO_TAG`. */
function tagOf(root: DsSchema, branch: DsSchema, key: string): unknown {
  const p = schemaFormPropertyOf(branch, key)
  if (branch.type !== 'object' || !p) return NO_TAG
  const r = schemaFormResolve(root, p)
  return 'const' in r ? r.const : NO_TAG
}

/** The key every branch of a `tagged-union` holds as a `const`, a different one in each. */
export function schemaFormTag(root: DsSchema, schema: DsSchema): string | undefined {
  const branches = branchesOf(root, schemaFormResolve(root, schema))
  const first = branches?.[0]
  if (!branches || !first || !schemaFormIsObject(first.properties)) return undefined
  return Object.keys(first.properties).find((key) => {
    const tags = branches.map((b) => tagOf(root, b, key))
    return (
      !tags.includes(NO_TAG) &&
      tags.every((tag, i) => tags.slice(i + 1).every((other) => !schemaFormSameJson(tag, other)))
    )
  })
}

function typeFits(type: unknown, value: unknown): boolean {
  if (type === undefined) return true
  if (Array.isArray(type)) return type.some((t) => typeFits(t, value))
  switch (type) {
    case 'object':
      return schemaFormIsObject(value)
    case 'array':
      return Array.isArray(value)
    case 'integer':
      return Number.isInteger(value)
    case 'number':
      return typeof value === 'number'
    case 'string':
    case 'boolean':
      return typeof value === type
    case 'null':
      return value === null
    default:
      return false
  }
}

/**
 * The index of the branch `value` is, read from the value. Undefined when it is none.
 *
 * A `tagged-union`'s branch is the one whose tag `const` equals the value's tag. An `open-enum`'s
 * is the `enum` branch for a name of the enum and the plain string for any other string. Any
 * other union's is read from the branches that fit the value: its JSON type, and its `const` or
 * `enum`. Of those, only the ones an object's keys do not refuse (`objectRefuses`) are ranked,
 * when there are any; when every one refuses, all are: a stray key every closed branch refuses
 * keeps the branch the rest of the value reads as. Then the object branch whose required keys the
 * value all holds and that has the most of them, the first on a tie; else the first.
 * A `type` that is a list of types is a union of one branch per type.
 */
export function schemaFormVariant(
  root: DsSchema,
  schema: DsSchema,
  value: unknown,
): number | undefined {
  return variantOf(root, schema, value, 0)
}

function variantOf(
  root: DsSchema,
  schema: DsSchema,
  value: unknown,
  depth: number,
): number | undefined {
  if (value === undefined || depth > UNION_DEPTH) return undefined
  const s = schemaFormResolve(root, schema)
  if (!branchesOf(root, s) && !Array.isArray(s.type)) return undefined
  const branches = schemaFormBranches(root, s).map((b) => schemaFormResolve(root, b))
  const tag = schemaFormTag(root, s)
  if (tag !== undefined) {
    if (!schemaFormIsObject(value) || !Object.hasOwn(value, tag)) return undefined
    const i = branches.findIndex((b) => schemaFormSameJson(tagOf(root, b, tag), value[tag]))
    return i < 0 ? undefined : i
  }
  const e = openEnumIndex(branches)
  if (e >= 0) {
    if (typeof value !== 'string') return undefined
    return (branches[e]!.enum as unknown[]).includes(value) ? e : 1 - e
  }
  const fits = branches
    .map((b, i) => ({ b, i }))
    .filter(
      ({ b }) =>
        typeFits(b.type, value) &&
        (!('const' in b) || schemaFormSameJson(b.const, value)) &&
        (!hasEnum(b) || b.enum.some((x) => schemaFormSameJson(x, value))) &&
        // A branch that is itself a union, such as an open enum, fits when one of its own does.
        (!anyOfBranches(b) || variantOf(root, b, value, depth + 1) !== undefined),
    )
  const kept = fits.filter(({ b }) => !objectRefuses(root, b, value))
  const ranked = kept.length > 0 ? kept : fits
  let holds: { i: number; count: number } | undefined
  for (const { b, i } of ranked) {
    if (b.type !== 'object' || !schemaFormIsObject(value)) continue
    const required = Array.isArray(b.required) ? b.required.map(String) : []
    if (!required.every((k) => Object.hasOwn(value, k))) continue
    if (!holds || required.length > holds.count) holds = { i, count: required.length }
  }
  return holds?.i ?? ranked[0]?.i
}

/**
 * Whether an object branch refuses an object `value` by its keys: a key whose property's `const`
 * or `enum` does not hold the key's value, or a key a closed object (`additionalProperties: false`)
 * does not know (`schemaObjectKnows`).
 */
function objectRefuses(root: DsSchema, branch: DsSchema, value: unknown): boolean {
  if (!schemaFormIsObject(value)) return false
  return Object.entries(value).some(([key, v]) => {
    const p = schemaFormPropertyOf(branch, key)
    if (!p) return branch.additionalProperties === false && !schemaObjectKnows(branch, key)
    const r = schemaFormResolve(root, p)
    return (
      ('const' in r && !schemaFormSameJson(r.const, v)) ||
      (hasEnum(r) && !r.enum.some((x) => schemaFormSameJson(x, v)))
    )
  })
}

/**
 * A union's branches as its schema holds them, `$ref` and all, in the order `schemaFormVariant`
 * counts them: the objects of its `anyOf`, `{}` for a `true` in it, or one `{ type }` per entry of
 * a `type` that is a list. `[]` for a schema that is neither, or an `anyOf` with no branch.
 */
export function schemaFormBranches(root: DsSchema, schema: DsSchema): DsSchema[] {
  const s = schemaFormResolve(root, schema)
  const branches = anyOfBranches(s)
  if (branches) return branches
  return Array.isArray(s.type) ? s.type.map((type) => ({ type })) : []
}

/** A JSON type in words: how a union's shape with nothing else to go by is named. */
const TYPE_WORDS: Record<string, string> = {
  string: 'Text',
  number: 'Number',
  integer: 'Whole number',
  boolean: 'Yes or no',
  array: 'List',
  object: 'Object',
  null: 'Nothing',
}

/** A value as a person reads it: a string as written, anything else as JSON. */
export const schemaFormText = (value: unknown) =>
  typeof value === 'string' ? value : JSON.stringify(value)

/**
 * The name of a shape of a union with no tag: its `title`; else the definition its `$ref` names,
 * in words; else its `const` in words; else an object's required keys in words; else its JSON
 * type in words. An open enum is "Text". `branch` is as the union holds it, `$ref` and all.
 */
export function schemaFormShapeLabel(root: DsSchema, branch: DsSchema): string {
  const s = schemaFormResolve(root, branch)
  if (typeof s.title === 'string' && s.title) return s.title
  const definition = schemaFormDefinition(branch)
  if (definition !== undefined) return schemaFormWords(definition)
  if ('const' in s) return schemaFormVariantLabel(s.const)
  const required = Array.isArray(s.required) ? s.required.map(String) : []
  if (s.type === 'object' && required.length > 0) {
    return schemaFormWords(required.map((key) => schemaFormWords(key).toLowerCase()).join(', '))
  }
  if (schemaFormKind(root, s) === 'open-enum') return 'Text'
  const type = Array.isArray(s.type) ? s.type[0] : s.type
  return (typeof type === 'string' && TYPE_WORDS[type]) || 'Any JSON'
}

/**
 * A value to choose, in words: a tagged union's variant by its tag's value, or an enum's option.
 * Text that starts with `-` is as written, so a sort order's `-created` is not read as `created`;
 * so is text with no word in it.
 */
export function schemaFormVariantLabel(tag: unknown): string {
  if (typeof tag !== 'string') return schemaFormText(tag)
  return tag.startsWith('-') ? tag : schemaFormWords(tag) || tag
}

/**
 * The union's value once the person picks branch `to`. With a tag: the keys of `value` the new
 * branch also knows (`schemaObjectKnows`) stay in their places, the tag is set to the new
 * branch's (first, where `value` has none), its required keys that are missing are filled with
 * `schemaFormEmpty`, last, and every other key leaves. With no tag: `schemaFormEmpty` of the new
 * branch.
 */
export function schemaFormVariantChange(
  root: DsSchema,
  schema: DsSchema,
  value: unknown,
  to: number,
): unknown {
  const branch = schemaFormBranches(root, schema)[to]
  if (!branch) return value
  const empty = schemaFormEmpty(root, branch)
  const tag = schemaFormTag(root, schema)
  if (tag === undefined || !schemaFormIsObject(empty)) return empty
  const target = schemaFormResolve(root, branch)
  // The branch's own tag, whether or not it lists the tag as required.
  const tagValue = tagOf(root, target, tag)
  const old = schemaFormIsObject(value) ? value : {}
  const next: Record<string, unknown> = Object.hasOwn(old, tag) ? {} : { [tag]: tagValue }
  for (const [key, v] of Object.entries(old)) {
    if (key === tag) next[key] = tagValue
    else if (schemaObjectKnows(target, key)) next[key] = v
  }
  for (const [key, v] of Object.entries(empty)) if (!Object.hasOwn(next, key)) next[key] = v
  return next
}

/**
 * The smallest value that fits: required keys only, the `const` or the first enum value, a union's
 * first branch, `''`, `0`, `false`, `[]`, `{}`. A schema with no `type` gives `{}`, and so does a
 * required key that leads back to a schema it is already inside.
 */
export function schemaFormEmpty(root: DsSchema, schema: DsSchema): unknown {
  return emptyOf(root, schema, new Set())
}

function emptyOf(root: DsSchema, schema: DsSchema, inside: Set<DsSchema>): unknown {
  if (inside.has(schema)) return {}
  inside.add(schema)
  try {
    const s = schemaFormResolve(root, schema)
    if ('const' in s) return s.const
    if (Array.isArray(s.enum) && s.enum.length > 0) return s.enum[0]
    const first = anyOfBranches(s)?.[0]
    if (first) return emptyOf(root, first, inside)
    const type = Array.isArray(s.type) ? s.type[0] : s.type
    return type === 'object' ? emptyObject(root, s, inside) : emptyOfType(type)
  } finally {
    inside.delete(schema)
  }
}

/**
 * An object of the required keys, in the order of `properties`, then any `properties` lacks. Each
 * is an own key, `__proto__` too.
 */
function emptyObject(root: DsSchema, s: DsSchema, inside: Set<DsSchema>): Record<string, unknown> {
  const properties = schemaFormIsObject(s.properties) ? Object.keys(s.properties) : []
  const required = new Set(Array.isArray(s.required) ? s.required.map(String) : [])
  const other = schemaFormIsObject(s.additionalProperties) ? s.additionalProperties : {}
  const out = new Map<string, unknown>()
  for (const key of [...properties, ...required]) {
    if (!required.has(key) || out.has(key)) continue
    out.set(key, emptyOf(root, schemaFormPropertyOf(s, key) ?? other, inside))
  }
  return Object.fromEntries(out)
}

function emptyOfType(type: unknown): unknown {
  switch (type) {
    case 'array':
      return []
    case 'string':
      return ''
    case 'number':
    case 'integer':
      return 0
    case 'boolean':
      return false
    case 'null':
      return null
    default:
      return {}
  }
}

/** The value at `pointer`, or undefined where it names nothing. */
export function schemaFormGet(value: unknown, pointer: string): unknown {
  let at = value
  for (const segment of schemaFormSegments(pointer)) {
    if (Array.isArray(at)) {
      const i = indexOf(at, segment, false)
      if (i < 0) return undefined
      at = at[i]
    } else if (schemaFormIsObject(at) && Object.hasOwn(at, segment)) {
      at = at[segment]
    } else {
      return undefined
    }
  }
  return at
}

/**
 * A new value with `next` at `pointer`. Only the containers on the way are copied; every other key
 * and item keeps its place and its identity. A key that exists keeps its place among its object's
 * keys, a new key goes last, and an index one past a list's end appends. Where `next` equals the
 * value there, the same value comes back. `undefined` removes the key or the item, as
 * `schemaFormRemove` does: no key is made to hold it. Throws, for any `next` but `undefined`, where
 * a container on the way is missing.
 */
export function schemaFormSet(value: unknown, pointer: string, next: unknown): unknown {
  if (next === undefined) return schemaFormRemove(value, pointer)
  return setAt(value, schemaFormSegments(pointer), 0, next, pointer)
}

function setAt(
  at: unknown,
  path: string[],
  depth: number,
  next: unknown,
  pointer: string,
): unknown {
  if (depth === path.length) return schemaFormSameJson(at, next) ? at : next
  const segment = path[depth]!
  if (Array.isArray(at)) {
    const i = indexOf(at, segment, true)
    if (i < 0) throw new Error(`schemaFormSet: no item "${segment}" on the way to "${pointer}"`)
    const child = setAt(at[i], path, depth + 1, next, pointer)
    if (i < at.length && child === at[i]) return at
    const copy = at.slice()
    copy[i] = child
    return copy
  }
  if (!schemaFormIsObject(at)) throw new Error(`schemaFormSet: nothing to hold "${pointer}"`)
  const had = Object.hasOwn(at, segment)
  const child = setAt(at[segment], path, depth + 1, next, pointer)
  if (had && child === at[segment]) return at
  return { ...at, [segment]: child }
}

/**
 * A new value without the key or the item at `pointer`; the items after it move up. A pointer
 * that names nothing returns the same value.
 */
export function schemaFormRemove(value: unknown, pointer: string): unknown {
  return removeAt(value, schemaFormSegments(pointer), 0)
}

function removeAt(at: unknown, path: string[], depth: number): unknown {
  if (path.length === 0) return undefined
  const segment = path[depth]!
  const last = depth === path.length - 1
  if (Array.isArray(at)) {
    const i = indexOf(at, segment, false)
    if (i < 0) return at
    if (last) return at.toSpliced(i, 1)
    const child = removeAt(at[i], path, depth + 1)
    return child === at[i] ? at : at.with(i, child)
  }
  if (!schemaFormIsObject(at) || !Object.hasOwn(at, segment)) return at
  if (last) {
    const { [segment]: _, ...rest } = at
    return rest
  }
  const child = removeAt(at[segment], path, depth + 1)
  return child === at[segment] ? at : { ...at, [segment]: child }
}

function pointerFits(pattern: string, pointer: string): boolean {
  const want = schemaFormSegments(pattern)
  const have = schemaFormSegments(pointer)
  return want.length === have.length && want.every((s, i) => s === '*' || s === have[i])
}

/** 0 for a `pointer` match, 1 for a `definition`, 2 for a `format`; 3 for one that names none. */
function rankOf(match: DsSchemaField['match']): number {
  if (match.pointer !== undefined) return 0
  if (match.definition !== undefined) return 1
  return match.format !== undefined ? 2 : 3
}

/**
 * The host's field for a place. Among the fields whose `match` fits, a `pointer` match wins, then
 * a `definition`, then a `format`; within one, the list's order. A `match` with several keys fits
 * when all fit, and one with none fits nothing. `*` fits one segment: `/spec/triggers/*`.
 */
export function schemaFormMatch(
  fields: readonly DsSchemaField[],
  at: { pointer: string; definition?: string | undefined; format?: string | undefined },
): DsSchemaField | undefined {
  let best: DsSchemaField | undefined
  let bestRank = 3
  for (const field of fields) {
    const { match } = field
    const rank = rankOf(match)
    if (
      rank < bestRank &&
      (match.pointer === undefined || pointerFits(match.pointer, at.pointer)) &&
      (match.definition === undefined || match.definition === at.definition) &&
      (match.format === undefined || match.format === at.format)
    ) {
      best = field
      bestRank = rank
    }
  }
  return best
}

/** The kinds a host's field is drawn above, with "All fields" under it, and not in place of. */
const PART_KINDS = new Set<DsSchemaKind>(['object', 'map', 'list', 'tagged-union', 'union'])

/** Whether a node of `kind` is a part: an object, a map, a list or a union. */
export const schemaFormIsPart = (kind: DsSchemaKind) => PART_KINDS.has(kind)

/** The kinds a leaf is drawn as: one control (`DsSchemaScalar`). */
const LEAF_KINDS = [
  'string',
  'number',
  'boolean',
  'enum',
  'open-enum',
] as const satisfies readonly DsSchemaKind[]

export type DsSchemaLeafKind = (typeof LEAF_KINDS)[number]

/** Whether a node of `kind` is a leaf: text, a number, a switch, a choice or an open choice. */
export const schemaFormIsLeaf = (kind: DsSchemaKind): kind is DsSchemaLeafKind =>
  (LEAF_KINDS as readonly DsSchemaKind[]).includes(kind)

/** What a value of each typed leaf's JSON `type` is called. */
const LEAF_TYPE_NAMES: Record<string, string> = {
  string: 'a string',
  number: 'a number',
  integer: 'an integer',
  boolean: 'a boolean',
}

/**
 * Why a text, number or switch leaf cannot show its value, "This value is not a number" for
 * `"30s"`, or undefined: for a value its schema's `type` holds, for no value, and for a choice,
 * which shows any value in its placeholder. `schema` is the leaf's, its `$ref` followed.
 */
export function schemaFormMistyped(
  kind: DsSchemaLeafKind,
  schema: DsSchema,
  value: unknown,
): string | undefined {
  if (value === undefined || kind === 'enum' || kind === 'open-enum') return undefined
  const name = typeof schema.type === 'string' ? LEAF_TYPE_NAMES[schema.type] : undefined
  return name && !typeFits(schema.type, value) ? `This value is not ${name}` : undefined
}

/**
 * The host's field drawn at a node: `schemaFormMatch` of its pointer, the definition its own
 * `$ref` names and its `format`, when the field's `accepts` does not refuse `value`. `schema` is
 * the node's as its parent holds it, `$ref` and all.
 */
export function schemaFormFieldAt(
  root: DsSchema,
  fields: readonly DsSchemaField[],
  schema: DsSchema,
  pointer: string,
  value: unknown,
): DsSchemaField | undefined {
  if (fields.length === 0) return undefined
  const format = schemaFormResolve(root, schema).format
  const field = schemaFormMatch(fields, {
    pointer,
    definition: schemaFormDefinition(schema),
    format: typeof format === 'string' ? format : undefined,
  })
  return field && (field.accepts?.(value) ?? true) ? field : undefined
}

/** The issues whose `path` is `pointer` or below it. */
export function schemaFormIssuesUnder(
  issues: readonly DsSchemaIssue[],
  pointer: string,
): DsSchemaIssue[] {
  return issues.filter((issue) => schemaFormUnder(issue.path, pointer))
}

/**
 * A key in words: `max_attempts` is "Max attempts", `timeZone` "Time zone", `HTTPServer`
 * "Http server".
 */
export function schemaFormWords(key: string): string {
  const text = key
    .replace(/([A-Z]{2,})([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s_-]+/)
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** What `DsSchemaForm` hands every node under it. */
export interface DsSchemaFormContext {
  readonly root: DsSchema
  readonly issues: readonly DsSchemaIssue[]
  readonly readonly: boolean
  /** Every raw JSON block read-only; the other controls as `readonly` says. */
  readonly rawReadonly: boolean
  readonly at: string | undefined
  /** The host's own fields, each drawn where it matches (`schemaFormFieldAt`). */
  readonly fields: readonly DsSchemaField[]
  /** The document as first loaded: an object it does not have at a pointer is one the form made. */
  readonly base: unknown
  /** The issues drawn at `pointer`: its own, and those below it that no node under it draws. */
  issuesShownAt: (pointer: string) => readonly DsSchemaIssue[]
  set: (pointer: string, next: unknown) => void
  remove: (pointer: string) => void
  /**
   * What a raw block, or a node's field or leaf, holds that is not in the value, by a token of
   * its own; `undefined` once it holds nothing.
   */
  unwritten: (token: object, input: DsSchemaUnwritten | undefined) => void
  /** The union's memory of its branches' values, by its branch's index, for its `memoryPath`. */
  unionMemory: (memoryPath: string) => Map<number, unknown>
  /** The row ids of the list or map at `memoryPath`. */
  rowIds: (memoryPath: string) => SchemaRowIds
}

export const DS_SCHEMA_FORM: InjectionKey<DsSchemaFormContext> = Symbol('DsSchemaForm')

/** The pointer of `key` inside the value at `pointer`, `~` and `/` escaped. */
export function schemaFormJoin(pointer: string, key: string): string {
  return `${pointer}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`
}

/** A field's label: its schema's `title`, else its key in words. An empty title counts as none. */
export function schemaFormLabel(schema: DsSchema, key: string): string {
  return typeof schema.title === 'string' && schema.title ? schema.title : schemaFormWords(key)
}

/** A node's help text: its schema's `description`, or undefined. An empty one counts as none. */
export function schemaFormDescription(schema: DsSchema): string | undefined {
  return typeof schema.description === 'string' && schema.description
    ? schema.description
    : undefined
}

/** The document's label: its root schema's `title`, else "Document". */
export function schemaFormRootLabel(root: DsSchema): string {
  return schemaFormLabel(schemaFormResolve(root, root), 'document')
}

/** A list item's label: the list's, and the item's place counted from 1. */
export function schemaFormItemLabel(listLabel: string, index: number): string {
  return `${listLabel} ${index + 1}`
}

/** The schema of a map's values: its `additionalProperties`, else any JSON. */
export function schemaFormMapValue(schema: DsSchema): DsSchema {
  return schemaFormIsObject(schema.additionalProperties) ? schema.additionalProperties : {}
}

/** Whether `pattern` fits `key`: read with the `u` flag as JSON Schema says, else without it,
 *  which takes the escapes `u` refuses, such as `\-`. A pattern neither reads fits nothing. */
function patternFits(pattern: string, key: string): boolean {
  for (const flags of ['u', '']) {
    try {
      return new RegExp(pattern, flags).test(key)
    } catch {
      // Read again without `u`, or fit nothing.
    }
  }
  return false
}

/**
 * Whether an object's schema knows `key`: its `properties` name it, or one of its
 * `patternProperties` patterns fits it (`patternFits`). `schema` is the object's, `$ref` followed.
 */
export function schemaObjectKnows(schema: DsSchema, key: string): boolean {
  if (schemaFormIsObject(schema.properties) && Object.hasOwn(schema.properties, key)) return true
  if (!schemaFormIsObject(schema.patternProperties)) return false
  return Object.keys(schema.patternProperties).some((pattern) => patternFits(pattern, key))
}

/**
 * Whether an object draws its key `key` as a node: a key the value has, or a required leaf. Any
 * other key of `properties` is a chip under "Not set". `schema` is the object's, `$ref` followed.
 */
export function schemaObjectDraws(
  root: DsSchema,
  schema: DsSchema,
  value: Record<string, unknown>,
  key: string,
): boolean {
  if (Object.hasOwn(value, key)) return true
  const property = schemaFormPropertyOf(schema, key)
  const required = Array.isArray(schema.required) && schema.required.includes(key)
  return required && property !== undefined && schemaFormIsLeaf(schemaFormKind(root, property))
}

/**
 * Where an issue at `path` is drawn, and where the form's `at` goes: the drawn node nearest to it,
 * at it or above it, walking down an object into a key it draws, a list into an item it has, a map
 * into a key it has, and a union into the branch its value is (`schemaFormVariant`), and no
 * further. A tagged union's branch is an object whose tag is drawn too; a union with no tag draws
 * its branch at its own pointer; a value of no branch is drawn whole. `label` is the field `path`
 * names, the deepest one on the way: a key the schema's objects name, a list's item
 * (`schemaFormItemLabel`), and a map's key or a key `properties` does not name, drawn, as its own
 * spelling. Undefined at the root, or for text that is not a pointer.
 *
 * `field` is true when the node is the host's field at `pointer` (`schemaFormFieldAt`), not the
 * generated node under its "All fields": a field for a leaf, which has nothing under it, or a
 * field for a part when `path` is the part's own pointer.
 */
export function schemaFormPlace(
  root: DsSchema,
  value: unknown,
  path: string,
  fields: readonly DsSchemaField[] = [],
): { pointer: string; label: string | undefined; field: boolean } {
  let segments: string[]
  try {
    segments = schemaFormSegments(path)
  } catch {
    return { pointer: '', label: undefined, field: false }
  }
  let pointer = ''
  let label: string | undefined
  let schema = root
  /** The schema of the node at `pointer`, as its parent holds it. */
  let held = root
  let at = value
  let drawn = true
  /** Union steps taken at one segment: a cycle of unions with nothing between them ends. */
  let unionSteps = 0
  for (let i = 0; i < segments.length;) {
    const segment = segments[i]!
    const kind = schemaFormKind(root, schema)
    if ((kind === 'tagged-union' || kind === 'union') && drawn && unionSteps < UNION_DEPTH) {
      const branch = schemaFormVariant(root, schema, at)
      if (branch === undefined) break
      schema = schemaFormBranches(root, schema)[branch]!
      unionSteps++
      continue
    }
    const resolved = schemaFormResolve(root, schema)
    /** The child's schema; undefined where the child is drawn as JSON, with nothing under it. */
    let child: DsSchema | undefined
    let childLabel: string
    if (kind === 'object') {
      drawn &&= schemaFormIsObject(at) && schemaObjectDraws(root, resolved, at, segment)
      child = schemaFormPropertyOf(resolved, segment)
      childLabel = child ? schemaFormLabel(schemaFormResolve(root, child), segment) : segment
    } else if (kind === 'list' && /^(0|[1-9]\d*)$/.test(segment)) {
      const index = Number(segment)
      drawn &&= Array.isArray(at) && index < at.length
      child = resolved.items as DsSchema
      childLabel = schemaFormItemLabel(label ?? schemaFormRootLabel(root), index)
    } else if (kind === 'map') {
      drawn &&= schemaFormIsObject(at) && Object.hasOwn(at, segment)
      child = schemaFormMapValue(resolved)
      childLabel = segment
    } else {
      break
    }
    if (drawn) {
      pointer = schemaFormJoin(pointer, segment)
      at = (at as Record<string, unknown>)[segment]
      held = child ?? {}
    }
    if (!child) {
      if (drawn) label = childLabel
      break
    }
    label = childLabel
    schema = child
    unionSteps = 0
    i++
  }
  const found = schemaFormFieldAt(root, fields, held, pointer, at)
  const field =
    found !== undefined && (!schemaFormIsPart(schemaFormKind(root, held)) || pointer === path)
  return { pointer, label, field }
}
