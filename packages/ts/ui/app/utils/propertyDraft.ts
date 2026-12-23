/**
 * The draft `DsPropertyInput` edits, and the value a save sends.
 *
 * A draft keeps what the person typed: number text stays text until the save
 * parses it. A `yaml` value travels as its YAML source both ways, because
 * this package has no YAML parser and the host already has one.
 *
 * @experimental
 */
import {
  inferPropertyKind,
  PROPERTY_DATE_RE,
  PROPERTY_NUMBER_RE,
  type DsPropertyKind,
} from './propertyKind'

/** A value as one line of text. A mapping, or a list holding one, is JSON. */
function textOf(value: unknown): string {
  if (value instanceof Date) {
    const iso = value.toISOString()
    return inferPropertyKind(value) === 'date' ? iso.slice(0, 10) : iso
  }
  if (typeof value !== 'object' || value === null) return String(value)
  return inferPropertyKind(value) === 'yaml' ? JSON.stringify(value) : String(value)
}

/** The list a value reads as: its own items, itself alone, or none for a missing value. */
const itemsOf = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : value == null ? [] : [value]

/** The draft a widget of `kind` starts from. `source` is a YAML value's own text. */
export function propertyDraftOf(kind: DsPropertyKind, value: unknown, source?: string): unknown {
  switch (kind) {
    case 'checkbox':
      return value === true
    case 'list':
      return itemsOf(value).map(textOf)
    case 'date': {
      // A date field holds the day only, so a date and time keeps its day. Text that is no date
      // leaves it empty.
      const day = (value instanceof Date ? value.toISOString() : String(value ?? '')).slice(0, 10)
      return PROPERTY_DATE_RE.test(day) ? day : ''
    }
    case 'datetime':
      return value instanceof Date ? value.toISOString() : typeof value === 'string' ? value : ''
    case 'yaml':
      return source ?? (value == null ? '' : JSON.stringify(value, null, 2))
    default:
      return value == null ? '' : textOf(value)
  }
}

export type PropertySaveValue = { ok: true; value: unknown } | { ok: false; error: string }

/**
 * The value a draft saves as, or why it cannot. A list's pill that reads as an item of `original`,
 * the value the draft started from, saves as that item, so `[2024]` does not become `['2024']`.
 */
export function propertyValueOf(
  kind: DsPropertyKind,
  draft: unknown,
  original?: unknown,
): PropertySaveValue {
  switch (kind) {
    case 'number': {
      const t = String(draft ?? '').trim()
      // `1e999` passes the pattern but overflows to Infinity.
      const value = PROPERTY_NUMBER_RE.test(t) ? Number(t) : NaN
      if (!Number.isFinite(value))
        return { ok: false, error: `${t || 'An empty value'} is not a number.` }
      return { ok: true, value }
    }
    case 'checkbox':
      return { ok: true, value: draft === true }
    case 'list': {
      const left = [...itemsOf(original)]
      const value = (Array.isArray(draft) ? draft : []).map((pill) => {
        const at = left.findIndex((item) => textOf(item) === pill)
        return at < 0 ? pill : left.splice(at, 1)[0]
      })
      return { ok: true, value }
    }
    default:
      return { ok: true, value: String(draft ?? '') }
  }
}
