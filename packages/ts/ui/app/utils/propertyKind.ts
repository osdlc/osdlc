/**
 * What kind of value a frontmatter property holds, and so which widget
 * `DsPropertyEditor` edits it with.
 *
 * The one home for kind inference. Notes (`inferKind`), markdown-ui
 * (`mdInferKind`) and Polish (`polishValueKindOf`) each carry a copy today;
 * T-GVT6 moves them here. It sits in `@osdlc/ui` because the editor
 * that picks a widget by kind lives here, and markdown-ui, Notes and Polish
 * all depend on this package, never the other way round.
 *
 * `yaml` covers what no single-line widget can hold: a mapping, a list
 * holding mappings, a multi-line string, or a value this file does not
 * recognise. It is edited as YAML text, never shown in a form control that
 * could flatten it.
 */
export type DsPropertyKind = 'text' | 'number' | 'checkbox' | 'date' | 'datetime' | 'list' | 'yaml'

/** `2026-09-22`, a day with no time. */
export const PROPERTY_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** `2026-09-22T09:30`, `2026-09-22 09:30:00Z`, `2026-09-22T09:30:00+02:00`. */
export const PROPERTY_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/

/** Plain decimal text such as `3`, `-4.5`, `.5` or `1e3`. Not `0x10`, `Infinity` or an empty string. */
export const PROPERTY_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/

const isScalar = (v: unknown) =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'

/** The kind a parsed YAML value reads as. A missing value reads as text. */
export function inferPropertyKind(value: unknown): DsPropertyKind {
  if (value === null || value === undefined) return 'text'
  if (typeof value === 'boolean') return 'checkbox'
  if (typeof value === 'number') return 'number'
  if (value instanceof Date) {
    return value.getUTCHours() || value.getUTCMinutes() || value.getUTCSeconds()
      ? 'datetime'
      : 'date'
  }
  if (Array.isArray(value)) return value.every(isScalar) ? 'list' : 'yaml'
  if (typeof value === 'string') {
    if (value.includes('\n')) return 'yaml'
    if (PROPERTY_DATE_RE.test(value)) return 'date'
    if (PROPERTY_DATETIME_RE.test(value)) return 'datetime'
    return 'text'
  }
  return 'yaml'
}

/**
 * The kind typed text reads as when a property is added with no kind
 * chosen: `3` is a number, `true` a checkbox, `a, b` a list.
 */
export function inferPropertyKindFromText(text: string): DsPropertyKind {
  const t = text.trim()
  if (t.includes('\n')) return 'yaml'
  if (t === 'true' || t === 'false') return 'checkbox'
  if (PROPERTY_NUMBER_RE.test(t)) return 'number'
  if (PROPERTY_DATE_RE.test(t)) return 'date'
  if (PROPERTY_DATETIME_RE.test(t)) return 'datetime'
  if (t.includes(',')) return 'list'
  return 'text'
}

/** How each kind is named in the editor. */
export const PROPERTY_KIND_LABEL: Record<DsPropertyKind, string> = {
  text: 'Text',
  number: 'Number',
  checkbox: 'Checkbox',
  date: 'Date',
  datetime: 'Date and time',
  list: 'List',
  yaml: 'YAML',
}

/** Each kind's icon, shown beside the key so a kind never rests on colour. */
export const PROPERTY_KIND_ICON: Record<DsPropertyKind, string> = {
  text: 'i-lucide-text',
  number: 'i-lucide-hash',
  checkbox: 'i-lucide-square-check',
  date: 'i-lucide-calendar',
  datetime: 'i-lucide-calendar-clock',
  list: 'i-lucide-list',
  yaml: 'i-lucide-braces',
}

/**
 * The 1-based line of the first `---` or `...` line in a frontmatter block,
 * or null. Either line ends the block, so text holding one would cut the
 * note's properties short.
 */
export function propertyFenceLine(text: string): number | null {
  const lines = text.split('\n')
  const i = lines.findIndex((l) => /^(---|\.\.\.)\s*$/.test(l))
  return i < 0 ? null : i + 1
}
