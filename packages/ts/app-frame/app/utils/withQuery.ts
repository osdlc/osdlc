/**
 * Append query parameters to a route path.
 *
 * The separator is `&` when `path` already carries a query, else `?`; values
 * are encoded by `URLSearchParams`. Use this rather than a hand-rolled
 * separator, so every caller agrees. No params ⇒ the path unchanged.
 *
 * @experimental
 */
export function withQuery(path: string, params: Record<string, string>): string {
  const search = new URLSearchParams(params).toString()
  if (!search) return path
  return `${path}${path.includes('?') ? '&' : '?'}${search}`
}
