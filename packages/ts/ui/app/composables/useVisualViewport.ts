/** @experimental */
import { onScopeDispose, reactive, watch } from 'vue'

/**
 * The on-screen part of the page, from window.visualViewport: its `height`, and `lift`, how much of
 * the page's foot is covered. iOS lays the keyboard and Safari's toolbar over the page, so an element
 * pinned at bottom: 0 must be offset by `lift`. On Android `lift` stays 0 when the host's viewport meta
 * sets `interactive-widget=resizes-content`. While pinch-zoomed, `height` is window.innerHeight and
 * `lift` is 0: zoom alone shrinks the visual viewport.
 *
 * @param active - Listens only while this is true, so nothing hidden re-renders as toolbars move.
 */
export function useVisualViewport(active: () => boolean) {
  const view = reactive({ height: 0, lift: 0 })
  if (import.meta.server) return view
  // Every supported browser has visualViewport; a test DOM may not.
  const found = window.visualViewport
  if (!found) return view
  const vv: VisualViewport = found
  function measure() {
    // Whole pixels, so sub-pixel changes during a scroll or pinch cause no render.
    const zoomed = Math.abs(vv.scale - 1) >= 0.01
    view.height = Math.round(zoomed ? window.innerHeight : vv.height)
    view.lift = zoomed ? 0 : Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))
  }
  function listen(on: boolean) {
    if (on) {
      vv.addEventListener('resize', measure)
      vv.addEventListener('scroll', measure)
      window.addEventListener('resize', measure)
      measure()
    } else {
      vv.removeEventListener('resize', measure)
      vv.removeEventListener('scroll', measure)
      window.removeEventListener('resize', measure)
    }
  }
  watch(active, listen, { immediate: true })
  onScopeDispose(() => listen(false))
  return view
}
