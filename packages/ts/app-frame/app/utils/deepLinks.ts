/**
 * Pure deep-link matching primitives, with no Nuxt/Vue imports so they are
 * unit-tested without a Nuxt context. The Nuxt-bound registry
 * (`useDeepLinks.ts`) wires these into `navigateTo`/imperative handlers.
 */

/**
 * Params captured from a matched deep-link pattern.
 *
 * @experimental
 */
export type DeepLinkParams = Record<string, string>

const WEB_PREFIX = '/deeplink/'

/**
 * Strips a leading custom scheme OR a leading `/deeplink/` web-path prefix
 * (exactly one of the two will typically be present; an already-stripped bare
 * path passes through unchanged), then drops any `?query`/`#hash` suffix, then
 * trims leading/trailing slashes.
 *
 * The scheme is host-supplied (no hardcode): the Nuxt-bound caller
 * (`useDeepLinks.ts`) reads it from config (e.g. `myapp://`) and threads
 * it in. An empty/absent `scheme` means "no custom scheme" — only the web
 * prefix is stripped (the neutral frame default).
 *
 * @experimental
 */
export function stripDeepLinkPrefix(url: string, scheme = ''): string {
  let path = url
  if (scheme && path.startsWith(scheme)) {
    path = path.slice(scheme.length)
  } else if (path.startsWith(WEB_PREFIX)) {
    path = path.slice(WEB_PREFIX.length)
  }
  path = path.split('#')[0]!.split('?')[0]!
  return path.replace(/^\/+/, '').replace(/\/+$/, '')
}

/**
 * Matches a pattern (e.g. `'notes/note/:path'`) against a stripped path.
 * Segment counts must match exactly; there is no wildcard-depth matching. A
 * pattern segment starting with `:` captures the corresponding path segment
 * (URI-decoded) under its name-minus-colon; a literal segment must match
 * exactly. Returns `null` on any mismatch, otherwise the captured params
 * (possibly empty).
 *
 * Total over its inputs, including malformed ones. A captured segment carrying
 * a bare `%` (or any other broken escape) makes `decodeURIComponent` throw, and
 * the OS hands us whatever the link said — so an undecodable segment is treated
 * as a non-match rather than allowed to abort `useDeepLinks.resolve`'s walk over
 * every other registered pattern.
 *
 * @experimental
 */
export function matchDeepLinkPattern(pattern: string, path: string): DeepLinkParams | null {
  const patternSegments = pattern.replace(/^\/+/, '').replace(/\/+$/, '').split('/')
  const pathSegments = path.replace(/^\/+/, '').replace(/\/+$/, '').split('/')

  if (patternSegments.length !== pathSegments.length) return null

  const params: DeepLinkParams = {}
  for (let i = 0; i < patternSegments.length; i++) {
    const patternSegment = patternSegments[i]!
    const pathSegment = pathSegments[i]!
    if (patternSegment.startsWith(':')) {
      let decoded: string
      try {
        decoded = decodeURIComponent(pathSegment)
      } catch {
        return null
      }
      params[patternSegment.slice(1)] = decoded
    } else if (patternSegment !== pathSegment) {
      return null
    }
  }
  return params
}

/**
 * Fills every `:name` token in `to` (e.g. `'/apps/notes?path=:path'`) with
 * the matching param, URI-encoded. A token with no matching param is left
 * as-is (an authoring bug in the decl, not something to throw over at
 * runtime).
 *
 * @experimental
 */
export function fillDeepLinkTemplate(to: string, params: DeepLinkParams): string {
  return to.replace(/:([a-zA-Z0-9_]+)/g, (match, name: string) => {
    const value = params[name]
    return value === undefined ? match : encodeURIComponent(value)
  })
}
