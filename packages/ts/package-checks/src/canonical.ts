/** `v` as JSON with every object's keys sorted, so equal values give equal text. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (typeof v !== 'object' || v === null) return JSON.stringify(v) ?? 'null'
  const table = v as Record<string, unknown>
  return `{${Object.keys(table)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(table[k])}`)
    .join(',')}}`
}
