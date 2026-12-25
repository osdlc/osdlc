// Turns a zod object schema into flat field specs that ShellConfigNoteForm
// can render. Pure function: it never imports zod, it just walks the schema's
// `._def` structure (zod v3 typeName tags, with a fallback for zod v4's `type`
// tags). Anything it doesn't recognize degrades to a raw-JSON field.

import { schemaFormWords } from '@osdlc/ui/src/index.ts'

/**
 * One field of a settings form, as {@link zodToFields} reads it from a schema.
 *
 * @experimental
 */
export type FieldSpec = {
  key: string
  label: string
  /** `text` is a multi-line string; zodToFields never emits it, callers opt in. */
  kind: 'string' | 'text' | 'password' | 'number' | 'boolean' | 'enum' | 'string-list' | 'json'
  options?: string[]
  optional: boolean
  default?: unknown
  description?: string
}

// A string whose key names a credential renders masked. By key name, so a
// settings schema carries no extra metadata for it.
const SECRET_KEY = /(password|secret|token|api_?key)$/i

// Normalized type tag: 'ZodString' (v3 typeName) or v4's def.type 'string' → 'ZodString'.
function tagOf(t: any): string | undefined {
  const def = t?._def
  if (!def) return undefined
  if (typeof def.typeName === 'string') return def.typeName
  if (typeof def.type === 'string') return `Zod${def.type[0]!.toUpperCase()}${def.type.slice(1)}`
  return undefined
}

function descriptionOf(t: any): string | undefined {
  return t?._def?.description ?? t?.description ?? undefined
}

const PLAIN_KEY = /^[A-Za-z][A-Za-z0-9]*(?:[_-][A-Za-z0-9]+)*$/

/**
 * The keys of `shape` whose title would be the key's own words, such as 'Notify.os':
 * not a plain identifier word, and with no entry in `labels`. A settings section
 * lists none of them. Exported because the settings-section test uses it as its guard.
 *
 * @experimental
 */
export function unlabeledKeys(shape: any, labels: Readonly<Record<string, string>> = {}): string[] {
  return zodToFields(shape, labels)
    .map((f) => f.key)
    .filter((key) => !(key in labels) && !PLAIN_KEY.test(key))
}

/**
 * Turn a zod object schema, or its `.shape`, into form fields, one for each key
 * and in the same order. It reads zod 3 and zod 4 schemas.
 *
 * A string whose key ends in a word such as `password`, `token` or `apiKey`
 * becomes a `password` field. A type with no control of its own becomes a
 * `json` field. A key with a default counts as optional. The label comes from
 * `labels`, else from the words of the key.
 *
 * @experimental
 */
export function zodToFields(
  shape: any,
  labels: Readonly<Record<string, string>> = {},
): FieldSpec[] {
  // Accept a ZodObject schema or its plain `.shape` record.
  let record: Record<string, any>
  if (tagOf(shape) === 'ZodObject') {
    const s = shape._def.shape
    record = typeof s === 'function' ? s() : s
  } else {
    record = shape ?? {}
  }

  return Object.entries(record).map(([key, type]) => {
    let t: any = type
    let optional = false
    let def: unknown
    let description = descriptionOf(t)

    // Unwrap optional/default/effects wrappers (in any order). A field with a
    // default is not required input, so it counts as optional too.
    //
    // `ZodEffects` is what zod v3's `.refine()` / `.transform()` produce. It
    // wraps the real kind, so a refined string still renders as a text input
    // rather than falling through to a raw-JSON field. Zod v4 needs no case:
    // its `.refine()` appends to the schema's own `checks` and the type tag
    // stays `string`.
    for (
      let tag = tagOf(t);
      tag === 'ZodOptional' || tag === 'ZodDefault' || tag === 'ZodEffects';
      tag = tagOf(t)
    ) {
      if (tag === 'ZodEffects') {
        t = t._def.schema
        description ??= descriptionOf(t)
        continue
      }
      optional = true
      if (tag === 'ZodDefault') {
        const dv = t._def.defaultValue
        def = typeof dv === 'function' ? dv() : dv
      }
      t = t._def.innerType
      description ??= descriptionOf(t)
    }

    let kind: FieldSpec['kind']
    let options: string[] | undefined
    switch (tagOf(t)) {
      case 'ZodString':
        kind = SECRET_KEY.test(key) ? 'password' : 'string'
        break
      case 'ZodNumber':
        kind = 'number'
        break
      case 'ZodBoolean':
        kind = 'boolean'
        break
      case 'ZodEnum': {
        kind = 'enum'
        const d = t._def
        options = d.values ? [...d.values] : Object.values(d.entries ?? {}).map(String)
        break
      }
      case 'ZodArray': {
        // v3 keeps the element schema at _def.type; v4 at _def.element.
        const element = typeof t._def.typeName === 'string' ? t._def.type : t._def.element
        kind = tagOf(element) === 'ZodString' ? 'string-list' : 'json'
        break
      }
      default:
        kind = 'json'
    }

    // A key with no `labels` entry is labelled by its words; `unlabeledKeys` lists the keys that
    // need one.
    const spec: FieldSpec = { key, label: labels[key] ?? schemaFormWords(key), kind, optional }
    if (options) spec.options = options
    if (def !== undefined) spec.default = def
    if (description) spec.description = description
    return spec
  })
}
