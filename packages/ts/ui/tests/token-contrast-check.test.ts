// @vitest-environment node
// Pure grading maths, no DOM. (Importing the gate pulls in @playwright/test, which makes the
// happy-dom environment attempt a request to its default localhost:3000 origin and crash.)
/**
 * The grading half of the token contrast gate — everything that runs on the
 * readings `probeTokensInPage` takes out of the browser, with no browser
 * needed. Both defects covered here are ways the gate used to certify a PASS
 * for something nobody can see: an alpha it dropped, and a token that is not
 * there.
 *
 * The other half — that the probe reads what these fixtures assume, and that
 * the commands still route every row through these functions — is pinned by
 * tests/e2e/token-contrast-check.e2e.ts, which drives the real gate.
 */
import { describe, expect, test } from 'vitest'

import {
  gradeContrast,
  gradeInkOnGround,
  gradeSurface,
  inkGrounds,
  GROUND_TOKEN,
  pageGround,
  undeclaredTokens,
  type RGBA,
  type ResolvedToken,
} from '../scripts/token-contrast-check'

const WHITE: RGBA = [255, 255, 255, 255]
const BLACK: RGBA = [0, 0, 0, 255]
/** `--ds-border-strong` under [data-theme='contrast'] light: #000 at 67%. */
const TRANSLUCENT_BORDER: RGBA = [0, 0, 0, 171]
/** `--ds-bg-base` in dark mode — the page ground a dark-mode row measures on. */
const DARK_GROUND: RGBA = [26, 27, 32, 255]

/** A declared token painted the given rasterised colour. */
function token(rgba: RGBA, declared = 'declared'): ResolvedToken {
  return { raw: `rgba(${rgba.join(', ')})`, rgba, declared }
}

/** The ratio `gradeContrast` measures for a fg/bg pair over a page ground. */
function ratioOf(fg: RGBA, bg: RGBA, ground: RGBA): number {
  const row = gradeContrast(
    { '--fg': token(fg), '--bg': token(bg), [GROUND_TOKEN]: token(ground) },
    '--fg',
    '--bg',
    4.5,
  )
  if (row.kind !== 'contrast') throw new Error(`expected a contrast row, got ${row.kind}`)
  return row.ratio
}

// The compositing itself is @osdlc/color's; what these pin is that grading
// still routes every reading through it rather than measuring raw channels.
describe('the ratio a row is graded on', () => {
  test('a translucent foreground is measured as it paints', () => {
    // Measured with the alpha dropped this is pure black on white — a perfect
    // 21:1 for a border that renders as mid-grey.
    expect(ratioOf(TRANSLUCENT_BORDER, WHITE, WHITE)).toBeCloseTo(7.57, 1)
  })

  test('a translucent background is composited over the page ground first', () => {
    // A half-transparent black surface on the white page is mid-grey, so black
    // text on it is much weaker than black-on-black-surface would suggest.
    const ratio = ratioOf(BLACK, [0, 0, 0, 128], WHITE)
    expect(ratio).toBeGreaterThan(1)
    expect(ratio).toBeLessThan(6)
  })

  test('the ground is the mode being measured, not a constant', () => {
    // A half-transparent white surface reads near-white on the light page and
    // mid-grey on the dark one, so black text on it is a different ratio in
    // each mode. A hardcoded white ground reports the light answer for both.
    const translucentSurface: RGBA = [255, 255, 255, 128]

    expect(ratioOf(BLACK, translucentSurface, WHITE)).toBeGreaterThan(15)
    expect(ratioOf(BLACK, translucentSurface, DARK_GROUND)).toBeLessThan(10)
  })

  test('opaque pairs are unaffected by the ground', () => {
    expect(ratioOf(BLACK, WHITE, WHITE)).toBeCloseTo(21, 1)
    expect(ratioOf(BLACK, WHITE, DARK_GROUND)).toBeCloseTo(21, 1)
    expect(ratioOf(WHITE, WHITE, WHITE)).toBeCloseTo(1, 5)
  })
})

// What the browser hands back for `var(--typo)`: invalid at computed-value
// time, so `background-color` is its initial `rgba(0, 0, 0, 0)` — which,
// measured as opaque, is pure black and passes every threshold there is.
const missing: ResolvedToken = { raw: 'rgba(0, 0, 0, 0)', rgba: [0, 0, 0, 0], declared: '' }
const present: ResolvedToken = {
  raw: 'rgb(250, 250, 250)',
  rgba: [250, 250, 250, 255],
  declared: ' #fafafa ',
}

describe('pageGround', () => {
  test('an undeclared ground is reported, not taken as the harness page', () => {
    // The ground every row is composited over is a token like any other, and
    // an undeclared one probes identically to any other missing token. Read as
    // opaque it becomes the harness page's white, in dark mode too — so every
    // row of that theme would be measured over a colour nowhere on screen,
    // with no UNDECLARED line to say so.
    expect(pageGround({ [GROUND_TOKEN]: missing })).toBeNull()
    expect(pageGround({})).toBeNull()
  })

  test('a declared ground is the colour it paints', () => {
    expect(pageGround({ [GROUND_TOKEN]: present })).toEqual({ r: 250, g: 250, b: 250, a: 1 })
    // Translucent: composited over the harness page's own opaque white.
    expect(
      pageGround({
        [GROUND_TOKEN]: { raw: 'rgba(0, 0, 0, 0.5)', rgba: [0, 0, 0, 128], declared: '#0008' },
      }),
    ).toEqual({ r: 127, g: 127, b: 127, a: 1 })
  })
})

describe('undeclaredTokens', () => {
  test('a token the theme does not declare is reported, not measured', () => {
    const resolved = { '--ds-text-mutted': missing, '--ds-bg-surface': present }
    expect(undeclaredTokens(resolved, ['--ds-text-mutted', '--ds-bg-surface'])).toEqual([
      '--ds-text-mutted',
    ])
  })

  test('a fully declared pair reports nothing', () => {
    expect(undeclaredTokens({ '--a': present, '--b': present }, ['--a', '--b'])).toEqual([])
  })
})

// The grading the gate commands run per theme x mode row. `run()` does
// nothing with a row but format it, so this is where a row's verdict is
// decided — and tests/e2e/token-contrast-check.e2e.ts drives the real `run()`
// over the real tokens.css to pin that these are still what it calls.
describe('gradeContrast', () => {
  const ground: ResolvedToken = {
    raw: 'rgb(255, 255, 255)',
    rgba: [255, 255, 255, 255],
    declared: '#fff',
  }
  const ink: ResolvedToken = { raw: 'rgb(0, 0, 0)', rgba: [0, 0, 0, 255], declared: '#000' }

  test('an undeclared foreground is reported, not measured', () => {
    const row = gradeContrast(
      { '--fg': missing, '--bg': ground, [GROUND_TOKEN]: ground },
      '--fg',
      '--bg',
      4.5,
    )

    // Measured as the opaque black its `rgba(0, 0, 0, 0)` rasterises to, this
    // row is 21:1 against white and prints PASS for a token that is not there.
    expect(row).toEqual({ kind: 'undeclared', missing: ['--fg'] })
  })

  test('an undeclared ground is reported even when the pair is fine', () => {
    const row = gradeContrast(
      { '--fg': ink, '--bg': ground, [GROUND_TOKEN]: missing },
      '--fg',
      '--bg',
      4.5,
    )

    expect(row).toEqual({ kind: 'undeclared', missing: [GROUND_TOKEN] })
  })

  test('a declared pair is measured against the threshold', () => {
    const row = gradeContrast(
      { '--fg': ink, '--bg': ground, [GROUND_TOKEN]: ground },
      '--fg',
      '--bg',
      4.5,
    )

    expect(row.kind).toBe('contrast')
    if (row.kind !== 'contrast') return
    expect(row.ratio).toBeCloseTo(21, 1)
    expect(row.pass).toBe(true)
  })
})

describe('gradeSurface', () => {
  const base: ResolvedToken = {
    raw: 'rgb(255, 255, 255)',
    rgba: [255, 255, 255, 255],
    declared: '#fff',
  }
  const darker: ResolvedToken = {
    raw: 'rgb(230, 230, 230)',
    rgba: [230, 230, 230, 255],
    declared: '#e6e6e6',
  }

  test('an undeclared state token is reported, not measured', () => {
    const row = gradeSurface(
      { '--state': missing, '--base': base, [GROUND_TOKEN]: base },
      '--state',
      '--base',
      true,
    )

    expect(row).toEqual({ kind: 'undeclared', missing: ['--state'] })
  })

  test('a state darker than its base passes when darker is what was asked for', () => {
    const resolved = { '--state': darker, '--base': base, [GROUND_TOKEN]: base }

    expect(gradeSurface(resolved, '--state', '--base', true)).toMatchObject({ pass: true })
    expect(gradeSurface(resolved, '--state', '--base', false)).toMatchObject({ pass: false })
  })
})

describe('gradeInkOnGround', () => {
  const ground: ResolvedToken = token(WHITE)
  const resolved = (ink: RGBA, over: RGBA = WHITE): Record<string, ResolvedToken> => ({
    '--ink': token(ink),
    '--over': token(over),
    [GROUND_TOKEN]: ground,
  })

  test('a plain ground is the token as it paints', () => {
    const row = gradeInkOnGround(resolved(BLACK), '--ink', { label: 'x', token: '--over' }, 4.5)

    expect(row.kind).toBe('contrast')
    if (row.kind !== 'contrast') return
    expect(row.ratio).toBeCloseTo(21, 1)
    expect(row.pass).toBe(true)
  })

  test('a soft tint darkens the ground under a pale ink, so the same ink scores lower', () => {
    // #2c8d57 is a green that clears 4.5:1 on white and not on its own 10% tint.
    const green: RGBA = [44, 141, 87, 255]
    const plain = gradeInkOnGround(resolved(green), '--ink', { label: 'x', token: '--over' }, 4.5)
    const tinted = gradeInkOnGround(
      resolved(green),
      '--ink',
      { label: 'x', token: '--over', tint: true },
      4.5,
    )

    if (plain.kind !== 'contrast' || tinted.kind !== 'contrast') throw new Error('not graded')
    expect(tinted.ratio).toBeLessThan(plain.ratio)
  })

  test('an undeclared ink is reported, not measured as black', () => {
    const row = gradeInkOnGround(
      { ...resolved(BLACK), '--ink': missing },
      '--ink',
      { label: 'x', token: '--over' },
      4.5,
    )

    expect(row).toEqual({ kind: 'undeclared', missing: ['--ink'] })
  })

  test('every ink is measured on the page, elevated, hover, tint and wash grounds', () => {
    const labels = inkGrounds('--ds-status-info-wash').map((g) => g.label)

    expect(labels).toEqual([
      'base',
      'elevated',
      'hover',
      'soft tint on base',
      'soft tint on elevated',
      'status wash',
      'accent wash',
    ])
  })
})
