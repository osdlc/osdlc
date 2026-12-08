/**
 * Reading parsed JSON: the helpers a host's reply parsers share. They import nothing, so a
 * module of builders and parsers (`hosts/orca-argv.ts`) loads them without the rest of the package.
 */

/** A plain object (not null, not an array). */
export function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/** `value[key]` when `value` is a plain object, else undefined. */
export function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined
}

/** `v` when it is a string, even empty; anything else is null (no coercion). */
export function strOrNull(v: unknown): string | null {
  return typeof v === 'string' ? v : null
}

/** A non-empty string, else null. */
export function nonEmptyString(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null
}

/** `JSON.parse(text)`, or null when it is not valid JSON. */
export function parseJsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** A value `JSON.stringify` writes as it is, for finite numbers (it writes `NaN` as `null`). */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }
