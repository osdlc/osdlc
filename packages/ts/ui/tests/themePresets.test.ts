/**
 * The default theme's two spellings in tokens.css: the bare `:root` / `.dark` blocks, and the
 * `data-theme='default'` blocks a subtree opts into. A picker card that states the attribute shows
 * the default only while the second repeats the first.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

import { BUILT_IN_THEME_IDS } from '../app/composables/useAppearance'

const css = readFileSync(join(import.meta.dirname, '../app/assets/css/tokens.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
)

/** The declarations of the first block whose whole selector is `selector`. */
function block(selector: string): Map<string, string> {
  const start = css.indexOf(`\n  ${selector} {`)
  if (start < 0) return new Map()
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start))
  return new Map(
    body
      .split(';')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => [
        line.slice(0, line.indexOf(':')),
        line
          .slice(line.indexOf(':') + 1)
          .replace(/\s+/g, ' ')
          .trim(),
      ]),
  )
}

/** The seeds a theme covers (docs/guide/theme-authoring.md §1), and what rides with the status ones. */
const COLOUR = /^--ds-(bg-|text-|border|accent|status-|wallpaper|warning-fill)/

describe('theme presets', () => {
  test('every built-in theme has a light and a dark block a subtree can match', () => {
    for (const id of BUILT_IN_THEME_IDS) {
      expect(block(`[data-theme='${id}']`).size, id).toBeGreaterThan(0)
      expect(block(`.dark[data-theme='${id}']`).size, id).toBeGreaterThan(0)
    }
  })

  test.each([
    [':root', "[data-theme='default']"],
    ['.dark', ".dark[data-theme='default']"],
  ])("the default's explicit block repeats the colour seeds of %s", (bare, explicit) => {
    const colours = (from: Map<string, string>) =>
      Object.fromEntries([...from].filter(([name]) => COLOUR.test(name)).sort())
    expect(Object.keys(colours(block(bare))).length).toBeGreaterThanOrEqual(26)
    expect(colours(block(explicit))).toEqual(colours(block(bare)))
  })

  test("the default's sunken dark stage reaches a subtree that states the default", () => {
    expect(block('.dark:not([data-theme])').get('--ds-main-bg')).toBe('var(--ds-bg-stage)')
    expect(block(".dark[data-theme='default']").get('--ds-main-bg')).toBe('var(--ds-bg-stage)')
  })
})
