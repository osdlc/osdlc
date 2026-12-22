/* oxlint-disable no-console -- the frame reports host contract violations on the console */
import { isDesktopRuntime } from '../utils/runtime'

// Client-only boot plugin: wires the `@tauri-apps/plugin-deep-link` OS
// scheme handler into `useDeepLinks().resolve`. Structural template:
// `menu-bridge.client.ts` — early-return desktop guard via `isDesktopRuntime`,
// then a dynamic (not static top-level) import of the Tauri-specific package.
//
// No-ops entirely on web (there's no browser custom-scheme handler; the
// web equivalent is an ordinary router path).
//
// Only ONE listener is needed here: `onOpenUrl` covers both a normal
// already-running macOS open-url event AND (per the Rust single-instance
// plugin's own "deep-link" cargo feature) a second Windows/Linux launch's URL
// forwarded into this same plugin's pipeline before this callback runs. Unlike
// menu-bridge, there is no hand-rolled custom Tauri event to listen for.
//
// Two guards, because this plugin runs in every window on every page load:
//
//   1. Only the workbench handles links. `deep-link://new-url` is a broadcast,
//      so without this every open window (focused, settings, detached view)
//      would navigate on every new link, and a focused or surface window that
//      did would be bounced off the target by its own routing middleware. The
//      cost: a link that arrives while the workbench is closed is not handled.
//      Most products grant `deep-link:` to `main` only anyway.
//   2. `getCurrent()` is not "the URL that launched the app": the Rust side
//      replaces it on every open and never clears it, so it answers the LAST
//      link for the rest of the process. The last handled link is remembered in
//      the workbench's sessionStorage, which survives a reload of that webview
//      and starts empty in a new process, so a reload does not run that link
//      again.
const HANDLED_KEY = 'shell.deepLink.handled'

function remember(urls: string[]): void {
  try {
    sessionStorage.setItem(HANDLED_KEY, JSON.stringify(urls))
  } catch {
    // Storage unavailable: a reload may re-run the link, as it did before.
  }
}

function alreadyHandled(urls: string[]): boolean {
  try {
    return sessionStorage.getItem(HANDLED_KEY) === JSON.stringify(urls)
  } catch {
    return false
  }
}

export default defineNuxtPlugin(() => {
  const isTauri = isDesktopRuntime()
  if (!isTauri) return
  if (useShellWindow().value.mode !== 'workbench') return

  import('@tauri-apps/plugin-deep-link')
    .then(async ({ onOpenUrl, getCurrent }) => {
      const { resolve } = useDeepLinks()
      const handle = (urls: string[]): void => {
        remember(urls)
        for (const url of urls) {
          resolve(url)
        }
      }

      // Cold-start URL (if the app was launched via a deep link), unless this
      // webview already handled it before a reload.
      const current = await getCurrent()
      if (current && !alreadyHandled(current)) handle(current)

      // Every later open (already-running instance receiving a new URL).
      await onOpenUrl(handle)
    })
    .catch((error: unknown) => {
      console.error('[deep-link] subscription failed:', error)
    })
})
