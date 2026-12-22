/** Drag-to-pan for any scroll box, as a pure function.
 *
 * @experimental
 */

export interface ScrollPos {
  left: number
  top: number
}

/**
 * Drag-to-pan: the scroll position that keeps the point grabbed at `from`
 * under the pointer at `to`. Dragging right reveals what is to the left, so
 * the scroll moves against the pointer. Clamped to `0…max`.
 */
export function panScroll(
  start: ScrollPos,
  from: { x: number; y: number },
  to: { x: number; y: number },
  max: ScrollPos,
): ScrollPos {
  const clamp = (v: number, hi: number) => Math.min(Math.max(0, hi), Math.max(0, v))
  return {
    left: clamp(start.left - (to.x - from.x), max.left),
    top: clamp(start.top - (to.y - from.y), max.top),
  }
}
