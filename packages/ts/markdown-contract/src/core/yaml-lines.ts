/**
 * Writes plain data as block YAML, for `Contract.scaffold`. It is written by hand because the
 * Rust crate has to give the same bytes, and the two YAML libraries quote and wrap differently.
 */

/** Text YAML reads as a string without quotes: words that start with a letter. */
const PLAIN = /^[A-Za-z][A-Za-z0-9_/-]*(?: [A-Za-z0-9_/-]+)*$/

/** Words that YAML 1.1 or 1.2 reads as something other than a string. */
const RESERVED = /^(?:true|false|null|yes|no|on|off|y|n)$/i

/** Characters JSON leaves as they are and a YAML reader may refuse or fold. */
// eslint-disable-next-line no-control-regex
const UNPRINTABLE = /[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g

/** `value` as YAML lines. An empty object or list is one line. */
export function yamlLines(value: unknown): string[] {
  if (Array.isArray(value)) {
    if (value.length === 0) return ['[]']
    return value.flatMap((item) =>
      yamlLines(item).map((line, i) => (i === 0 ? `- ${line}` : `  ${line}`)),
    )
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value)
    if (entries.length === 0) return ['{}']
    return entries.flatMap(([key, item]) => {
      const lines = yamlLines(item)
      const nested = typeof item === 'object' && item !== null && Object.keys(item).length > 0
      return nested
        ? [`${yamlString(key)}:`, ...lines.map((line) => `  ${line}`)]
        : [`${yamlString(key)}: ${lines[0]}`]
    })
  }
  return [yamlScalar(value)]
}

function yamlScalar(value: unknown): string {
  if (typeof value === 'string') return yamlString(value)
  if (value === Infinity) return '.inf'
  if (value === -Infinity) return '-.inf'
  if (Number.isNaN(value)) return '.nan'
  return String(value ?? null)
}

/** A string, in double quotes unless it is plain words. */
function yamlString(text: string): string {
  if (PLAIN.test(text) && !RESERVED.test(text)) return text
  return JSON.stringify(text).replace(
    UNPRINTABLE,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}
