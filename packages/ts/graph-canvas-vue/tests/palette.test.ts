import { afterEach, beforeEach, expect, test, vi } from 'vitest'

/**
 * The palette's token path. jsdom resolves no `var()` and has no canvas, so
 * both reads are replaced: the probe's computed colour comes from `tokens`, and
 * the 1x1 canvas hands back the channels of the `rgb()` it was filled with.
 */

let tokens: Record<string, string> = {}

/** Low to high against a light surface: light to dark. */
const LIGHT_RAMP = [
  'rgb(200,220,255)',
  'rgb(150,180,240)',
  'rgb(100,140,220)',
  'rgb(60,90,180)',
  'rgb(10,30,90)',
]

const setRamp = (stops: string[]) => {
  tokens = Object.fromEntries(stops.map((stop, i) => [`--d-viz-ramp-${i + 1}`, stop]))
}

const getContext = HTMLCanvasElement.prototype.getContext

beforeEach(() => {
  tokens = {}
  vi.resetModules() // the palette caches what it read
  vi.spyOn(window, 'getComputedStyle').mockImplementation(
    (el) =>
      ({
        get borderTopColor() {
          const name = /var\((--[\w-]+)/.exec((el as HTMLElement).style.borderTopColor)?.[1]
          return (name && tokens[name]) || 'rgba(0,0,0,0)'
        },
      }) as CSSStyleDeclaration,
  )
  HTMLCanvasElement.prototype.getContext = (() => ({
    fillStyle: '',
    clearRect() {},
    fillRect() {},
    getImageData() {
      const [r, g, b, a = 1] = this.fillStyle.match(/[\d.]+/g)!.map(Number)
      return { data: [r, g, b, a * 255] }
    },
  })) as any
})

afterEach(() => {
  vi.restoreAllMocks()
  HTMLCanvasElement.prototype.getContext = getContext
})

const load = () => import('../src/palette.ts')

test('a token is read as rgb(), and a missing one falls back to its literal', async () => {
  tokens = { '--d-viz-ink': 'rgb(1,2,3)' }
  const { ink, surface } = await load()
  expect(ink('light')).toBe('rgb(1,2,3)')
  expect(surface('light')).toBe('#f5f6f8')
})

test.each([
  ['a light document', LIGHT_RAMP],
  ['a dark document', [...LIGHT_RAMP].reverse()],
])('recencyColor walks the ramp tokens of %s the way `mode` says', async (_name, ramp) => {
  setRamp(ramp)
  const { recencyColor } = await load()
  const [lightest, darkest] = [LIGHT_RAMP[0], LIGHT_RAMP[4]]
  expect([recencyColor(0, 'light'), recencyColor(1, 'light')]).toEqual([lightest, darkest])
  expect([recencyColor(0, 'dark'), recencyColor(1, 'dark')]).toEqual([darkest, lightest])
})
