/**
 * Route-path comparison that survives the trailing slash the BUILT app has and
 * the dev server does not.
 *
 * Nuxt prerenders each route to `<route>/index.html`, and the static server
 * that fronts `.output/public` redirects `/settings` → `/settings/`. So in the
 * shipped SPA `route.path` is `'/settings/'` while every `to` in the code is
 * `'/settings'`, and a bare `route.path === to` is false for the whole life of
 * the app — silently, because nothing throws: the destination still works, the
 * active state just never lights up.
 *
 * Normalising here rather than at each call site keeps the rule in one place:
 * a path equals another when they differ only by a trailing slash. The root is
 * left alone — `'/'` must not normalise to `''`.
 *
 * @experimental
 */
export function normalizeRoutePath(path: string | undefined | null): string {
  if (!path) return ''
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path
}

/**
 * Whether two route paths name the same route, ignoring a trailing slash.
 *
 * @experimental
 */
export function samePath(a: string | undefined | null, b: string | undefined | null): boolean {
  return normalizeRoutePath(a) === normalizeRoutePath(b)
}

/**
 * The Activity (Jobs) experience's page.
 *
 * @experimental
 */
export const JOBS_ROUTE = '/apps/jobs'

/**
 * The Settings page. The title bar's settings button and the layout control both open it.
 *
 * @experimental
 */
export const SETTINGS_ROUTE = '/settings'
