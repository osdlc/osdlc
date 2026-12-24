/**
 * The DOM here is happy-dom, which gives real elements and a real cascade for
 * `class`/`data-theme` but resolves no `var()` and supplies no canvas 2D
 * context. That is a useful default rather than a limitation: it is exactly
 * the shape of a host that never loaded the token layer, so the fallback path
 * is the one that runs unless a test stubs the cascade.
 *
 * The two things happy-dom cannot do are stubbed at their seams. `stubCascade`
 * serves computed values in slot order, which is also what pins the four-slots
 * -per-probe batching: it advances four per `getComputedStyle` call, so a
 * batch of the wrong size would misalign every value after it. `stubCanvas`
 * hands back the pixel a rasterise should read, which is what makes the alpha
 * branch reachable.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, test } from 'vitest'
const {
  DS_VIZ_CATEGORICAL_TOKENS,
  DS_VIZ_CHROME_TOKENS,
  DS_VIZ_RAMP_TOKENS,
  detectVizMode,
  fallbackVizPalette,
  readVizPalette,
  resolveVizTokens,
} = await import('../../app/composables/useVizPalette')

/** The border slots `resolveVizTokens` batches into, in the order it uses. */
const SLOTS = ['border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color']

/**
 * Serve `computed` to the probe in slot order, four per `getComputedStyle`.
 * Returns a restore function and a call counter.
 */
function stubCascade(computed: string[]): { restore: () => void; calls: () => number } {
  const original = globalThis.getComputedStyle
  let batch = -1
  globalThis.getComputedStyle = (() => {
    batch += 1
    const start = batch * SLOTS.length
    return {
      getPropertyValue: (prop: string) => computed[start + SLOTS.indexOf(prop)] ?? '',
    } as unknown as CSSStyleDeclaration
  }) as typeof globalThis.getComputedStyle
  return {
    restore: () => {
      globalThis.getComputedStyle = original
    },
    calls: () => batch + 1,
  }
}

/** Give the rasteriser a 2D context that paints whatever `pixel` says. */
function stubCanvas(pixel: (fillStyle: string) => [number, number, number, number]): () => void {
  const original = document.createElement.bind(document)
  document.createElement = ((tag: string) => {
    if (tag !== 'canvas') return original(tag)
    let fillStyle = ''
    return {
      width: 0,
      height: 0,
      getContext: () => ({
        clearRect: () => {},
        fillRect: () => {},
        get fillStyle() {
          return fillStyle
        },
        set fillStyle(value: string) {
          fillStyle = value
        },
        getImageData: () => ({ data: pixel(fillStyle) }),
      }),
    } as unknown as HTMLCanvasElement
  }) as typeof document.createElement
  return () => {
    document.createElement = original as typeof document.createElement
  }
}

beforeEach(() => {
  document.documentElement.className = ''
  document.body.innerHTML = ''
})

describe('detectVizMode', () => {
  test('light by default, dark when the document element says so', () => {
    expect(detectVizMode()).toBe('light')
    document.documentElement.className = 'dark'
    expect(detectVizMode()).toBe('dark')
  })

  test('a dark subtree wins over a light document', () => {
    const wrapper = document.createElement('div')
    wrapper.className = 'dark'
    const host = document.createElement('div')
    wrapper.appendChild(host)
    document.body.appendChild(wrapper)

    expect(detectVizMode(host)).toBe('dark')
  })
})

describe('fallbackVizPalette', () => {
  test('every slot carries a colour — the whole point of having a fallback', () => {
    for (const mode of ['light', 'dark'] as const) {
      document.documentElement.className = mode === 'dark' ? 'dark' : ''
      const palette = fallbackVizPalette()
      expect(palette.categorical).toHaveLength(DS_VIZ_CATEGORICAL_TOKENS.length)
      expect(palette.ramp).toHaveLength(DS_VIZ_RAMP_TOKENS.length)
      const all = [...palette.categorical, ...palette.ramp, ...Object.values(palette.chrome)]
      expect(all).toHaveLength(24)
      for (const value of all) expect(value).toMatch(/^rgba?\(/)
    }
  })

  test("the chrome that re-labels a seed has the default theme's value", () => {
    const css = readFileSync(
      join(import.meta.dirname, '../../app/assets/css/tokens.css'),
      'utf8',
    ).replace(/\/\*[\s\S]*?\*\//g, '')
    const seed = (selector: string, name: string) => {
      const block = new RegExp(`\\n  ${selector} \\{([^}]*)\\}`).exec(css)![1]!
      const [, r, g, b] = new RegExp(`--ds-${name}: #(..)(..)(..);`).exec(block)!
      return `rgb(${[r, g, b].map((x) => Number.parseInt(x!, 16)).join(',')})`
    }
    for (const [className, selector] of [
      ['', ':root'],
      ['dark', '\\.dark'],
    ] as const) {
      document.documentElement.className = className
      const { chrome } = fallbackVizPalette()
      expect(chrome.surface).toBe(seed(selector, 'bg-base'))
      expect(chrome.ink).toBe(seed(selector, 'text-primary'))
      expect(chrome.axis).toBe(seed(selector, 'text-muted'))
      expect(chrome.grid).toBe(seed(selector, 'border-subtle'))
      expect(chrome.tooltipBg).toBe(seed(selector, 'bg-elevated'))
      expect(chrome.tooltipBorder).toBe(seed(selector, 'border'))
    }
  })

  test('the two modes are genuinely different palettes', () => {
    const light = fallbackVizPalette()
    document.documentElement.className = 'dark'
    const dark = fallbackVizPalette()
    expect(dark.categorical).not.toEqual(light.categorical)
    expect(dark.chrome.surface).not.toBe(light.chrome.surface)
  })
})

describe('readVizPalette when the token layer is absent', () => {
  test('SSR — no host at all — still returns a usable palette', () => {
    expect(readVizPalette(null)).toEqual(fallbackVizPalette())
  })

  test('a host with no --ds-viz-* in its cascade falls back rather than going blank', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)

    const palette = readVizPalette(host)
    const all = [...palette.categorical, ...palette.ramp, ...Object.values(palette.chrome)]
    expect(all.filter((v) => v === '')).toEqual([])
    expect(palette).toEqual(fallbackVizPalette())
  })

  test('the fallback follows the host subtree, not just the document', () => {
    const wrapper = document.createElement('div')
    wrapper.className = 'dark'
    const host = document.createElement('div')
    wrapper.appendChild(host)
    document.body.appendChild(wrapper)

    document.documentElement.className = 'dark'
    const dark = fallbackVizPalette()
    document.documentElement.className = ''

    expect(readVizPalette(host)).toEqual(dark)
  })
})

describe('resolveVizTokens', () => {
  test('reads four tokens per probe pass and keeps every value in order', () => {
    const names = Array.from({ length: 11 }, (_, i) => `--t-${i}`)
    const computed = names.map((_, i) => `paint-${i}`)
    const cascade = stubCascade(computed)
    const restoreCanvas = stubCanvas((fill) => {
      const i = Number(fill.split('-')[1])
      return [i, i + 1, i + 2, 255]
    })
    try {
      const host = document.createElement('div')
      document.body.appendChild(host)

      expect(resolveVizTokens(host, names)).toEqual(
        names.map((_, i) => `rgb(${i},${i + 1},${i + 2})`),
      )
      // 11 names is three passes of four, four, three.
      expect(cascade.calls()).toBe(3)
    } finally {
      restoreCanvas()
      cascade.restore()
    }
  })

  test('a fully transparent result is the absent-token sentinel, not a colour', () => {
    const cascade = stubCascade(['rgba(0, 0, 0, 0)', 'transparent', '', 'rgb(1, 2, 3)'])
    const restoreCanvas = stubCanvas(() => [1, 2, 3, 255])
    try {
      const host = document.createElement('div')
      document.body.appendChild(host)

      expect(resolveVizTokens(host, ['--a', '--b', '--c', '--d'])).toEqual([
        '',
        '',
        '',
        'rgb(1,2,3)',
      ])
    } finally {
      restoreCanvas()
      cascade.restore()
    }
  })

  test('an OPAQUE colour ending in a zero channel is a colour, not the sentinel', () => {
    // `rgb(0, 0, 0)` is what the contrast theme's `--ds-viz-ink` computes to in
    // light mode; read as the sentinel, that theme would paint default-theme
    // ink. Only a zero in the ALPHA slot is the sentinel.
    const cascade = stubCascade([
      'rgb(0, 0, 0)',
      'rgb(10, 20, 0)',
      'rgb(0 0 0 / 0)',
      'rgba(0, 0, 0, 0.000)',
    ])
    const restoreCanvas = stubCanvas((fill) =>
      fill === 'rgb(0, 0, 0)' ? [0, 0, 0, 255] : [10, 20, 0, 255],
    )
    try {
      const host = document.createElement('div')
      document.body.appendChild(host)

      expect(resolveVizTokens(host, ['--a', '--b', '--c', '--d'])).toEqual([
        'rgb(0,0,0)',
        'rgb(10,20,0)',
        '',
        '',
      ])
    } finally {
      restoreCanvas()
      cascade.restore()
    }
  })

  test('a translucent token rasterises to rgba(), an opaque one to rgb()', () => {
    const cascade = stubCascade(['solid', 'faded'])
    const restoreCanvas = stubCanvas((fill) =>
      fill === 'solid' ? [10, 20, 30, 255] : [40, 50, 60, 128],
    )
    try {
      const host = document.createElement('div')
      document.body.appendChild(host)

      expect(resolveVizTokens(host, ['--a', '--b'])).toEqual([
        'rgb(10,20,30)',
        'rgba(40,50,60,0.502)',
      ])
    } finally {
      restoreCanvas()
      cascade.restore()
    }
  })
})

describe('readVizPalette with a partial token layer', () => {
  test('resolved slots win and the rest still fall back, slot by slot', () => {
    // The projection is read categorical-first, so slot 0 is `--ds-viz-cat-1`.
    const total =
      DS_VIZ_CATEGORICAL_TOKENS.length +
      DS_VIZ_RAMP_TOKENS.length +
      Object.keys(DS_VIZ_CHROME_TOKENS).length
    const computed = Array.from({ length: total }, (_, i) => (i === 0 ? 'painted' : 'transparent'))
    const cascade = stubCascade(computed)
    const restoreCanvas = stubCanvas(() => [7, 8, 9, 255])
    try {
      const host = document.createElement('div')
      document.body.appendChild(host)

      const palette = readVizPalette(host)
      expect(palette.categorical[0]).toBe('rgb(7,8,9)')
      expect(palette.categorical.slice(1)).toEqual(fallbackVizPalette().categorical.slice(1))
      expect(palette.chrome).toEqual(fallbackVizPalette().chrome)
    } finally {
      restoreCanvas()
      cascade.restore()
    }
  })
})
