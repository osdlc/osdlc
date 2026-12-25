/* oxlint-disable no-console -- the frame reports host contract violations on the console */
// The Nuxt-bound deep-link registry: pure matching/filling logic lives in
// `../utils/deepLinks.ts` (testable without Nuxt); this composable wires it
// into `navigateTo` and holds the registry itself.
//
// `entries` is a plain array, NOT wrapped in `reactive()` — nothing renders
// live off this registry (unlike `useContributions`' `commands`/`extensions`,
// which back reactive UI like the command palette and extension points).
import { fillDeepLinkTemplate, matchDeepLinkPattern, stripDeepLinkPrefix } from '../utils/deepLinks'
import type { DeepLinkParams } from '../utils/deepLinks'

type DeepLinkHandler = (params: DeepLinkParams) => void | Promise<void>

interface DeepLinkEntry {
  pattern: string
  to?: string
  handler?: DeepLinkHandler
}

const entries: DeepLinkEntry[] = []

/**
 * Registers a deep-link pattern. A `string` second argument is a route
 * template (declarative mode, fanned from `contributes.deepLinks`); a
 * `function` second argument is an imperative handler (escape hatch,
 * mirrors `registerSettings`'s component-vs-declarative split). Matching
 * is first-registered-wins — patterns aren't expected to overlap in
 * practice; this is an honest, simple tie-break, not a real
 * conflict-resolution policy.
 *
 * @experimental
 */
export function registerDeepLink(pattern: string, target: string | DeepLinkHandler): () => void {
  const entry: DeepLinkEntry =
    typeof target === 'string' ? { pattern, to: target } : { pattern, handler: target }
  entries.push(entry)
  // Removes by identity, so a later registration of the same pattern survives.
  return () => {
    const index = entries.indexOf(entry)
    if (index !== -1) entries.splice(index, 1)
  }
}

async function resolve(url: string): Promise<void> {
  // Scheme is host-supplied config, not a frame hardcode. A host sets
  // `appConfig.deepLink.scheme` (e.g. `myapp://`); absent = neutral
  // (only the `/deeplink/` web prefix is stripped).
  const appConfig = useAppConfig() as { deepLink?: { scheme?: string } }
  const scheme = appConfig.deepLink?.scheme ?? ''
  const path = stripDeepLinkPrefix(url, scheme)
  for (const entry of entries) {
    const params = matchDeepLinkPattern(entry.pattern, path)
    if (!params) continue
    if (entry.handler) {
      await entry.handler(params)
    } else if (entry.to) {
      await navigateTo(fillDeepLinkTemplate(entry.to, params))
    }
    return
  }
  console.debug(`[deep-links] no pattern matched: ${url}`)
}

/**
 * The deep-link registry. `registerDeepLink` adds a pattern, and `resolve(url)`
 * follows a link: the first registered pattern that matches opens its route or
 * runs its handler. A link that matches no pattern is logged at debug level and
 * goes nowhere.
 *
 * @experimental
 */
export function useDeepLinks() {
  return { registerDeepLink, resolve }
}
