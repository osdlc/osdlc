import { onMounted, onUnmounted } from 'vue'

/**
 * Poll `fn` on an interval while the page is visible: fires immediately on
 * mount, pauses when the tab/window is hidden, resumes (with an immediate
 * tick) when it becomes visible again. Call from component setup.
 *
 * @experimental
 */
export function useVisiblePoll(fn: () => void | Promise<void>, intervalMs: number) {
  let timer: ReturnType<typeof setInterval> | null = null

  function start() {
    if (!timer) timer = setInterval(() => void fn(), intervalMs)
  }
  function stop() {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }
  function onVisibility() {
    if (document.hidden) {
      stop()
    } else {
      void fn()
      start()
    }
  }

  onMounted(() => {
    void fn()
    if (!document.hidden) start()
    document.addEventListener('visibilitychange', onVisibility)
  })
  onUnmounted(() => {
    stop()
    document.removeEventListener('visibilitychange', onVisibility)
  })
}
