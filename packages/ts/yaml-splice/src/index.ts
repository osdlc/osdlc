/**
 * Edit fields of a YAML mapping in place, on bytes: set, remove or rename a
 * field, at the top level or nested by path, and every byte outside the
 * edited span stays as it was. Also reads one YAML document to a value, as
 * the editor reads it.
 *
 * Native TypeScript on the npm `yaml` package (v2). It implements the
 * `yaml-splice` conformance family's SPEC.md, as the `yaml-splice` Rust crate
 * does, and passes the same cases: an edit that changes no value returns the
 * input bytes, and every byte outside an edited span is kept.
 */
import { type Edit, type Segment, edit } from './edit.ts'
import { EditError, type EditErrorCode, type EditSpan } from './errors.ts'
import { type LoadErrorKind, YamlLoadError, readDocument } from './read.ts'
import { hasLoneSurrogate } from './text.ts'
import type { YamlValue } from './value.ts'

export {
  EditError,
  type EditErrorCode,
  type EditSpan,
  type LoadErrorKind,
  YamlLoadError,
  type YamlValue,
}

/**
 * A value a `Set` or `SetPath` edit writes. A `bigint` is an integer, written
 * exactly at any size. A `number` that is a whole number below 1e21 in
 * magnitude is an integer too; any other finite `number` is a float, and a
 * non-finite one is refused as `UnrenderableValue`. A mapping is a `Map` with
 * string keys, which keeps its order, or a plain object, whose keys come in
 * JavaScript's property order (integer-like keys first).
 */
export type EditValue =
  | null
  | boolean
  | number
  | bigint
  | string
  | readonly EditValue[]
  | ReadonlyMap<string, EditValue>
  | { readonly [key: string]: EditValue }

/**
 * A path into the document: a string is a mapping key, a non-negative integer
 * a position in a sequence. An empty path is refused as `UnsupportedPath`.
 */
export type EditPath = readonly (string | number)[]

/**
 * One field edit, externally tagged: exactly one of `Set`, `Remove`, `Rename`
 * (top-level keys) or `SetPath`, `RemovePath`, `RenamePath` (nested, by
 * {@link EditPath}). A one-segment path behaves like the top-level edit. A
 * `Remove` of a key that is not there changes nothing.
 */
export type FieldEdit =
  | { readonly Set: { readonly key: string; readonly value: EditValue } }
  | { readonly Remove: { readonly key: string } }
  | { readonly Rename: { readonly from: string; readonly to: string } }
  | { readonly SetPath: { readonly path: EditPath; readonly value: EditValue } }
  | { readonly RemovePath: { readonly path: EditPath } }
  | { readonly RenamePath: { readonly path: EditPath; readonly to: string } }

/** How {@link editYaml} matches keys. */
export interface EditOptions {
  /**
   * Match keys exactly. The default, `false`, matches them ignoring case:
   * both sides lowercased, nothing else normalised.
   */
  readonly caseSensitive?: boolean
}

/** The result of an edit batch. */
export interface EditOutcome {
  /** The complete output bytes. On a semantic no-op, byte-identical to input. */
  readonly bytes: Uint8Array
  /** Whether any edit changed a byte. `false` means `bytes` equals the input. */
  readonly changed: boolean
}

/**
 * Edit `source` (UTF-8 YAML bytes, optionally led by a BOM) with an ordered
 * batch of `edits`, returning new bytes plus a `changed` flag, or throwing a
 * typed {@link EditError}.
 *
 * The edits apply in order, and each sees the result of the ones before it.
 * The batch is atomic: if any edit is refused, nothing is returned and no
 * partial edit is observable.
 *
 * Keys match case-insensitively unless `options.caseSensitive` is set:
 * `Title` and `title` are the same key, and two existing keys that differ
 * only in case make an edit of either one `AmbiguousKey`.
 */
export function editYaml(
  source: Uint8Array,
  edits: readonly FieldEdit[],
  options: EditOptions = {},
): EditOutcome {
  if (!(source instanceof Uint8Array))
    throw new EditError('InvalidEdit', 'source must be a Uint8Array')
  if (!Array.isArray(edits)) throw new EditError('InvalidEdit', 'edits must be an array')
  // `Array.from`, not `map`, which skips the holes of a sparse array.
  const checked = Array.from(edits, (e: unknown, i) => toEdit(e, i))
  return edit(source, checked, { caseSensitive: options.caseSensitive === true })
}

/**
 * Reads one YAML document to its value, as the family's SPEC.md reads it:
 * the YAML 1.2 core schema; integers as `bigint`, floats as `number`; a
 * mapping as a `Map` in source order, with string keys; an empty document as
 * `null`. Bytes are decoded as UTF-8, and a leading BOM is skipped.
 *
 * Throws a {@link YamlLoadError} whose `kind` says why: `invalid_yaml`,
 * `duplicate_key`, `collection_key` (a sequence or mapping as a key),
 * `key_collision` (two keys of one mapping with the same text, such as `1`
 * and `'1'`), `multiple_documents`, or `invalid_utf8`.
 */
export function parseYaml(source: Uint8Array | string): YamlValue {
  let text: string
  // `yaml` misreads a document that starts with a BOM and a block sequence,
  // so a string's BOM is skipped here, as `TextDecoder` skips the bytes'.
  if (typeof source === 'string') text = source.startsWith('\ufeff') ? source.slice(1) : source
  else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(source)
    } catch {
      throw new YamlLoadError('invalid_utf8', 'the input is not valid UTF-8')
    }
  }
  return readDocument(text, false).value
}

// --- checking the edits ---------------------------------------------------------------

const TAGS = ['Set', 'Remove', 'Rename', 'SetPath', 'RemovePath', 'RenamePath'] as const

function invalidEdit(message: string): EditError {
  return new EditError('InvalidEdit', message)
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)

/** One caller edit in the editor's form, or `InvalidEdit`. */
function toEdit(raw: unknown, i: number): Edit {
  const keys = isRecord(raw) ? Object.keys(raw) : []
  const tag = keys[0]
  if (keys.length !== 1 || !(TAGS as readonly string[]).includes(tag as string)) {
    throw invalidEdit(`edits[${i}] must be an object with one of the tags ${TAGS.join(', ')}`)
  }
  const at = `edits[${i}].${tag}`
  const body = (raw as Record<string, unknown>)[tag as string]
  if (!isRecord(body)) throw invalidEdit(`${at} must be an object`)
  const text = (field: string): string => {
    const v = body[field]
    if (typeof v !== 'string') throw invalidEdit(`${at}.${field} must be a string`)
    if (hasLoneSurrogate(v)) throw invalidEdit(`${at}.${field} holds a lone surrogate`)
    return v
  }
  const value = (where: string): YamlValue => {
    if (!('value' in body)) throw invalidEdit(`${at}.value is required`)
    return toValue(body['value'], `${at}.value`, where, new Set())
  }
  const path = (): Segment[] => {
    const p = body['path']
    if (!Array.isArray(p)) throw invalidEdit(`${at}.path must be an array`)
    return Array.from(p, (seg: unknown, n) => {
      if (typeof seg === 'string') {
        if (hasLoneSurrogate(seg)) throw invalidEdit(`${at}.path[${n}] holds a lone surrogate`)
        return seg
      }
      if (typeof seg === 'number' && Number.isSafeInteger(seg) && seg >= 0) return seg
      throw invalidEdit(
        `${at}.path[${n}] must be a string or a non-negative integer, got ${shown(seg)}`,
      )
    })
  }
  switch (tag) {
    case 'Set': {
      const key = text('key')
      return { op: 'set', key, value: value(key) }
    }
    case 'Remove':
      return { op: 'remove', key: text('key') }
    case 'Rename':
      return { op: 'rename', from: text('from'), to: text('to') }
    case 'SetPath': {
      const p = path()
      return { op: 'setPath', path: p, value: value(pathLabel(p)) }
    }
    case 'RemovePath':
      return { op: 'removePath', path: path() }
    default:
      return { op: 'renamePath', path: path(), to: text('to') }
  }
}

/** A refused path segment, for the message. `String` can throw on an object or a function. */
function shown(v: unknown): string {
  if (typeof v === 'function') return 'a function'
  return v !== null && typeof v === 'object' ? 'an object' : String(v)
}

function pathLabel(path: readonly Segment[]): string {
  return path
    .map((s) => (typeof s === 'number' ? `[${s}]` : `.${s}`))
    .join('')
    .replace(/^\./, '')
}

/**
 * How deeply a value's collections may nest: as deep as 0.4 took, and well
 * inside what the emitter and the re-read of the result handle.
 */
const MAX_VALUE_DEPTH = 124

/** A caller's value as a {@link YamlValue}: `where` names the edited key in messages. */
function toValue(v: unknown, at: string, where: string, open: Set<object>): YamlValue {
  switch (typeof v) {
    case 'boolean':
    case 'bigint':
      return v
    case 'string':
      if (hasLoneSurrogate(v)) throw invalidEdit(`${at} holds a lone surrogate`)
      return v
    case 'number':
      if (!Number.isFinite(v)) {
        throw new EditError(
          'UnrenderableValue',
          `key '${where}': ${v} is not a finite number and has no YAML rendering`,
        )
      }
      // Below 1e21 a whole number prints as digits, so it is the integer
      // those digits read as: `String(v)`, not its exact binary value, which
      // differs past 2^53 (`1152921504606847000` is 1152921504606846976).
      // `-0` stays a float, so it is written `-0` as `yaml` writes it.
      if (!Number.isInteger(v) || Math.abs(v) >= 1e21 || Object.is(v, -0)) return v
      return Number.isSafeInteger(v) ? BigInt(v) : BigInt(String(v))
    case 'object':
      break
    default:
      throw invalidEdit(`${at} is a ${typeof v}, which is not a value`)
  }
  if (v === null) return null
  if (!Array.isArray(v) && !(v instanceof Map)) {
    // A `Date`, a `Set` or a typed array has no entries of its own to write, or
    // only its indices: it would be written as `{}` or as a mapping of them.
    const kind = Object.prototype.toString.call(v).slice('[object '.length, -1)
    if (kind !== 'Object') throw invalidEdit(`${at} is a ${kind}, which is not a value`)
  }
  if (open.has(v)) throw invalidEdit(`${at} holds itself`)
  if (open.size >= MAX_VALUE_DEPTH)
    throw invalidEdit(`${at} nests more than ${MAX_VALUE_DEPTH} collections deep`)
  open.add(v)
  try {
    if (Array.isArray(v))
      return Array.from(v, (item: unknown, n) => toValue(item, `${at}[${n}]`, where, open))
    const out = new Map<string, YamlValue>()
    const entries: [unknown, unknown][] = v instanceof Map ? [...v] : Object.entries(v)
    for (const [k, item] of entries) {
      if (typeof k !== 'string') throw invalidEdit(`${at} has a key that is not a string`)
      if (hasLoneSurrogate(k)) throw invalidEdit(`${at} has a key with a lone surrogate`)
      out.set(k, toValue(item, `${at}.${k}`, where, open))
    }
    return out
  } finally {
    open.delete(v)
  }
}
