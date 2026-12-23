/**
 * useVizPalette — the data-viz projection as JavaScript strings.
 *
 * Charts paint into a `<canvas>` or hand an option object to a chart library,
 * so they cannot consume `--ds-viz-*` through CSS. This composable is the one
 * seam that resolves them: it reads the tokens off a real element and returns
 * plain colour strings, re-resolving whenever the appearance on that element
 * changes.
 *
 * WHY THE TOKENS ARE READ THROUGH A PROBE. `--ds-viz-cat-1` is a Tier-2 token,
 * so `getComputedStyle(el).getPropertyValue('--ds-viz-cat-1')` hands back the
 * `oklch(var(--ds-viz-l) …)` TEXT — custom properties substitute, they do not
 * compute to a colour. To get a colour the token has to be assigned to a real
 * property and that property read back. The probe below is a zero-size,
 * `visibility: hidden` span appended to the element being measured, so the
 * tokens resolve against exactly the cascade that element sits in.
 *
 * WHY A MutationObserver RATHER THAN `useAppearance()`. Reactivity has to
 * follow the DOM, not the store. Three reasons the store is the wrong source:
 * the palette must re-resolve for a `data-theme` SUBTREE, which the store
 * knows nothing about; @nuxtjs/color-mode toggles `.dark` on `<html>` outside
 * the appearance store's own writes; and Storybook and other non-Nuxt hosts
 * render this layer with no Nuxt state at all. Watching the attributes that
 * actually carry appearance covers all three, and it is the same signal the
 * cascade itself keys on.
 *
 * NO SLOT IS EVER EMPTY. A canvas consumer cannot fall back to CSS, so an
 * unresolved slot would paint nothing at all. Every slot therefore falls back
 * to the default theme's own resolved value for the detected mode. That covers SSR,
 * a host that never loaded the token layer (Storybook without the tokens
 * stylesheet, a standalone chart), and a partially-loaded layer, which is
 * resolved slot by slot.
 *
 * @experimental
 */
import { onScopeDispose, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue'

/** The eight categorical steps, in emission order. */
export const DS_VIZ_CATEGORICAL_TOKENS = [
  '--ds-viz-cat-1',
  '--ds-viz-cat-2',
  '--ds-viz-cat-3',
  '--ds-viz-cat-4',
  '--ds-viz-cat-5',
  '--ds-viz-cat-6',
  '--ds-viz-cat-7',
  '--ds-viz-cat-8',
] as const

/** The sequential ramp, low → high. */
export const DS_VIZ_RAMP_TOKENS = [
  '--ds-viz-ramp-1',
  '--ds-viz-ramp-2',
  '--ds-viz-ramp-3',
  '--ds-viz-ramp-4',
  '--ds-viz-ramp-5',
] as const

/** Chart furniture. Every one is an existing seed under a chart-side name. */
export const DS_VIZ_CHROME_TOKENS = {
  surface: '--ds-viz-surface',
  ink: '--ds-viz-ink',
  axis: '--ds-viz-axis',
  grid: '--ds-viz-grid',
  neutral: '--ds-viz-neutral',
  link: '--ds-viz-link',
  tooltipBg: '--ds-viz-tooltip-bg',
  tooltipFg: '--ds-viz-tooltip-fg',
  tooltipBorder: '--ds-viz-tooltip-border',
  bandA: '--ds-viz-band-a',
  bandB: '--ds-viz-band-b',
} as const

export type DsVizChromeKey = keyof typeof DS_VIZ_CHROME_TOKENS

export interface DsVizPalette {
  /** Eight categorical steps as colour strings, in emission order. */
  categorical: string[]
  /** Five sequential-ramp stops, low → high. */
  ramp: string[]
  /** Chart furniture, resolved. */
  chrome: Record<DsVizChromeKey, string>
}

/** The appearance carriers a chart palette depends on. */
const WATCHED_ATTRIBUTES = ['class', 'data-theme', 'data-flat', 'data-contrast']

/** Colour mode, for picking a fallback column. */
export type DsVizMode = 'light' | 'dark'

/**
 * The default theme's own projection, resolved.
 *
 * These are the values `:root` and `.dark` produce with `--ds-viz-hue: 263` —
 * the same numbers the browser computes from the `oklch()` and `color-mix()`
 * declarations in `tokens.css`, written out because a host with no token
 * layer has nothing to compute them from. Regenerate them if the region's
 * lightness, chroma table or chrome derivations, or the default theme's surface, text or border
 * seeds, change.
 */
const FALLBACK: Record<DsVizMode, DsVizPalette> = {
  light: {
    categorical: [
      'rgb(91,123,186)',
      'rgb(158,116,1)',
      'rgb(142,104,175)',
      'rgb(97,139,9)',
      'rgb(188,80,131)',
      'rgb(2,145,117)',
      'rgb(195,85,50)',
      'rgb(1,138,165)',
    ],
    ramp: [
      'rgb(231,236,246)',
      'rgb(190,204,230)',
      'rgb(144,167,211)',
      'rgb(91,123,186)',
      'rgb(56,77,119)',
    ],
    chrome: {
      surface: 'rgb(250,250,250)',
      ink: 'rgb(24,24,27)',
      axis: 'rgb(82,82,91)',
      grid: 'rgb(239,239,241)',
      neutral: 'rgb(149,149,155)',
      link: 'rgba(82,82,91,0.700)',
      tooltipBg: 'rgb(255,255,255)',
      tooltipFg: 'rgb(24,24,27)',
      tooltipBorder: 'rgb(228,228,231)',
      bandA: 'rgb(245,245,246)',
      bandB: 'rgb(239,239,239)',
    },
  },
  dark: {
    categorical: [
      'rgb(133,174,255)',
      'rgb(223,165,2)',
      'rgb(201,149,246)',
      'rgb(147,193,76)',
      'rgb(236,141,182)',
      'rgb(9,204,167)',
      'rgb(255,138,102)',
      'rgb(6,195,232)',
    ],
    ramp: [
      'rgb(41,46,58)',
      'rgb(65,79,108)',
      'rgb(95,121,171)',
      'rgb(133,174,255)',
      'rgb(166,197,255)',
    ],
    chrome: {
      surface: 'rgb(24,24,27)',
      ink: 'rgb(236,236,239)',
      axis: 'rgb(166,166,175)',
      grid: 'rgb(39,39,43)',
      neutral: 'rgb(109,109,116)',
      link: 'rgba(166,166,175,0.700)',
      tooltipBg: 'rgb(39,39,42)',
      tooltipFg: 'rgb(236,236,239)',
      tooltipBorder: 'rgb(49,49,54)',
      bandA: 'rgb(30,30,33)',
      bandB: 'rgb(39,39,42)',
    },
  },
}

/**
 * The mode a fallback should be read from: the nearest `.dark` above `host`,
 * or the document element's own class. Light when there is no document.
 */
export function detectVizMode(host?: Element | null): DsVizMode {
  if (host?.closest?.('.dark')) return 'dark'
  const root =
    host?.ownerDocument?.documentElement ??
    (typeof document === 'undefined' ? null : document.documentElement)
  return root?.classList.contains('dark') ? 'dark' : 'light'
}

/** The default theme's palette for `host`'s mode. Never empty. */
export function fallbackVizPalette(host?: Element | null): DsVizPalette {
  return FALLBACK[detectVizMode(host)]
}

/**
 * Normalise any CSS colour to `rgb()` / `rgba()` by painting one pixel.
 *
 * A browser serialises a computed `oklch()` colour back as `oklch(…)`, which
 * is a perfectly good CSS colour and a poor JavaScript one: chart libraries
 * parse these strings themselves to derive hovers, gradients and alpha
 * variants, and the older parsers only know `rgb`, `hsl` and hex. Rasterising
 * removes that hazard at the seam instead of at every consumer.
 */
function rasterise(value: string): string {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return value
  ctx.clearRect(0, 0, 1, 1)
  ctx.fillStyle = value
  ctx.fillRect(0, 0, 1, 1)
  const data = ctx.getImageData(0, 0, 1, 1).data
  const [r, g, b, a] = [data[0]!, data[1]!, data[2]!, data[3]!]
  return a === 255 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${(a / 255).toFixed(3)})`
}

/** Zero in the alpha slot: `…, 0)` legacy, `… / 0)` modern, `0.000` either. */
const ZERO_ALPHA = /[,/]\s*(?:0|0?\.0+)%?\s*\)$/

/**
 * A computed colour with zero alpha — the "token absent" sentinel.
 *
 * The alpha slot has to be identified, not just matched at the end of the
 * string: a three-component `rgb(r, g, b)` is OPAQUE whatever its channels, so
 * matching a trailing zero alone would discard the contrast theme's pure-black
 * `rgb(0, 0, 0)` ink as an absent token.
 */
function isTransparent(value: string): boolean {
  if (!value || value === 'transparent') return true
  const inside = /^rgba?\(([^)]*)\)$/.exec(value)?.[1]
  if (inside == null) return false
  const hasAlpha = inside.includes('/') || inside.split(',').length === 4
  return hasAlpha && ZERO_ALPHA.test(value)
}

/**
 * Resolve a batch of custom properties to colour strings against `host`'s
 * cascade. One probe element serves the whole batch, read four tokens per
 * `getComputedStyle` pass; each token is assigned to a real property so it
 * computes.
 */
export function resolveVizTokens(host: Element, names: readonly string[]): string[] {
  if (typeof document === 'undefined') return names.map(() => '')
  const probe = document.createElement('span')
  probe.style.cssText = 'position:absolute;width:0;height:0;visibility:hidden;pointer-events:none'
  // `background-color` per token would need N probes; `border-*-color` gives
  // four slots per element and a chart palette is short, so batch in fours.
  const slots = [
    'border-top-color',
    'border-right-color',
    'border-bottom-color',
    'border-left-color',
  ]
  host.appendChild(probe)
  const out: string[] = []
  try {
    for (let i = 0; i < names.length; i += slots.length) {
      const batch = names.slice(i, i + slots.length)
      // The `transparent` fallback is a SENTINEL, not a default. Without it
      // an absent token makes the declaration invalid at computed-value time
      // and `border-*-color` falls back to `currentColor` — a plausible
      // colour string for a token that is not there at all. No token in the
      // projection is ever fully transparent, so a fully transparent result
      // means "the token layer is not loaded here".
      batch.forEach((name, j) => probe.style.setProperty(slots[j]!, `var(${name}, transparent)`))
      const cs = getComputedStyle(probe)
      batch.forEach((_, j) => {
        const value = cs.getPropertyValue(slots[j]!).trim()
        out.push(isTransparent(value) ? '' : rasterise(value))
      })
      batch.forEach((_, j) => probe.style.removeProperty(slots[j]!))
    }
  } finally {
    probe.remove()
  }
  return out
}

/**
 * Read the whole projection off `host` in one pass.
 *
 * Any slot the cascade does not supply takes the default theme's value for
 * the detected mode, so the returned palette never carries an empty string.
 */
export function readVizPalette(host: Element | null | undefined): DsVizPalette {
  const fallback = fallbackVizPalette(host)
  if (!host || typeof document === 'undefined') return fallback
  const chromeKeys = Object.keys(DS_VIZ_CHROME_TOKENS) as DsVizChromeKey[]
  const names = [
    ...DS_VIZ_CATEGORICAL_TOKENS,
    ...DS_VIZ_RAMP_TOKENS,
    ...chromeKeys.map((k) => DS_VIZ_CHROME_TOKENS[k]),
  ]
  const values = resolveVizTokens(host, names)
  let at = 0
  const categorical = DS_VIZ_CATEGORICAL_TOKENS.map(
    (_, i) => values[at++] || fallback.categorical[i]!,
  )
  const ramp = DS_VIZ_RAMP_TOKENS.map((_, i) => values[at++] || fallback.ramp[i]!)
  const chrome = Object.fromEntries(
    chromeKeys.map((k) => [k, values[at++] || fallback.chrome[k]]),
  ) as Record<DsVizChromeKey, string>
  return { categorical, ramp, chrome }
}

/**
 * The active data-viz palette, reactive to theme and colour-mode changes.
 *
 * @param host The element whose cascade to measure. Defaults to
 * `document.documentElement`. Pass a themed subtree's root to measure that
 * subtree — a theme gallery renders one palette per themed host.
 */
export function useVizPalette(
  host?: Ref<Element | null | undefined> | ComputedRef<Element | null | undefined>,
): { palette: Ref<DsVizPalette>; refresh: () => void } {
  const palette = shallowRef<DsVizPalette>(fallbackVizPalette())
  const target = ref<Element | null>(null)
  let observer: MutationObserver | null = null

  function refresh(): void {
    palette.value = readVizPalette(target.value)
  }

  function observe(el: Element | null): void {
    observer?.disconnect()
    observer = null
    if (!el || typeof MutationObserver === 'undefined') return
    // Watch the element itself and `<html>`: a subtree carries `data-theme`
    // while the colour mode still lives on the document element.
    observer = new MutationObserver(refresh)
    const options = { attributes: true, attributeFilter: WATCHED_ATTRIBUTES }
    observer.observe(el, options)
    const root = el.ownerDocument?.documentElement
    if (root && root !== el) observer.observe(root, options)
  }

  watch(
    () => (host ? host.value : typeof document === 'undefined' ? null : document.documentElement),
    (el) => {
      target.value = el ?? null
      observe(target.value)
      refresh()
    },
    { immediate: true, flush: 'post' },
  )

  onScopeDispose(() => {
    observer?.disconnect()
    observer = null
  })

  return { palette, refresh }
}
