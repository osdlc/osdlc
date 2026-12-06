/**
 * Core-schema resolution of an untagged plain scalar (YAML 1.2, 10.3.2), for
 * the two places the editor needs it without a parse: whether a key token is
 * a string key, and whether the emitter has to quote a string. The reader
 * resolves through the `yaml` package, whose core schema reads the same.
 */
import { trim } from './text.ts'

/** Whether the plain scalar spelled `text` reads as anything but a string. */
export function plainIsNonString(text: string): boolean {
  switch (text) {
    case '':
    case '~':
    case 'null':
    case 'Null':
    case 'NULL':
    case 'true':
    case 'True':
    case 'TRUE':
    case 'false':
    case 'False':
    case 'FALSE':
      return true
  }
  return isInt(text) || isFloat(text)
}

/**
 * Whether the key token in `src` at `[start, end)` is a string key: a quoted
 * token always is, and a plain one when it does not read as another type.
 * `1:` and `true:` are kept but cannot be addressed by an edit.
 */
export function rangeIsStringKey(src: string, start: number, end: number): boolean {
  const raw = trim(src.slice(start, end))
  if (raw.startsWith("'") || raw.startsWith('"')) return true
  return !plainIsNonString(raw)
}

/** Signed decimal, and unsigned `0x` / `0o`, as the core schema reads them. */
function isInt(text: string): boolean {
  const unsigned = text.startsWith('-') || text.startsWith('+') ? text.slice(1) : text
  if (/^[0-9]+$/.test(unsigned)) return true
  return /^0x[0-9a-fA-F]+$/.test(text) || /^0o[0-7]+$/.test(text)
}

function isFloat(text: string): boolean {
  if (text === '.nan' || text === '.NaN' || text === '.NAN') return true
  const unsigned = text.startsWith('-') || text.startsWith('+') ? text.slice(1) : text
  if (unsigned === '.inf' || unsigned === '.Inf' || unsigned === '.INF') return true
  return looksLikeFloat(unsigned)
}

function looksLikeFloat(s: string): boolean {
  const e = s.search(/[eE]/)
  const mant = e < 0 ? s : s.slice(0, e)
  if (e >= 0) {
    const exp = s.slice(e + 1)
    const digits = exp.startsWith('-') || exp.startsWith('+') ? exp.slice(1) : exp
    if (!/^[0-9]+$/.test(digits)) return false
  }
  if (mant === '') return false
  if (mant.split('.').length - 1 > 1) return false
  return /[0-9]/.test(mant) && /^[0-9.]+$/.test(mant)
}
