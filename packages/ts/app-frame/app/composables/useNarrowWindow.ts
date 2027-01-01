import { onScopeDispose, readonly, ref, type Ref } from 'vue'

/**
 * The window width, in CSS pixels, from which the side panes sit beside the
 * page. Below it they are drawers over the page. An upright 11-inch
 * iPad and an iPad shared by two apps are below it, an iPad on its side is not.
 *
 * @experimental
 */
export const NARROW_WINDOW_WIDTH = 900

/**
 * Whether the window is narrower than {@link NARROW_WINDOW_WIDTH} now.
 *
 * @experimental
 */
export function useNarrowWindow(): Readonly<Ref<boolean>> {
  const narrow = ref(false)
  if (typeof window === 'undefined' || !window.matchMedia) return readonly(narrow)
  // `not (min-width)` rather than a `max-width`, which would leave a gap for
  // the fractional widths a zoomed browser reports.
  const query = window.matchMedia(`not all and (min-width: ${NARROW_WINDOW_WIDTH}px)`)
  const update = () => (narrow.value = query.matches)
  update()
  query.addEventListener('change', update)
  onScopeDispose(() => query.removeEventListener('change', update))
  return readonly(narrow)
}
