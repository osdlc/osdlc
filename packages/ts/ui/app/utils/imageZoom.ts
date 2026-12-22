/**
 * `DsImageViewer`'s zoom, as pure functions: Fit or a fixed scale, the steps
 * the buttons and keys take, the scale a pinch or ⌘-wheel gives, and the
 * scroll that keeps the point under the pointer still while the scale
 * changes. Drag-to-pan is `panScroll.ts`.
 *
 * @experimental
 */

export type ImageZoom = 'fit' | number

export interface ImageSize {
  w: number
  h: number
}

export const IMAGE_ZOOM_MIN = 0.05
export const IMAGE_ZOOM_MAX = 16
/** The scales + and − step through: the whole range, 5% to 1600%. */
export const IMAGE_ZOOM_STEPS = [0.05, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 16] as const

/**
 * `next` held to the limits, moving away from `scale` only in the direction
 * of travel: a Fit below 5% zoomed out stays put rather than growing to 5%.
 */
export function clampZoom(next: number, scale = next): number {
  if (next < scale) return Math.max(next, Math.min(scale, IMAGE_ZOOM_MIN))
  if (next > scale) return Math.min(next, Math.max(scale, IMAGE_ZOOM_MAX))
  return Math.min(IMAGE_ZOOM_MAX, Math.max(IMAGE_ZOOM_MIN, next))
}

/** Room around the image, in pixels. */
export interface ImagePad {
  x: number
  top: number
  bottom: number
}

/**
 * The scale that fits the image in the viewport, less `pad`. Fit never
 * enlarges: a small image shows at its own size. 0 until both are measured.
 */
export function fitScale(
  natural: ImageSize,
  viewport: ImageSize,
  pad: ImagePad = { x: 0, top: 0, bottom: 0 },
): number {
  const w = viewport.w - 2 * pad.x
  const h = viewport.h - pad.top - pad.bottom
  if (natural.w <= 0 || natural.h <= 0 || w <= 0 || h <= 0) return 0
  return Math.min(1, w / natural.w, h / natural.h)
}

/** The scale drawn: the fit scale at Fit, else the zoom. */
export const scaleOf = (zoom: ImageZoom, fit: number) => (zoom === 'fit' ? fit : zoom)

/** The next step in or out from `scale`; the ends hold. */
export function stepZoom(scale: number, dir: 'in' | 'out'): number {
  const eps = 1e-6
  if (dir === 'in')
    return IMAGE_ZOOM_STEPS.find((s) => s > scale + eps) ?? Math.max(scale, IMAGE_ZOOM_MAX)
  return (
    [...IMAGE_ZOOM_STEPS].reverse().find((s) => s < scale - eps) ?? Math.min(scale, IMAGE_ZOOM_MIN)
  )
}

/** A ⌘-wheel or trackpad pinch: `deltaY` < 0 zooms in, smoothly. */
export function wheelZoom(scale: number, deltaY: number): number {
  return clampZoom(scale * Math.exp(-deltaY * 0.01), scale)
}

/** "25%", "100%", "350%". */
export const zoomLabel = (scale: number) => `${Math.round(scale * 100)}%`

/** What a key does in the focused viewer; null for every other key. */
export function zoomKey(e: {
  key: string
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
}): 'in' | 'out' | 'fit' | null {
  if (e.metaKey || e.ctrlKey || e.altKey) return null
  if (e.key === '+' || e.key === '=') return 'in'
  if (e.key === '-' || e.key === '_') return 'out'
  if (e.key === '0') return 'fit'
  return null
}

/**
 * The scroll that keeps the image point under `anchor` (viewport pixels)
 * still when the image moves from `before` to `after` (its offset in the
 * scrolled content and its drawn size).
 */
export function anchorScroll(
  scroll: { left: number; top: number },
  anchor: { x: number; y: number },
  before: { left: number; top: number; w: number; h: number },
  after: { left: number; top: number; w: number; h: number },
): { left: number; top: number } {
  const fx = before.w ? (scroll.left + anchor.x - before.left) / before.w : 0.5
  const fy = before.h ? (scroll.top + anchor.y - before.top) / before.h : 0.5
  return {
    left: Math.max(0, after.left + fx * after.w - anchor.x),
    top: Math.max(0, after.top + fy * after.h - anchor.y),
  }
}
