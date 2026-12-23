/**
 * The graph palette. Every colour export reads its `--d-viz-*` token off the
 * document first and falls back to a validated literal, so a host without the
 * token layer still gets a working, accessible palette. Nothing imports a
 * token package here — only the custom-property names, listed in the README.
 *
 * The literals are the validated reference palette (light + dark columns),
 * checked with the palette validator against this package's own canvas
 * surfaces (#0e1116 dark / #f5f6f8 light — all checks pass; dark CVD sits in
 * the floor band, which is legal here because identity is never colour-alone:
 * the legend + hover/zoom labels always ship).
 *
 * A Tier-2 token holds `oklch(var(…) …)` text, not a colour, so reading the
 * custom property directly is useless. Each token is assigned to a real
 * property on a hidden probe and read back, then rasterised through a 1×1
 * canvas, so a token always comes back as a plain `rgb()`/`rgba()` string,
 * whatever colour syntax the browser serialises. A fallback literal comes back
 * as it is written below: hex, except the `rgba()` link colour.
 */

// The DOM reads below are guarded for a host without a document, but they still need the DOM
// types; this module is also compiled by programs without `dom` in their `lib`.
/// <reference lib="dom" />

import { shallowRef } from 'vue'

/** The colour mode a palette accessor picks its fallback literals by. */
export type Mode = 'light' | 'dark'

const CATEGORICAL_FALLBACK: Record<Mode, string[]> = {
  light: ['#2a78d6', '#1baf7a', '#eda100', '#008300', '#4a3aa7', '#e34948', '#e87ba4', '#eb6834'],
  dark: ['#3987e5', '#199e70', '#c98500', '#008300', '#9085e9', '#e66767', '#d55181', '#d95926'],
}

const NEUTRAL_FALLBACK: Record<Mode, string> = { light: '#8b95a3', dark: '#5d6773' }
const SURFACE_FALLBACK: Record<Mode, string> = { light: '#f5f6f8', dark: '#0e1116' }
const INK_FALLBACK: Record<Mode, string> = { light: '#22272e', dark: '#d6dde8' }
const LINK_FALLBACK: Record<Mode, string> = {
  light: 'rgba(70,80,95,0.9)',
  dark: 'rgba(150,165,185,0.9)',
}

/** Reference blue ramp, steps 100→700 (light → dark). */
const RAMP_FALLBACK = [
  '#cde2fb',
  '#b7d3f6',
  '#9ec5f4',
  '#86b6ef',
  '#6da7ec',
  '#5598e7',
  '#3987e5',
  '#2a78d6',
  '#256abf',
  '#1c5cab',
  '#184f95',
  '#104281',
  '#0d366b',
]

const CATEGORICAL_TOKENS = [
  '--d-viz-cat-1',
  '--d-viz-cat-2',
  '--d-viz-cat-3',
  '--d-viz-cat-4',
  '--d-viz-cat-5',
  '--d-viz-cat-6',
  '--d-viz-cat-7',
  '--d-viz-cat-8',
]
const RAMP_TOKENS = [
  '--d-viz-ramp-1',
  '--d-viz-ramp-2',
  '--d-viz-ramp-3',
  '--d-viz-ramp-4',
  '--d-viz-ramp-5',
]

/**
 * Bumped whenever the document's appearance attributes change. Every getter
 * below reads it, so a consumer's `computed()` over the palette re-runs on a
 * theme switch even though the change happened in the DOM rather than in
 * reactive state.
 */
const appearanceVersion = shallowRef(0)
let appearanceObserver: MutationObserver | null = null

function startWatching(): void {
  if (appearanceObserver || typeof document === 'undefined') return
  if (typeof MutationObserver === 'undefined') return
  appearanceObserver = new MutationObserver(() => {
    cache.clear()
    appearanceVersion.value++
  })
  appearanceObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-theme', 'data-flat', 'data-contrast'],
  })
}

const cache = new Map<string, string | null>()

/** Rasterise any CSS colour string to `rgb()`/`rgba()`, or null if unusable. */
function rasterise(color: string): string | null {
  if (!color) return null
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.clearRect(0, 0, 1, 1)
  ctx.fillStyle = color
  ctx.fillRect(0, 0, 1, 1)
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data as unknown as [
    number,
    number,
    number,
    number,
  ]
  if (a === 0) return null
  return a === 255 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${(a / 255).toFixed(3)})`
}

/** Read one `--d-viz-*` token off `<html>`, or null when the layer is absent. */
function token(name: string): string | null {
  // Touch the version so callers inside a reactive effect track theme changes.
  void appearanceVersion.value
  if (typeof document === 'undefined') return null
  startWatching()
  const hit = cache.get(name)
  if (hit !== undefined) return hit
  const probe = document.createElement('span')
  probe.style.cssText = 'position:absolute;width:0;height:0;visibility:hidden;pointer-events:none'
  // `transparent` is the sentinel for "token absent": without a fallback an
  // unresolved var() would make the declaration invalid and border-color
  // would silently compute to currentColor. No projection token is ever
  // fully transparent.
  probe.style.setProperty('border-top-color', `var(${name}, transparent)`)
  document.documentElement.appendChild(probe)
  const raw = getComputedStyle(probe).borderTopColor
  probe.remove()
  const value = rasterise(raw)
  cache.set(name, value)
  return value
}

const tokenList = (names: string[], fallback: string[]): string[] => {
  const read = names.map((n) => token(n))
  return read.every((v) => v !== null) ? (read as string[]) : fallback
}

// Functions rather than plain values: the token layer is only readable once
// there is a document, and the answer changes when the theme does.
//
// The projection already carries the colour mode — `--d-viz-cat-1` resolves
// to the light ladder under a light document and the dark one under `.dark`.
// On the token path the DOM is the sole authority and no argument changes what
// comes back; only the LITERAL fallback has two columns. Hence `fallbackMode`,
// not `mode`: a caller drawing a light and a dark legend side by side would
// get the same colours from both, with no error to tell them so.
//
// `recencyColor(t, mode)` is the exception and keeps a real `mode`: it picks
// the DIRECTION the ramp is walked, a fact about the chart and not about the
// token layer.
//
// `fallbackMode` defaults to the document's own `.dark` class. Pass it
// explicitly wherever the host tracks the mode itself.

/** The document's colour mode, as the fallback literals need it. */
function documentMode(): Mode {
  if (typeof document === 'undefined') return 'light'
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light'
}

/** The eight categorical slots, in fixed emission order. */
export function categorical(fallbackMode: Mode = documentMode()): string[] {
  return tokenList(CATEGORICAL_TOKENS, CATEGORICAL_FALLBACK[fallbackMode])
}

/** The overflow category — every category past the eight slots. */
export function neutral(fallbackMode: Mode = documentMode()): string {
  return token('--d-viz-neutral') ?? NEUTRAL_FALLBACK[fallbackMode]
}

/** The canvas ground. */
export function surface(fallbackMode: Mode = documentMode()): string {
  return token('--d-viz-surface') ?? SURFACE_FALLBACK[fallbackMode]
}

/** Label ink on the canvas. */
export function ink(fallbackMode: Mode = documentMode()): string {
  return token('--d-viz-ink') ?? INK_FALLBACK[fallbackMode]
}

/** Default edge colour when an edge style names none.
 *
 *  @experimental The component uses it internally; consumers rarely need it. */
export function link(fallbackMode: Mode = documentMode()): string {
  return token('--d-viz-link') ?? LINK_FALLBACK[fallbackMode]
}

/**
 * The single-hue ramp the recency scale walks, ordered light → dark.
 *
 * The projection's own ramp is stated low → high against the active surface,
 * which is light → dark in a light document and dark → light in a dark one.
 * The stops themselves say which: the caller's `mode` may differ from the
 * document's, and the document may mark its mode with something other than the
 * `dark` class.
 */
function ramp(): string[] {
  const read = RAMP_TOKENS.map((n) => token(n))
  if (read.some((v) => v === null)) return RAMP_FALLBACK
  const stops = read as string[]
  return luma(stops[0]!) < luma(stops.at(-1)!) ? stops.reverse() : stops
}

/** Rough brightness of a ramp stop, enough to tell the ramp's two ends apart. */
function luma(value: string): number {
  const [r, g, b] = parseRgb(value)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/**
 * A ramp stop as channels, from either shape the ramp can arrive in.
 *
 * Tokens come back rasterised as `rgb()`, but the fallbacks are hex — and hex
 * is what a non-DOM caller (a test, an SSR pass) gets every time. Reading only
 * the `rgb()` shape would make every fallback stop the same grey, a ramp that
 * silently is not one.
 */
function parseRgb(value: string): [number, number, number] {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim())
  if (hex) {
    const h = hex[1]!
    const wide = h.length === 3 ? [...h].map((c) => c + c).join('') : h
    return [0, 2, 4].map((i) => parseInt(wide.slice(i, i + 2), 16)) as [number, number, number]
  }
  const m = /(-?[\d.]+)\D+(-?[\d.]+)\D+(-?[\d.]+)/.exec(value)
  if (!m) return [128, 128, 128]
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

const lerp = (a: number, b: number, t: number) => Math.round(a + (b - a) * t)

/**
 * Recency 0 (oldest) → 1 (newest) as one ramp, monotonic lightness.
 * On dark canvases newer = lighter (stands out); on light, newer = darker.
 */
export function recencyColor(t: number, mode: Mode): string {
  const stops = ramp()
  const clamped = Math.max(0, Math.min(1, t))
  const pos = (mode === 'dark' ? 1 - clamped : clamped) * (stops.length - 1)
  const i = Math.min(Math.floor(pos), stops.length - 2)
  const [r1, g1, b1] = parseRgb(stops[i]!)
  const [r2, g2, b2] = parseRgb(stops[i + 1]!)
  const f = pos - i
  return `rgb(${lerp(r1, r2, f)},${lerp(g1, g2, f)},${lerp(b1, b2, f)})`
}

/** The result of `assignCategorical`: a colour per category and the legend to draw. */
export interface CategoricalAssignment {
  color: (key: string) => string
  /** Slot order for the legend: [category, color] pairs, then
   *  `['other', neutral]` when some category got no slot. */
  legend: [string, string][]
}

/**
 * Fixed-order slot assignment: categories sorted by weight (then name for
 * determinism), first 8 get slots, the rest share the neutral. Pass weights
 * from the unfiltered graph, so filtering never repaints the categories that
 * remain.
 */
export function assignCategorical(
  weights: Map<string, number>,
  fallbackMode: Mode = documentMode(),
): CategoricalAssignment {
  const slots = categorical(fallbackMode)
  const overflow = neutral(fallbackMode)
  const ordered = [...weights.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([key]) => key)
  const byKey = new Map<string, string>()
  ordered.forEach((key, i) => {
    if (i < slots.length) byKey.set(key, slots[i]!)
  })
  const legend: [string, string][] = ordered
    .slice(0, slots.length)
    .map((key, i) => [key, slots[i]!])
  if (ordered.length > slots.length) legend.push(['other', overflow])
  return {
    color: (key: string) => byKey.get(key) ?? overflow,
    legend,
  }
}
