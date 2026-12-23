/* oxlint-disable no-console -- the frame reports host contract violations on the console */
/**
 * THE desktop probe (`__TAURI_INTERNALS__`). Everything that asks "am I in the
 * desktop shell?" asks this, so none can drift onto its own heuristic. A leaf,
 * so reading it pulls in no registry.
 *
 * @experimental
 */
export function isDesktopRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/**
 * Close this window: the webview on desktop, `window.close()` in a browser.
 *
 * @experimental
 */
export async function closeThisWindow(): Promise<void> {
  if (isDesktopRuntime()) {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window')
      await getCurrentWindow().close()
      return
    } catch (error) {
      console.error('[window] close failed:', error)
    }
  }
  window.close()
}
