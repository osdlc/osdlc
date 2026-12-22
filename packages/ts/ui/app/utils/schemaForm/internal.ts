// What `DsSchemaForm`'s own components and `schemaForm.ts` share and no host reads. It may change
// with the components, so no export and no Nuxt auto-import reaches it (docs/guide/schema-form.md,
// "Public surface").
import type { DsSchema } from '../schemaForm'

/**
 * Every keyword the form reads. A schema that holds any other is a `json` node; one beside a
 * `$ref` is read past.
 */
export const SCHEMA_FORM_KEYWORDS: readonly string[] = [
  // The node's kind and its children.
  'type',
  'properties',
  'required',
  'additionalProperties',
  'patternProperties',
  'items',
  'enum',
  'const',
  'anyOf',
  '$ref',
  'definitions',
  '$defs',
  // Shown: the label, the help, a hint, and the `format` a host's field is matched by.
  'title',
  'description',
  'default',
  'format',
  // Read past: the form checks no value.
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minLength',
  'maxLength',
  'pattern',
  'minItems',
  'maxItems',
  'uniqueItems',
  '$schema',
  '$id',
  '$comment',
]

/** One escaped segment of a pointer, `~1` read as `/` and `~0` as `~`. */
export const schemaFormUnescape = (segment: string) =>
  segment.replaceAll('~1', '/').replaceAll('~0', '~')

/**
 * The name of the definition a schema's own `$ref` names, such as `Timestamp`, or undefined: for no
 * `$ref`, one that names no definition, or one whose `%` escapes do not decode.
 */
export function schemaFormDefinition(schema: DsSchema): string | undefined {
  const ref = schema.$ref
  if (typeof ref !== 'string') return undefined
  const match = /^#\/(?:definitions|\$defs)\/([^/]+)$/.exec(ref)
  if (!match) return undefined
  try {
    return schemaFormUnescape(decodeURIComponent(match[1]!))
  } catch {
    return undefined
  }
}

/**
 * A node's memory path: where the form keeps what a node remembers (a union's branches, a list's
 * or a map's row ids), so it outlives the node when it is drawn again, as when a union's variant
 * is picked again. It is the node's pointer with each list or map row named by its row id, so the
 * memory moves with the row, and with each union's branch named by its index, so two branches that
 * share a key do not share what is below it. Neither name can be an escaped key: `~` is only ever
 * followed by `0` or `1` there.
 */
export function schemaFormMemoryRow(memoryPath: string, rowId: number): string {
  return `${memoryPath}/~r${rowId}`
}

/** The memory path of a union's branch: `schemaFormMemoryRow` says why. */
export function schemaFormMemoryBranch(memoryPath: string, variant: number): string {
  return `${memoryPath}/~b${variant}`
}
