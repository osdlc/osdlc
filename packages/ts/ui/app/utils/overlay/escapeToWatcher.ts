/**
 * Leaves an Escape to an active close watcher, for a dialog whose modal also closes on the key. The
 * browser sends the watcher the same Escape after the key's own handlers, so a dialog that had closed
 * on the key would leave it to the overlay underneath (see `useCloseWatcher`).
 *
 * In a subdirectory with no `index.ts` so Nuxt does not auto-import it, as `toastPress.ts` says.
 */
import { nextTick } from 'vue'

export function escapeToWatcher(watcherActive: () => boolean) {
  let marked = false
  return {
    /**
     * For a modal's `content.onEscapeKeyDown`. It must not prevent the key's default action, or the
     * browser never sends the close.
     */
    onEscapeKeyDown(): void {
      marked = watcherActive()
      // The modal reports the dismissal in the same call, so a mark left over is stale.
      if (marked) void nextTick(() => (marked = false))
    },
    /** For the modal's dismissal: true when it is the Escape the watcher answers, so drop it. */
    leaveToWatcher(): boolean {
      const drop = marked
      marked = false
      return drop
    },
  }
}
