/* oxlint-disable no-console -- the frame reports host contract violations on the console */
// Opening a web link in the person's own browser, as a host capability.
//
// A browser build does it with `window.open`. A Tauri webview answers a
// new-window request with nothing, so there the link goes through the opener
// plugin's `openUrl`. The host app opts in: it initialises
// `tauri-plugin-opener` and grants `opener:allow-open-url` and
// `opener:allow-default-urls` (http, https, mailto, tel). Without the grant the
// call is refused and `openExternal` reports `false`.
//
// Split like `usePicker`: a pure core with injected deps, and a thin wrapper
// that supplies the real ones.

import { isDesktopRuntime } from '../utils/runtime'

/** Schemes a link may carry. Anything else is refused before it is opened. */
const SAFE = /^https?:\/\//i

/**
 * What {@link openExternalWithDeps} needs from its host: which runtime it is
 * in, and how each runtime opens a link.
 *
 * @experimental
 */
export interface ExternalLinkDeps {
  isTauri: boolean
  /** The opener plugin's `openUrl`. */
  openUrl: (url: string) => Promise<void>
  /** `window.open`; `false` when nothing opened (a blocked popup). */
  openWindow: (url: string) => boolean
}

/**
 * `false` means nothing opened: a refused scheme, a blocked popup, or a
 * denied opener. Warns to the console with the URL on that path, so a call
 * site that discards the returned promise still surfaces the failure.
 *
 * @experimental
 */
export async function openExternalWithDeps(url: string, deps: ExternalLinkDeps): Promise<boolean> {
  const opened = await tryOpen(url, deps)
  if (!opened) console.warn('Could not open external link:', url)
  return opened
}

async function tryOpen(url: string, deps: ExternalLinkDeps): Promise<boolean> {
  if (!SAFE.test(url)) return false
  if (!deps.isTauri) return deps.openWindow(url)
  try {
    await deps.openUrl(url)
    return true
  } catch {
    return false
  }
}

/**
 * Open an http(s) `url` in the system browser. Resolves `false` when nothing
 * opened. Pair it with a real `href` so the link can still be copied:
 * `<a :href="url" target="_blank" rel="noopener" @click.prevent="openExternal(url)">`.
 *
 * @experimental
 */
export function openExternal(url: string): Promise<boolean> {
  return openExternalWithDeps(url, {
    isTauri: isDesktopRuntime(),
    openUrl: async (target) => {
      const { openUrl } = await import('@tauri-apps/plugin-opener')
      await openUrl(target)
    },
    // Not the `noopener` feature: with it `window.open` always returns null,
    // so an open that worked would read as a failure.
    openWindow: (target) => {
      const opened = typeof window === 'undefined' ? null : window.open(target, '_blank')
      if (!opened) return false
      opened.opener = null
      return true
    },
  })
}
