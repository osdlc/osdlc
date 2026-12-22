/**
 * useAnchoredPosition — viewport placement for a `position: fixed` element
 * anchored to a point (a cursor) or a rect (a text selection, an element).
 *
 * Use for anything that floats free of the DOM it belongs to: a context
 * menu at the cursor, a bubble menu over a selection, a hover preview beside
 * a link. Do NOT use for a dropdown attached to a trigger element — compose
 * `DsMenu` inside a `UPopover`/`UDropdownMenu`, which own that anchoring.
 *
 * ## Why clamp
 *
 * A `fixed` box drawn past the viewport edge is not clipped. It is drawn,
 * off-screen, and cannot be scrolled to. An item below the fold is
 * unreachable with nothing to say so.
 *
 * ## Why flip, not shift
 *
 * When the element overflows the bottom it is placed above the anchor, not
 * pushed up over it. A shifted menu covers the row it was opened on; a
 * flipped one never does. Horizontally there is no equivalent of "the row
 * you clicked", so a shift is enough there. Only when the element fits on
 * neither side is it shifted vertically, since covering the row is then
 * better than drawing past the edge.
 *
 * ## Why measure, not guess
 *
 * The element's height depends on its content — how many groups a menu was
 * given, how long a preview is. The flip decision needs the real height, so
 * the element is measured after it renders. Until then `position` is the
 * anchor's below slot, unflipped and unclamped: one frame there is invisible; a
 * guessed height would not be.
 *
 * ## Why two passes
 *
 * An element taller than the window fits neither side. `maxHeight` caps it
 * at the viewport, less a margin at each end, and it scrolls internally from
 * a top pinned to the margin.
 * That cap changes what `offsetHeight` reports, so a single measurement
 * would decide the flip against a height the element will not have.
 * Measure, let the cap apply, measure again, and re-assign only when the
 * numbers moved, so an unchanged second measurement triggers nothing.
 *
 * ## Why `maxHeight` goes to the caller's scrolling element
 *
 * The cap is returned rather than applied to the positioned root. `overflow`
 * on an ancestor clips a descendant's box-shadow, so a wrapper that scrolled
 * would strip the `overlay` tier's elevation from everything inside it. The
 * element with the background, border and shadow is the one that scrolls;
 * this composable only decides where it is drawn.
 *
 * @experimental
 */
import { computed, nextTick, ref, watch, type ComputedRef, type Ref } from 'vue'

export interface AnchorRect {
  left: number
  top: number
  right: number
  bottom: number
}

export type AnchorTarget = { x: number; y: number } | AnchorRect

export interface UseAnchoredPositionOptions {
  /** The floating element, once rendered. */
  el: Ref<HTMLElement | null>
  /** Where to anchor: a point (menu at the cursor) or a rect (below its bottom edge, flipping above its top). Re-read on every measure. */
  anchor: () => AnchorTarget | null
  /** Whether the floating element is open; a close resets the measurement. */
  open: () => boolean
  /** Re-measure when this changes (e.g. the menu's groups). */
  deps?: () => unknown
  /** Distance from the viewport edge. Default 8. */
  margin?: number
  /** Gap between a rect anchor and the element. Default 4. */
  offset?: number
  /** Prefer placing above the anchor. Default false. */
  preferAbove?: boolean
}

export interface UseAnchoredPositionReturn {
  /** `{ left, top }` in viewport px; before measurement, the anchor's below slot. */
  position: ComputedRef<{ left: number; top: number }>
  /**
   * Which side won. When neither side fits it is the preferred side, but the
   * element has then been shifted to stay in view and may cover the anchor,
   * so do not read it as "drawn clear of the anchor" (an arrow, say).
   */
  placement: ComputedRef<'above' | 'below'>
  /** The `max-height` the element should carry so the flip decision is made against the height it will actually have. */
  maxHeight: string
  size: Readonly<Ref<{ width: number; height: number }>>
  /** Two-pass `nextTick` measurement; see "Why two passes" above. */
  measure(): Promise<void>
}

type Placement = 'above' | 'below'

function isRect(anchor: AnchorTarget): anchor is AnchorRect {
  return 'bottom' in anchor
}

export function useAnchoredPosition(
  options: UseAnchoredPositionOptions,
): UseAnchoredPositionReturn {
  const { el, anchor, open, deps, margin = 8, offset = 4, preferAbove = false } = options
  const preferred: Placement = preferAbove ? 'above' : 'below'

  /** The rendered element's size, measured after it mounts. Zero until then. */
  const size = ref({ width: 0, height: 0 })

  /**
   * `100dvh` so a mobile browser's toolbar is accounted for; the SSR pass has
   * no window to ask, and this string needs none.
   */
  const maxHeight = `calc(100dvh - ${margin * 2}px)`

  /** The anchor's x and its two candidate `top` slots for an element of `height`. */
  function slots(target: AnchorTarget, height: number) {
    if (isRect(target)) {
      return { x: target.left, below: target.bottom + offset, above: target.top - height - offset }
    }
    return { x: target.x, below: target.y, above: target.y - height }
  }

  const resolved = computed<{ left: number; top: number; placement: Placement }>(() => {
    const target = anchor()
    // Nothing to anchor to: the origin, on the preferred side.
    if (!target) return { left: 0, top: 0, placement: preferred }
    const { width, height } = size.value
    const { x, below, above } = slots(target, height)
    if (typeof window === 'undefined' || height === 0) {
      return { left: x, top: below, placement: preferred }
    }
    const fitsBelow = below + height + margin <= window.innerHeight
    const fitsAbove = above >= margin
    // Flip only when the preferred side overflows AND the other side fits —
    // an element that opened into the opposite edge would be no better placed.
    const placement: Placement =
      preferred === 'below'
        ? !fitsBelow && fitsAbove
          ? 'above'
          : 'below'
        : !fitsAbove && fitsBelow
          ? 'below'
          : 'above'
    // When neither side fits, the slot is shifted to keep the bottom on screen
    // (a no-op when the chosen side fits); the top edge wins over the bottom.
    const slot = placement === 'above' ? above : below
    const top = Math.max(margin, Math.min(slot, window.innerHeight - height - margin))
    const left = Math.max(margin, Math.min(x, window.innerWidth - width - margin))
    return { left, top, placement }
  })

  const position = computed(() => ({ left: resolved.value.left, top: resolved.value.top }))
  const placement = computed(() => resolved.value.placement)

  async function measure() {
    await nextTick()
    const first = el.value
    if (!first) return
    size.value = { width: first.offsetWidth, height: first.offsetHeight }
    // Second pass: the first assignment moved the element and let the height
    // cap clamp it, so the box measured is not necessarily the box it has now.
    await nextTick()
    const settled = el.value
    if (!settled) return
    const again = { width: settled.offsetWidth, height: settled.offsetHeight }
    if (again.width !== size.value.width || again.height !== size.value.height) {
      size.value = again
    }
  }

  // Re-measured on every open and on a change of `deps`: one instance can
  // serve content of different heights, and a stale measurement is exactly as
  // wrong as no measurement.
  watch(
    () => [open(), deps?.()] as const,
    ([isOpen]) => {
      if (isOpen) void measure()
      else size.value = { width: 0, height: 0 }
    },
    { immediate: true },
  )

  return { position, placement, maxHeight, size, measure }
}
