/**
 * One test per story and theme: open the story, shoot the viewport, compare it
 * with the committed baseline. A story with `parameters.screenshot.narrow`
 * is shot a second time at the narrow viewport.
 *
 * With `WITH_A11Y` set (`--with-a11y`), axe-core scans the same page after the
 * shot and before the narrow one, as `--a11y` would (./a11y-scan.ts). Its
 * injected script cannot touch a shot: the narrow shot loads the page again.
 *
 * Run through the `story-shots` command, never directly: the baselines are Linux PNGs
 * made in the Playwright container, and the script sets the environment this
 * file reads.
 */
import { appendFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { scanStory } from './a11y-scan.ts'
import {
  isNarrowOnly,
  NARROW_VIEWPORT,
  openStory,
  preparePage,
  storyRunEnv,
  THEMES,
} from './story.ts'

const { settleMs, ids } = storyRunEnv()
const openOptions = { settleMs }
const withA11y = !!process.env.WITH_A11Y

// Each baseline this run shoots, one name per line, so --update can delete the
// baselines of stories that are gone. Workers append short lines, which do not
// interleave.
const shotsList = process.env.SHOTS_LIST
const shoot = async (page: Page, name: string) => {
  await expect(page).toHaveScreenshot(name)
  if (shotsList) appendFileSync(shotsList, `${name}\n`)
}

for (const id of ids) {
  for (const theme of THEMES) {
    test(`${id} ${theme}`, async ({ page, baseURL }) => {
      const pageErrors: string[] = []
      page.on('pageerror', (err) => pageErrors.push(err.message))
      await preparePage(page)

      if (isNarrowOnly(id)) await page.setViewportSize(NARROW_VIEWPORT)
      // A story that errors is not shot, but `--with-a11y` still scans it: with
      // `test: 'error'` the addon fails a story for its violations.
      const storyErrors: string[] = []
      const params = await openStory(
        page,
        baseURL!,
        id,
        theme,
        withA11y ? { settleMs, onStoryError: (message) => storyErrors.push(message) } : openOptions,
      )
      test.skip(!!params.skip, params.skip)
      try {
        if (storyErrors.length > 0) throw new Error(storyErrors.join('\n'))
        // A shot of a crashed story is worse than none, and in update mode the
        // shot would already be written as a baseline.
        expect(pageErrors, 'page errors').toEqual([])
        await shoot(page, `${id}--${theme}.png`)
      } finally {
        if (withA11y) {
          const seen = pageErrors.length
          // Soft: the test fails, and the narrow shot is still taken. A scan that
          // throws is soft too, so it cannot hide the error of the shot.
          try {
            const violations = await scanStory(page, id, theme)
            expect.soft(violations ?? [], 'WCAG A/AA violations').toEqual([])
          } catch (error) {
            expect.soft(String(error), 'accessibility scan error').toBe('')
          }
          // The scan keeps the page open longer than the check does. An error in
          // that time must not fail the narrow shot, which loads the page again.
          pageErrors.length = seen
        }
      }

      if (params.narrow && !isNarrowOnly(id)) {
        await page.setViewportSize(NARROW_VIEWPORT)
        await openStory(page, baseURL!, id, theme, openOptions)
        expect(pageErrors, 'page errors').toEqual([])
        await shoot(page, `${id}--${theme}--narrow.png`)
      }
    })
  }
}
