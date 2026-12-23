#!/usr/bin/env bun
/**
 * Measures WCAG contrast ratios and sRGB fit for `--ds-*` color tokens across
 * every theme x mode, by loading the real tokens.css in a headless Chromium
 * and reading `getComputedStyle` — the same technique the ratios recorded as
 * comments in tokens.css were measured with.
 *
 * Every resolved color is additionally rasterized through a 1x1 canvas
 * (`ctx.fillStyle = <computed color>; ctx.getImageData(...)`), which forces
 * the browser's own sRGB gamut mapping — so a token whose declaration is
 * out-of-gamut (a raw `oklch()` literal outside sRGB) reports the color as
 * it actually PAINTS, not the unclamped math. `color-mix(in srgb, …)` over
 * two already-in-gamut sRGB colors cannot leave the gamut (it is a linear
 * interpolation of channel values already inside [0, 255]), so a new token
 * built that way cannot fail on gamut the way a fresh `oklch()` literal can.
 *
 * The rasterised alpha is kept, not dropped: a token declared with alpha is
 * composited over the colour it paints on before any luminance is taken, so
 * the ratio is the one on screen. The bottom of that stack is `--ds-bg-base`,
 * resolved per theme AND per mode, so a dark-mode row is never measured over a
 * light ground. A token the theme does not declare at all — the ground
 * included — is reported as UNDECLARED and fails the gate commands, rather
 * than being measured as the opaque black that `var(--typo)`'s
 * invalid-at-computed-value-time fallback rasterises to.
 *
 * Usage (run from packages/ts/ui; needs `pnpm install` at the repo root, Bun to run
 * the TypeScript, and a cached Playwright Chromium):
 *
 *   bun scripts/token-contrast-check.ts contrast <fgToken> <bgToken> [--large]
 *   bun scripts/token-contrast-check.ts surface <stateToken> <baseToken> <direction>
 *   bun scripts/token-contrast-check.ts status-ink
 *   bun scripts/token-contrast-check.ts dump <token...>
 *
 * `contrast` prints a ratio per theme x mode and fails (exit 1) under 4.5:1
 * (3:1 with --large). `surface` checks a state token (e.g. a press stop)
 * reads strictly darker (`direction=darker-in-light`) or lighter than a base
 * token, in the correct direction per mode, and is at least 1 sRGB unit away
 * (never identical — a state indistinguishable from its base is a defect).
 * `status-ink` is the fixed table for the four text-safe status inks
 * (`--ds-status-*-ink`): each on the page and elevated grounds, the hover
 * ground, its own soft tint (the ink at 10% over page and over elevated — what
 * a Nuxt UI soft badge paints), its raw status wash and the accent wash (a
 * selected row), all at 4.5:1. A theme that adds a status seed without its ink
 * fails here as UNDECLARED, and one whose ink is too pale fails on a ratio.
 * `dump` prints the raw resolved sRGB for a list of tokens, for eyeballing;
 * it reports an undeclared token as UNDECLARED but never fails, so it stays
 * usable for asking whether a token exists at all.
 *
 * `run()` is the whole command, browser included, as one call returning the
 * exit code — so a browser test can drive the real gate against the real
 * tokens.css instead of re-implementing its halves.
 */
// `@playwright/test`, not `playwright`: this package declares only the former,
// so a bare `playwright` import resolves to whatever hoisted copy is nearby. That
// can be a different version from the one the installed browser belongs to, and
// its launch dies with "Executable doesn't exist".
/* oxlint-disable no-console -- a command-line tool reports on stdout and stderr */
import { chromium } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import { compositeOver, contrastRatio, fromPixel, relativeLuminance, type Rgba } from '@osdlc/color'

import { BUILT_IN_THEME_IDS, type DsThemeBuiltIn } from '../app/composables/useAppearance'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const TOKENS_CSS_PATH = path.resolve(__dirname, '../app/assets/css/tokens.css')

type ThemeEntry = { id: string; theme?: DsThemeBuiltIn; flat?: 'hi' | 'lo' }

// Derived from BUILT_IN_THEME_IDS (useAppearance.ts) rather than hand-kept
// as a parallel array, so a theme added or renamed there is measured here
// automatically instead of silently going unmeasured. 'flat' expands to its
// two DsFlatColor sub-modes; 'default' additionally stands in for the
// bare default (un-attributed, absent data-theme) placed first below, so its
// entry is labelled "(explicit)" to distinguish the two.
const THEMES: ThemeEntry[] = [
  { id: 'default (absent)' },
  ...BUILT_IN_THEME_IDS.flatMap((id): ThemeEntry[] => {
    if (id === 'flat') {
      return [
        { id: 'flat-hi', theme: 'flat', flat: 'hi' },
        { id: 'flat-lo', theme: 'flat', flat: 'lo' },
      ]
    }
    if (id === 'default') {
      return [{ id: 'default (explicit)', theme: 'default' }]
    }
    return [{ id, theme: id }]
  }),
]
const MODES = ['light', 'dark'] as const
type Mode = (typeof MODES)[number]
/**
 * A rasterised pixel as the page hands it back: `[r, g, b, a]`, every entry
 * 0-255. This is `getImageData`'s layout and what crosses the Playwright
 * serialization boundary; `fromPixel` converts it to the canonical `Rgba` at
 * the edge, and everything downstream works in that.
 */
export type RGBA = [number, number, number, number]

/** One token as `resolveTokens` reads it out of the page. */
export type ResolvedToken = {
  /** The computed `background-color` of a probe painted with the token. */
  raw: string
  /** That colour rasterised: four channels, alpha included. */
  rgba: number[]
  /** The token's own computed value, or '' when the theme does not declare it. */
  declared: string
}

/**
 * The token every row is ultimately measured over: the window / page ground,
 * per theme AND per mode. Resolved for each row rather than assumed, because a
 * constant white would composite a translucent dark-mode surface over a colour
 * that is nowhere on screen — the same defect as measuring a translucent token
 * as opaque, one layer down.
 */
export const GROUND_TOKEN = '--ds-bg-base'

/**
 * Last-resort ground, for the one thing `--ds-bg-base` cannot be measured over:
 * itself. The harness page's own canvas is opaque white. Only a translucent
 * `--ds-bg-base` shows through to it.
 */
const PAGE_GROUND: Rgba = { r: 255, g: 255, b: 255, a: 1 }

/**
 * The tokens of `names` that the theme under test does not declare at all.
 *
 * `var(--typo)` is invalid at computed-value time, so the probe's
 * `background-color` falls back to its initial `rgba(0, 0, 0, 0)` — which,
 * rasterised, is indistinguishable from opaque black. A renamed or mistyped
 * token would otherwise be measured as pure black and certify ~21:1 PASS on
 * every row. The token's own computed value is the only honest signal.
 */
export function undeclaredTokens(
  resolved: Record<string, ResolvedToken>,
  names: string[],
): string[] {
  return names.filter((name) => (resolved[name]?.declared ?? '').trim() === '')
}

/**
 * The opaque page ground of the theme/mode a row was resolved under, or `null`
 * when that theme declares no ground token.
 *
 * The ground is a token like any other, so an undeclared one probes as the same
 * `rgba(0, 0, 0, 0)` every missing token does — which compositing would turn
 * into the harness page's opaque white, in dark mode too. Every row of that
 * theme would then be composited over a colour nowhere on screen, silently.
 * `null` is what makes the caller report it instead.
 */
export function pageGround(resolved: Record<string, ResolvedToken>): Rgba | null {
  const base = resolved[GROUND_TOKEN]
  if (base === undefined || base.declared.trim() === '') return null
  return compositeOver(fromPixel(base.rgba), PAGE_GROUND)
}

/** A token the caller has already confirmed was probed and declared. */
function readToken(resolved: Record<string, ResolvedToken>, token: string): ResolvedToken {
  const entry = resolved[token]
  if (entry === undefined) throw new Error(`internal: ${token} was never probed`)
  return entry
}

function usage(): number {
  console.error(
    'usage: token-contrast-check.ts contrast <fg> <bg> [--large]\n' +
      '       token-contrast-check.ts surface <state> <base> <darker-in-light|lighter-in-light>\n' +
      '       token-contrast-check.ts status-ink\n' +
      '       token-contrast-check.ts dump <token...>',
  )
  return 2
}

/**
 * Injected into the page: put `<html>` into one theme x mode combination.
 *
 * Serialized by `page.evaluate`, so it may close over nothing — its whole
 * input arrives as the one argument.
 */
export function applyThemeInPage(at: { theme: string | null; flat: string | null; dark: boolean }) {
  const html = document.documentElement
  html.className = at.dark ? 'dark' : ''
  if (at.theme) html.setAttribute('data-theme', at.theme)
  else html.removeAttribute('data-theme')
  if (at.flat) html.setAttribute('data-flat', at.flat)
  else html.removeAttribute('data-flat')
}

/**
 * Injected into the page: the gate's probe, and the only place a token's
 * on-screen colour is ever read.
 *
 * Three readings per token, off ONE element so a token declared under a nested
 * block is seen exactly where the probe sees it: the token's own computed value
 * (empty when the theme declares no such token), the probe's computed
 * `background-color`, and that colour rasterised through a 1x1 canvas — which
 * forces the browser's own sRGB gamut mapping, so an out-of-gamut declaration
 * reports as it PAINTS rather than as the unclamped math.
 *
 * Exported so a browser suite can drive this exact function rather than a copy
 * of it: what a browser hands back for `var(--typo)` is the premise the whole
 * gate rests on, and a copy can drift from the original without either half
 * noticing.
 *
 * Serialized by `page.evaluate`, so it may close over nothing.
 */
export function probeTokensInPage(tokens: string[]): Record<string, ResolvedToken> {
  const canvas = document.createElement('canvas')
  canvas.width = 1
  canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D

  const out: Record<string, ResolvedToken> = {}
  for (const token of tokens) {
    const probe = document.createElement('div')
    probe.style.backgroundColor = `var(${token})`
    document.body.appendChild(probe)
    const cs = getComputedStyle(probe)
    const declared = cs.getPropertyValue(token)
    const raw = cs.backgroundColor
    document.body.removeChild(probe)

    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = '#000'
    ctx.fillStyle = raw
    ctx.fillRect(0, 0, 1, 1)
    const px = ctx.getImageData(0, 0, 1, 1).data
    out[token] = { raw, rgba: Array.from(px.slice(0, 4)), declared }
  }
  return out
}

/** One row of a gate command: either a measurement, or the reason there is none. */
export type GradedRow =
  | { kind: 'undeclared'; missing: string[] }
  | { kind: 'contrast'; ratio: number; pass: boolean; fg: ResolvedToken; bg: ResolvedToken }
  | {
      kind: 'surface'
      ls: number
      lb: number
      pass: boolean
      state: ResolvedToken
      base: ResolvedToken
    }

/**
 * The tokens a row cannot be graded without: the pair under test, plus the page
 * ground everything is composited over.
 *
 * Checked, not assumed. An undeclared token probes as `rgba(0, 0, 0, 0)`, which
 * rasterises to the same channels as opaque black — a ~21:1 PASS against any
 * light surface for a token that is not there. And an undeclared GROUND would
 * silently composite every row of that theme over the harness page's white,
 * in dark mode too.
 */
function rowGaps(resolved: Record<string, ResolvedToken>, pair: string[]): string[] {
  const missing = undeclaredTokens(resolved, pair)
  if (pageGround(resolved) === null) missing.push(GROUND_TOKEN)
  return missing
}

/**
 * Grade `fg` over `bg`, both read as they paint: `bg` over the page ground,
 * then `fg` over that. With `tintWeight`, `fg` first paints at that weight over
 * `bg`, so the text is measured on a soft tint of itself.
 */
function gradePair(
  resolved: Record<string, ResolvedToken>,
  fg: string,
  bg: string,
  threshold: number,
  tintWeight?: number,
): GradedRow {
  const missing = rowGaps(resolved, [fg, bg])
  if (missing.length > 0) return { kind: 'undeclared', missing }

  const page = pageGround(resolved)!
  const fgToken = readToken(resolved, fg)
  const bgToken = readToken(resolved, bg)
  const fgColor = fromPixel(fgToken.rgba)
  const under = compositeOver(fromPixel(bgToken.rgba), page)
  const back =
    tintWeight === undefined
      ? under
      : compositeOver({ ...fgColor, a: fgColor.a * tintWeight }, under)
  const front = compositeOver(fgColor, back)
  const ratio = contrastRatio(front, back)
  return { kind: 'contrast', ratio, pass: ratio >= threshold, fg: fgToken, bg: bgToken }
}

/** Grade one theme x mode row of `contrast`. */
export function gradeContrast(
  resolved: Record<string, ResolvedToken>,
  fg: string,
  bg: string,
  threshold: number,
): GradedRow {
  return gradePair(resolved, fg, bg, threshold)
}

/** Grade one theme x mode row of `surface`. */
export function gradeSurface(
  resolved: Record<string, ResolvedToken>,
  state: string,
  base: string,
  stateWantsDarker: boolean,
): GradedRow {
  const missing = rowGaps(resolved, [state, base])
  if (missing.length > 0) return { kind: 'undeclared', missing }

  const ground = pageGround(resolved)!
  const stateToken = readToken(resolved, state)
  const baseToken = readToken(resolved, base)
  // A state token painted over its base, and the base over the page: both read
  // as they paint, not as their declared channels.
  const painted = compositeOver(fromPixel(baseToken.rgba), ground)
  const ls = relativeLuminance(compositeOver(fromPixel(stateToken.rgba), painted))
  const lb = relativeLuminance(painted)
  const distinct = Math.abs(ls - lb) > 0.0001 // any measurable luminance delta
  const correctDirection = stateWantsDarker ? ls < lb : ls > lb
  return {
    kind: 'surface',
    ls,
    lb,
    pass: distinct && correctDirection,
    state: stateToken,
    base: baseToken,
  }
}

/** The four text-safe status inks, each beside the raw status its wash is built from. */
export const STATUS_INKS = ['success', 'warning', 'error', 'info'].map((name) => ({
  ink: `--ds-status-${name}-ink`,
  wash: `--ds-status-${name}-wash`,
}))

/** Weight of the soft tint a Nuxt UI soft badge paints (`bg-success/10`). */
export const SOFT_TINT_WEIGHT = 0.1

/** A ground a status ink must clear, as a token or as the ink's own tint over one. */
export type InkGround = { label: string; token: string; tint?: boolean }

/** Every ground a status ink is measured on, for one ink and its wash token. */
export function inkGrounds(wash: string): InkGround[] {
  return [
    { label: 'base', token: '--ds-bg-base' },
    { label: 'elevated', token: '--ds-bg-elevated' },
    { label: 'hover', token: '--ds-bg-hover' },
    { label: 'soft tint on base', token: '--ds-bg-base', tint: true },
    { label: 'soft tint on elevated', token: '--ds-bg-elevated', tint: true },
    { label: 'status wash', token: wash },
    { label: 'accent wash', token: '--ds-accent-wash' },
  ]
}

/**
 * Grade one ink on one ground. A tint ground is the ink at
 * {@link SOFT_TINT_WEIGHT} over `ground.token`; any other is the token as it
 * paints over the page ground.
 */
export function gradeInkOnGround(
  resolved: Record<string, ResolvedToken>,
  ink: string,
  ground: InkGround,
  threshold: number,
): GradedRow {
  return gradePair(
    resolved,
    ink,
    ground.token,
    threshold,
    ground.tint ? SOFT_TINT_WEIGHT : undefined,
  )
}

function rowLabel(entry: ThemeEntry, mode: Mode): string {
  return `  ${entry.id.padEnd(28)} ${mode.padEnd(5)}`
}

/**
 * The whole gate: parse `argv`, measure every theme x mode, print, and return
 * the process exit code (0 pass, 1 fail, 2 bad usage).
 *
 * Exported so a suite can run the real command against the real tokens.css.
 * Everything the gate decides — probe, grading, the UNDECLARED path — is only
 * reachable through here, so a test that stops short of it pins nothing.
 */
export async function run(argv: string[]): Promise<number> {
  const [cmd, ...args] = argv
  if (!cmd || !['contrast', 'surface', 'status-ink', 'dump'].includes(cmd)) return usage()

  const css = readFileSync(TOKENS_CSS_PATH, 'utf8')
  // `channel: 'chromium'` pins the full Chromium build that `playwright install`
  // downloads, rather than the default `chrome-headless-shell` variant.
  const browser = await chromium.launch({ channel: 'chromium' })
  try {
    const page = await browser.newPage()
    await page.setContent(
      `<!doctype html><html><head><style>${css}</style></head><body></body></html>`,
    )

    async function resolveTokens(entry: ThemeEntry, mode: Mode, tokens: string[]) {
      await page.evaluate(applyThemeInPage, {
        theme: entry.theme ?? null,
        flat: entry.flat ?? null,
        dark: mode === 'dark',
      })
      return page.evaluate(probeTokensInPage, tokens)
    }

    let failed = false

    if (cmd === 'contrast') {
      const [fg, bg, ...rest] = args
      if (fg === undefined || bg === undefined) return usage()
      const large = rest.includes('--large')
      const threshold = large ? 3.0 : 4.5
      console.log(
        `\ncontrast(${fg}, ${bg})  threshold ${threshold}:1${large ? ' (large text/UI)' : ''}\n`,
      )
      for (const entry of THEMES) {
        for (const mode of MODES) {
          const resolved = await resolveTokens(entry, mode, [fg, bg, GROUND_TOKEN])
          const row = gradeContrast(resolved, fg, bg, threshold)
          if (row.kind === 'undeclared') {
            failed = true
            console.log(
              `${rowLabel(entry, mode)} ${'—'.padStart(6)}     UNDECLARED   ${row.missing.join(' ')}`,
            )
            continue
          }
          if (row.kind !== 'contrast') continue
          if (!row.pass) failed = true
          console.log(
            `${rowLabel(entry, mode)} ${row.ratio.toFixed(2).padStart(6)}:1  ${row.pass ? 'PASS' : 'FAIL'}` +
              `   ${fg}=${row.fg.raw}  ${bg}=${row.bg.raw}`,
          )
        }
      }
    }

    if (cmd === 'surface') {
      const [state, base, direction] = args
      if (state === undefined || base === undefined) return usage()
      if (direction !== 'darker-in-light' && direction !== 'lighter-in-light') {
        console.error('direction must be "darker-in-light" or "lighter-in-light"')
        return 2
      }
      console.log(`\nsurface(${state} vs ${base}, ${direction})\n`)
      for (const entry of THEMES) {
        for (const mode of MODES) {
          const resolved = await resolveTokens(entry, mode, [state, base, GROUND_TOKEN])
          const stateWantsDarker =
            direction === 'darker-in-light' ? mode === 'light' : mode === 'dark'
          const row = gradeSurface(resolved, state, base, stateWantsDarker)
          if (row.kind === 'undeclared') {
            failed = true
            console.log(`${rowLabel(entry, mode)} UNDECLARED   ${row.missing.join(' ')}`)
            continue
          }
          if (row.kind !== 'surface') continue
          if (!row.pass) failed = true
          console.log(
            `${rowLabel(entry, mode)} L(${state})=${row.ls.toFixed(4)} L(${base})=${row.lb.toFixed(4)}` +
              `  ${row.pass ? 'PASS' : 'FAIL'}   ${state}=${row.state.raw}  ${base}=${row.base.raw}`,
          )
        }
      }
    }

    if (cmd === 'status-ink') {
      console.log(`\nstatus-ink  threshold 4.5:1\n`)
      for (const entry of THEMES) {
        for (const mode of MODES) {
          for (const { ink, wash } of STATUS_INKS) {
            for (const ground of inkGrounds(wash)) {
              const resolved = await resolveTokens(entry, mode, [ink, ground.token, GROUND_TOKEN])
              const row = gradeInkOnGround(resolved, ink, ground, 4.5)
              if (row.kind === 'undeclared') {
                failed = true
                console.log(
                  `${rowLabel(entry, mode)} ${ink} on ${ground.label}: UNDECLARED   ${row.missing.join(' ')}`,
                )
                continue
              }
              if (row.kind !== 'contrast') continue
              if (!row.pass) failed = true
              console.log(
                `${rowLabel(entry, mode)} ${ink} on ${ground.label}: ${row.ratio.toFixed(2)}:1  ${row.pass ? 'PASS' : 'FAIL'}`,
              )
            }
          }
        }
      }
    }

    if (cmd === 'dump') {
      const tokens = args
      if (tokens.length === 0) return usage()
      console.log(`\ndump(${tokens.join(', ')})\n`)
      for (const entry of THEMES) {
        for (const mode of MODES) {
          const resolved = await resolveTokens(entry, mode, tokens)
          // Reported, not failed: `dump` is the command you reach for when you
          // are unsure a token exists, and the THEMES matrix varies
          // theme/mode/flat only — a token declared solely under some other
          // combination is unmeasurable here and must still be askable about.
          // `contrast`, `surface` and `status-ink` are the gates, and they do fail.
          const missing = new Set(undeclaredTokens(resolved, tokens))
          const line = tokens
            .map((t) => `${t}=${missing.has(t) ? 'UNDECLARED' : readToken(resolved, t).raw}`)
            .join('  ')
          console.log(`${rowLabel(entry, mode)} ${line}`)
        }
      }
    }

    return failed ? 1 : 0
  } finally {
    await browser.close()
  }
}

// Runs the gate only when this file IS the program — compared by resolved path
// rather than `import.meta.main`, which a runner that does not define it leaves
// undefined, turning the gate into a silent exit-0 no-op. False when a suite
// imports `run` and drives the gate itself.
const invokedDirectly =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) process.exit(await run(process.argv.slice(2)))
