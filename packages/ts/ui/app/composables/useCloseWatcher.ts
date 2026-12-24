/** @experimental */
import { onScopeDispose, watch } from 'vue'

/** The CloseWatcher API, not yet in every TypeScript DOM lib. */
type CloseWatcherLike = {
  onclose: (() => void) | null
  oncancel: ((e: Event) => void) | null
  destroy(): void
}
type CloseWatcherCtor = new () => CloseWatcherLike

/**
 * Close a dialog, sheet or menu on Android's back button or gesture, instead of the back press leaving the page
 * or installed app. Touch screens only: on a desktop the CloseWatcher API's trigger is Esc, which
 * stays each overlay's own choice. Does nothing where the browser lacks the API.
 *
 * While a watcher is active the browser also sends Escape to it, after the key's own handlers. An
 * overlay that also closes on the key must leave an Escape to the watcher while the returned function
 * says one is active: once the key has closed the overlay, the browser sends the same Escape to the
 * overlay under it. The key's handler must not prevent its default action, or the browser never sends
 * the close.
 *
 * @param isOpen - The watcher exists only while this is true, so a closed overlay never swallows a
 *   back press. Overlays opened one over another close newest first.
 * @param close - Called on a back press. It should close the overlay: one its host keeps open has no
 *   watcher until it opens again. A new one would take the back press from whatever `close` opened.
 * @param canClose - Asked on each back press and on close; false keeps the overlay open.
 * @param refused - Called when `canClose` said no, so the overlay can ask the person (a dirty form
 *   asking to discard) and then close itself.
 * @returns Whether a watcher is active now.
 */
export function useCloseWatcher(
  isOpen: () => boolean,
  close: () => void,
  canClose: () => boolean = () => true,
  refused?: () => void,
): () => boolean {
  const inactive = () => false
  if (import.meta.server) return inactive
  const CloseWatcher = (globalThis as { CloseWatcher?: CloseWatcherCtor }).CloseWatcher
  if (!CloseWatcher) return inactive
  let watcher: CloseWatcherLike | undefined
  // destroy() fires no close event, so stopping never calls `close`.
  const stop = () => {
    watcher?.destroy()
    watcher = undefined
  }
  // `canClose` is asked on cancel, which the browser lets the page refuse only after a recent user
  // action. Back presses in a row use that up; then cancel cannot be refused, so it is asked on
  // close, and a refusal makes a new watcher.
  const arm = () => {
    let confirmed = false
    watcher = new CloseWatcher()
    // Block bodies: an on-handler that returns false cancels the event, as preventDefault does.
    watcher.oncancel = (e) => {
      if (!e.cancelable) return
      if (canClose()) confirmed = true
      else {
        e.preventDefault()
        refused?.()
      }
    }
    watcher.onclose = () => {
      watcher = undefined
      if (confirmed || canClose()) close()
      else {
        arm()
        refused?.()
      }
    }
  }
  watch(
    isOpen,
    (open) => {
      if (!open) return stop()
      // Checked per opening: a 2-in-1 changes its primary pointer as it docks.
      if (!window.matchMedia('(pointer: coarse)').matches) return
      arm()
    },
    // sync: the watcher is made while the opening tap's user activation is fresh, as the API asks.
    { immediate: true, flush: 'sync' },
  )
  onScopeDispose(stop)
  return () => watcher !== undefined
}
