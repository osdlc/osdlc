import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  luminance,
  observeTheme,
  parseRgb,
  readTerminalTheme,
  withAlpha,
} from '../src/core/theme.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('theme helpers', () => {
  it('parses rgb and rgba but not other notations', () => {
    expect(parseRgb('rgb(10, 20, 30)')).toEqual([10, 20, 30])
    expect(parseRgb('rgba(10 20 30 / 0.5)')).toEqual([10, 20, 30])
    expect(parseRgb('oklch(0.5 0.1 200)')).toBeUndefined()
  })

  it('re-expresses a colour with an alpha', () => {
    expect(withAlpha('rgb(29, 89, 216)', 0.3)).toBe('rgba(29, 89, 216, 0.3)')
    expect(withAlpha('oklch(0.5 0.1 200)', 0.3)).toBeUndefined()
  })

  it('tells a dark ground from a light one', () => {
    expect(luminance([14, 15, 18])).toBeLessThan(0.4)
    expect(luminance([255, 255, 255])).toBeGreaterThan(0.9)
  })
})

describe('observeTheme', () => {
  it('follows a system light/dark switch until it is stopped', () => {
    const scheme = new EventTarget()
    vi.stubGlobal('matchMedia', () => scheme)
    const onChange = vi.fn()
    const stop = observeTheme(onChange)
    scheme.dispatchEvent(new Event('change'))
    expect(onChange).toHaveBeenCalledTimes(1)
    stop()
    scheme.dispatchEvent(new Event('change'))
    expect(onChange).toHaveBeenCalledTimes(1)
  })
})

describe('a ground whose computed colour is not rgb()', () => {
  // A browser serializes the colour of `oklch()` as `oklch()`. jsdom has no canvas, so this one
  // paints each colour as the bytes a browser would read back.
  const painted: Record<string, number[]> = {
    transparent: [0, 0, 0, 0],
    'oklch(0.2 0 0)': [22, 22, 22, 255],
    'oklch(0.98 0 0)': [249, 249, 249, 255],
    'oklch(0.6 0.2 260)': [57, 119, 241, 255],
  }
  function stub(colours: Record<string, string>) {
    let fill = ''
    const context = {
      // As on a real canvas, a colour it cannot read changes nothing.
      set fillStyle(value: string) {
        if (value in painted) fill = value
      },
      clearRect() {},
      fillRect() {},
      getImageData: () => ({ data: painted[fill] }),
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never)
    vi.spyOn(globalThis, 'getComputedStyle').mockImplementation(
      (node) =>
        ({
          getPropertyValue: (token: string) => colours[token] ?? '',
          color: colours[/var\((.*)\)/.exec((node as HTMLElement).style.color)?.[1] ?? ''] ?? '',
        }) as CSSStyleDeclaration,
    )
  }

  it('goes by the page for a transparent ground, not by black', () => {
    stub({ '--terminal-background': 'rgba(0, 0, 0, 0)' })
    // The element the view reads is its own, inside the page that carries the class.
    const el = document.body.appendChild(document.createElement('div'))
    expect(readTerminalTheme(el).red).toBe('#e45649') // the light palette's
    document.documentElement.classList.add('dark')
    try {
      expect(readTerminalTheme(el).red).toBe('#f44747')
    } finally {
      document.documentElement.classList.remove('dark')
      el.remove()
    }
  })

  it('still picks the palette by its luminance, and tints the selection', async () => {
    vi.resetModules() // the canvas is cached per module
    const { readTerminalTheme: read } = await import('../src/core/theme.ts')
    stub({
      '--terminal-background': 'oklch(0.2 0 0)',
      '--terminal-cursor': 'oklch(0.6 0.2 260)',
    })
    expect(read()).toMatchObject({
      background: 'oklch(0.2 0 0)',
      red: '#f44747', // the dark palette's
      selectionBackground: 'rgba(57, 119, 241, 0.3)',
    })
    stub({ '--terminal-background': 'oklch(0.98 0 0)' })
    expect(read().red).toBe('#e45649') // the light palette's
  })

  it('goes by the class and the system scheme for a ground the canvas cannot read', async () => {
    vi.resetModules()
    const { readTerminalTheme: read } = await import('../src/core/theme.ts')
    // One module keeps one canvas context, and it last painted a dark ground.
    const colours = { '--terminal-background': 'oklch(0.2 0 0)' }
    stub(colours)
    expect(read().red).toBe('#f44747')
    colours['--terminal-background'] = 'color(unknown 1 1 1)'
    expect(read().red).toBe('#e45649')
  })

  it('uses the dark palette with no background token, on the black of xterm', () => {
    stub({})
    expect(readTerminalTheme()).toMatchObject({ red: '#f44747' })
    expect(readTerminalTheme().background).toBeUndefined()
  })
})
