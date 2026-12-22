/**
 * The draft `DsPropertyInput` edits, and the value a save sends.
 *
 * A draft keeps what the person typed: number text stays text until the save
 * parses it. A `yaml` value travels as its YAML source both ways, because
 * this package has no YAML parser and the host already has one.
 *
 * @experimental
 */
import { PROPERTY_NUMBER_RE, type DsPropertyKind } from './propertyKind'

/** The draft a widget of `kind` starts from. `source` is a YAML value's own text. */
export function propertyDraftOf(kind: DsPropertyKind, value: unknown, source?: string): unknown {
  switch (kind) {
    case 'checkbox':
      return value === true
    case 'list':
      return Array.isArray(value) ? value.map(String) : value == null ? [] : [String(value)]
    case 'date':
      // A date field holds the day only, so a date and time keeps its day.
      return value instanceof Date
        ? value.toISOString().slice(0, 10)
        : String(value ?? '').slice(0, 10)
    case 'datetime':
      return value instanceof Date ? value.toISOString() : String(value ?? '')
    case 'yaml':
      return source ?? (value == null ? '' : JSON.stringify(value, null, 2))
    default:
      return value == null ? '' : String(value)
  }
}

export type PropertySaveValue = { ok: true; value: unknown } | { ok: false; error: string }

/** The value a draft saves as, or why it cannot. */
export function propertyValueOf(kind: DsPropertyKind, draft: unknown): PropertySaveValue {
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
    case 'list':
      return { ok: true, value: Array.isArray(draft) ? draft : [] }
    default:
      return { ok: true, value: String(draft ?? '') }
  }
}
