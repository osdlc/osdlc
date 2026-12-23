import { isDesktopRuntime } from '../utils/runtime'

/**
 * The frame's own context keys, set through the same `useContextKeys()`
 * a module uses.
 *
 *   activeModule      — the id of the module whose base route the URL is under,
 *                       unset when none is. Re-derived when the route OR the
 *                       registered modules change, because `activeModuleId`
 *                       reads both.
 *   inputFocus        — focus is in a text control (`isEditableTarget`).
 *   panelFocus.<id>   — focus is inside the element marked `data-panel-id="<id>"`.
 *   isDesktop         — the window is the desktop shell (`isDesktopRuntime`).
 *
 * Both focus keys follow `useFocusedElement()`. The keydown dispatcher reads
 * `inputFocus` from the event's own target instead of this key, so a chord
 * never races `focusin`; this key is for everything else that wants to react
 * to focus.
 */
export default defineNuxtPlugin(() => {
  const router = useRouter()
  const keys = useContextKeys()
  if (isDesktopRuntime()) keys.set('isDesktop', true)

  watchEffect(() => {
    keys.set('activeModule', activeModuleId(router.currentRoute.value.path))
  })

  let panelKey: string | undefined
  const setPanel = (id: string | undefined) => {
    const next = id === undefined ? undefined : `panelFocus.${id}`
    if (next === panelKey) return
    if (panelKey) keys.set(panelKey, undefined)
    panelKey = next
    if (next) keys.set(next, true)
  }

  // Not immediate: the keys are first set by a focus move.
  watch(
    useFocusedElement(),
    (target) => {
      keys.set('inputFocus', target !== null && isEditableTarget(target))
      const panel = target?.closest('[data-panel-id]')
      setPanel(panel?.getAttribute('data-panel-id') ?? undefined)
    },
    { flush: 'sync' },
  )
})
