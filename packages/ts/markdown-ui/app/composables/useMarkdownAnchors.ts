/**
 * The surface's anchors window, feeding every overlay by prop.
 *
 * The engine's `useMarkdownEditor` already owns the one `anchorsListener`
 * (create-time, eagerly seeded, null on unmount); this mirrors its ref and
 * closes the gap it leaves. That listener fires only on doc, selection, or
 * viewport changes (or when the parse reaches the cursor's line), while the
 * rects are viewport-relative and the overlays are `position: fixed` — a
 * page-level scroll, a window resize, or a small in-scroller scroll would
 * leave an overlay pinned where its anchor WAS.
 * So `window` `scroll` (capture, so every scroller's counts) and `resize`
 * re-read the rects while a view exists.
 *
 * The re-read is coalesced through one animation frame (a scroll fires many
 * events per frame; each `readAnchors` walks the tree and forces CodeMirror
 * measures) and skipped while the current anchors carry no selection, link,
 * or table: no overlay is showing, and a scroll cannot make one appear —
 * only an update the engine listener already fires on can.
 */

import type { EditorView } from '@codemirror/view'
import { readAnchors, type EditorAnchors } from '@osdlc/markdown-editor'
import { shallowRef, watch, type ShallowRef } from 'vue'

/**
 * The selection, link and table at the cursor, with screen rects that stay
 * right while the page scrolls or resizes. Use it to place an overlay of your
 * own over an editor you mount with `useMarkdownEditor`; `MdSurface` already
 * does this for its own menus. Pass that composable's `view` and `anchors`. The
 * result is `null` while no editor is mounted. Call it in `setup`, because its
 * window listeners are removed with the component.
 *
 * The rects are read again on scroll and resize only while there is a
 * selection, a link or a table. Do not place an overlay by `rects.cursor` or
 * `rects.block` alone.
 *
 * @experimental
 */
export function useMarkdownAnchors(
  view: ShallowRef<EditorView | null>,
  engineAnchors: ShallowRef<EditorAnchors | null>,
): ShallowRef<EditorAnchors | null> {
  const anchors = shallowRef<EditorAnchors | null>(engineAnchors.value)

  watch(engineAnchors, (next) => {
    anchors.value = next
  })

  let frame: number | null = null

  function cancel(): void {
    if (frame != null) cancelAnimationFrame(frame)
    frame = null
  }

  function refresh(): void {
    const current = anchors.value
    if (!current || (!current.selection && !current.link && !current.table)) return
    if (frame != null) return
    frame = requestAnimationFrame(() => {
      frame = null
      if (view.value) anchors.value = readAnchors(view.value)
    })
  }

  watch(
    view,
    (current, _previous, onCleanup) => {
      if (!current || typeof window === 'undefined') return
      window.addEventListener('scroll', refresh, { capture: true, passive: true })
      window.addEventListener('resize', refresh)
      onCleanup(() => {
        cancel()
        window.removeEventListener('scroll', refresh, { capture: true })
        window.removeEventListener('resize', refresh)
      })
    },
    { immediate: true },
  )

  return anchors
}
