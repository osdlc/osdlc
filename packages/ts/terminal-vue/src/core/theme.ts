/**
 * Terminal colours from the `--terminal-*` CSS custom properties, read live.
 *
 * The four chrome slots (background, foreground, cursor, selection) come from
 * tokens, so a theme or light/dark switch restyles every terminal. The 16 ANSI
 * colours do not: a program that prints `ESC[31m` expects red back, and `git
 * diff` and every test runner depend on that, so the palette is a fixed pair
 * (VS Code dark, One Light) chosen by whether the resolved ground is dark.
 */
import type { ITheme } from '@xterm/xterm'

export const CHROME_TOKENS = {
  background: '--terminal-background',
  foreground: '--terminal-foreground',
  cursor: '--terminal-cursor',
} as const

const SELECTION_ALPHA = 0.3

const DARK_ANSI = {
  black: '#1e1e1e',
  red: '#f44747',
  green: '#6a9955',
  yellow: '#d7ba7d',
  blue: '#569cd6',
  magenta: '#c586c0',
  cyan: '#4ec9b0',
  white: '#d4d4d4',
  brightBlack: '#808080',
  brightRed: '#f44747',
  brightGreen: '#6a9955',
  brightYellow: '#d7ba7d',
  brightBlue: '#569cd6',
  brightMagenta: '#c586c0',
  brightCyan: '#4ec9b0',
  brightWhite: '#ffffff',
} as const satisfies ITheme

const LIGHT_ANSI = {
  black: '#383a42',
  red: '#e45649',
  green: '#50a14f',
  yellow: '#c18401',
  blue: '#4078f2',
  magenta: '#a626a4',
  cyan: '#0184bc',
  white: '#fafafa',
  brightBlack: '#a0a1a7',
  brightRed: '#e45649',
  brightGreen: '#50a14f',
  brightYellow: '#c18401',
  brightBlue: '#4078f2',
  brightMagenta: '#a626a4',
  brightCyan: '#0184bc',
  brightWhite: '#ffffff',
} as const satisfies ITheme

/** `rgb(r, g, b)` / `rgba(...)` channels, or undefined for any other notation. */
export function parseRgb(color: string): [number, number, number] | undefined {
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(color.trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined
}

/** `rgba(…, 0)`: what a browser serializes `transparent` as. */
const TRANSPARENT = /^rgba\([^,]+,[^,]+,[^,]+,\s*0(?:\.0*)?\s*\)$/

let pixel: CanvasRenderingContext2D | null | undefined

/**
 * The sRGB channels of any computed colour. A browser serializes `oklch()`,
 * `lab()` and most `color-mix()` colours as `oklch()`, `lab()` or `color()`, not
 * as `rgb()`, so those are painted on one canvas pixel and read back. Undefined
 * for a fully transparent colour, and where there is no canvas.
 */
export function toRgb(color: string): [number, number, number] | undefined {
  if (TRANSPARENT.test(color)) return undefined
  const parsed = parseRgb(color)
  if (parsed) return parsed
  if (pixel === undefined) {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    pixel = canvas.getContext('2d', { willReadFrequently: true }) ?? null
  }
  if (!pixel) return undefined
  pixel.clearRect(0, 0, 1, 1)
  // A value the canvas cannot read leaves `fillStyle` as it was: transparent.
  pixel.fillStyle = 'transparent'
  pixel.fillStyle = color
  pixel.fillRect(0, 0, 1, 1)
  const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data
  return a ? [r!, g!, b!] : undefined
}

export function withAlpha(color: string, alpha: number): string | undefined {
  const c = toRgb(color)
  return c ? `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${alpha})` : undefined
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function luminance([r, g, b]: [number, number, number]): number {
  const lin = (v: number) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/**
 * The computed colour of a token, as the browser serializes it (`rgb()`, or
 * `oklch()`, `color()` and the like for a colour given in such a notation), or
 * undefined when the token is not declared at `root`. A probe element is the
 * way to resolve it: `getPropertyValue` returns the token's source text, which
 * may be a `var()` chain or `color-mix()` rather than a colour.
 *
 * @experimental
 */
export function resolveToken(root: HTMLElement, token: string): string | undefined {
  const declared = getComputedStyle(root).getPropertyValue(token).trim()
  if (!declared) return undefined
  const probe = root.ownerDocument.createElement('span')
  probe.style.color = `var(${token})`
  probe.style.display = 'none'
  root.appendChild(probe)
  const resolved = getComputedStyle(probe).color
  probe.remove()
  return resolved || undefined
}

/**
 * The terminal theme for the cascade at `root` (default `<html>`).
 *
 * @experimental
 */
export function readTerminalTheme(root: HTMLElement = document.documentElement): ITheme {
  const background = resolveToken(root, CHROME_TOKENS.background)
  const foreground = resolveToken(root, CHROME_TOKENS.foreground)
  const cursor = resolveToken(root, CHROME_TOKENS.cursor)
  const ground = background ? toRgb(background) : undefined
  // With no background token the ground is xterm's own, which is black. One whose
  // luminance cannot be read (transparent) shows the page, so the page's scheme decides.
  const dark = !background
    ? true
    : ground
      ? luminance(ground) < 0.4
      : root.closest('.dark') !== null ||
        (typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches)
  const theme: ITheme = { ...(dark ? DARK_ANSI : LIGHT_ANSI) }
  if (background) theme.background = background
  if (foreground) theme.foreground = foreground
  if (cursor) {
    theme.cursor = cursor
    if (background) theme.cursorAccent = background
    const selection = withAlpha(cursor, SELECTION_ALPHA)
    if (selection) theme.selectionBackground = selection
  }
  return theme
}

const WATCHED_ATTRIBUTES = ['class', 'data-theme', 'style']

/**
 * Calls `onChange` when `root`'s theme attributes change, or the system switches between light and
 * dark (which `tokens.css` follows with a media query). Returns the unsubscribe.
 *
 * @experimental
 */
export function observeTheme(
  onChange: () => void,
  root: HTMLElement = document.documentElement,
): () => void {
  const observer = new MutationObserver(() => onChange())
  observer.observe(root, { attributes: true, attributeFilter: WATCHED_ATTRIBUTES })
  const scheme =
    typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : undefined
  const onScheme = () => onChange()
  scheme?.addEventListener('change', onScheme)
  return () => {
    observer.disconnect()
    scheme?.removeEventListener('change', onScheme)
  }
}
