/**
 * Frontmatter helpers for `MdFrontmatterPanel`.
 *
 * `mdInferKind` duplicates `@osdlc/ui`'s `inferPropertyKind`
 * (`propertyKind.ts`). It is kept here so the layer's frontmatter helpers
 * stay usable without the ui package's property modules.
 */
import { isMap, isScalar, parseDocument } from 'yaml'

/**
 * What kind of value a frontmatter property holds.
 *
 * Inferred from the value, never declared: a content note has no schema.
 * `json` is the honest fallback for a nested mapping or a mixed list —
 * shown, not summarized away.
 *
 * @experimental
 */
export type MdPropertyKind = 'text' | 'number' | 'checkbox' | 'date' | 'list' | 'json'

/** `2026-08-02`, with or without a time — Obsidian's own date property shape. */
const MD_DATE_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/

/**
 * The kind of a parsed frontmatter value, for choosing how to show it. A list is
 * `list` only when every item is a string; an empty list is `list` too. A date
 * is a string such as `2026-08-02`, with or without a time. `null` and
 * `undefined` are `text`.
 *
 * @experimental
 */
export function mdInferKind(value: unknown): MdPropertyKind {
  if (typeof value === 'boolean') return 'checkbox'
  if (typeof value === 'number') return 'number'
  if (Array.isArray(value)) {
    return value.every((item) => typeof item === 'string') ? 'list' : 'json'
  }
  if (value === null || value === undefined) return 'text'
  if (typeof value === 'object') return 'json'
  if (typeof value === 'string' && MD_DATE_RE.test(value)) return 'date'
  return 'text'
}

/**
 * A date value split into the day an `<input type="date">` can hold and
 * whatever followed it (`MD_DATE_RE` deliberately admits a time). Holding the
 * suffix aside and reattaching it on commit is what keeps a host's date
 * editor lossless.
 *
 * @experimental
 */
export function mdDateParts(value: unknown): { day: string; suffix: string } {
  const raw = String(value ?? '')
  return { day: raw.slice(0, 10), suffix: raw.slice(10) }
}

/**
 * Parse raw frontmatter YAML (no `---` fences) into a plain mapping.
 * Malformed YAML or a non-mapping document yields `{}` — a display panel
 * degrades to empty rather than throwing (or rendering a half-parse) over
 * someone's note. `parseDocument` records errors instead of throwing, so the
 * error check does the real gating; the catch is belt for `toJS`.
 *
 * @experimental
 */
export function mdParseFrontmatter(yamlText: string): Record<string, unknown> {
  return parseMapping(yamlText).mapping
}

/**
 * `mdParseFrontmatter`'s mapping, plus the top-level keys in the document's
 * own order (empty when it degraded). One parse serves both.
 */
function parseMapping(yamlText: string): { mapping: Record<string, unknown>; order: string[] } {
  try {
    const doc = parseDocument(yamlText || '')
    if (doc.errors.length > 0) return { mapping: {}, order: [] }
    const parsed: unknown = doc.toJS() ?? {}
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { mapping: {}, order: [] }
    }
    const order: string[] = []
    if (isMap(doc.contents)) {
      for (const pair of doc.contents.items) {
        // Named as `toJS` names a scalar key: `null` becomes `''`, the rest
        // their string form.
        if (isScalar(pair.key)) {
          order.push(pair.key.value === null ? '' : String(pair.key.value))
        }
      }
    }
    return { mapping: parsed as Record<string, unknown>, order }
  } catch {
    return { mapping: {}, order: [] }
  }
}

/**
 * One frontmatter property, ready to display. {@link mdFrontmatterRows} returns
 * these, and the default slot of `MdFrontmatterPanel` receives them as `rows`.
 * `day` and `suffix` are the two parts that {@link mdDateParts} returns, for a
 * `date` row.
 *
 * @experimental
 */
export interface MdFrontmatterRow {
  key: string
  value: unknown
  kind: MdPropertyKind
  /** Only meaningful for a `date` row. */
  day: string
  suffix: string
}

/**
 * The parsed mapping as ordered display rows, one per top-level key, in the
 * YAML's own order. The order comes from the document, not the plain object:
 * a JS object lists integer-like keys (`2024`, `1`) first, ahead of every
 * string key. A key the document walk cannot name (a complex key) keeps the
 * object's order after the rest.
 *
 * @experimental
 */
export function mdFrontmatterRows(yamlText: string): MdFrontmatterRow[] {
  const { mapping, order } = parseMapping(yamlText)
  const keys = order.filter((key) => Object.hasOwn(mapping, key))
  for (const key of Object.keys(mapping)) if (!keys.includes(key)) keys.push(key)
  return keys.map((key) => {
    const value = mapping[key]
    return { key, value, kind: mdInferKind(value), ...mdDateParts(value) }
  })
}
