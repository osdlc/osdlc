/**
 * One test per story and theme: open the story, run axe-core over the page
 * (./a11y-scan.ts), and fail on any WCAG 2.2 A or AA violation unless the story
 * sets `parameters.a11y.test: 'todo'`. A story with
 * `parameters.screenshot.skip` is skipped here too.
 *
 * Run through `story-shots --a11y`, never directly: the container installs
 * axe-core next to Playwright and sets the environment this file reads.
 */
import { expect, test } from '@playwright/test'
import { scanStory } from './a11y-scan.ts'
import {
  isNarrowOnly,
  NARROW_VIEWPORT,
  openStory,
  preparePage,
  storyRunEnv,
  THEMES,
} from './story.ts'

const { settleMs, ids } = storyRunEnv('--a11y')

for (const id of ids) {
  for (const theme of THEMES) {
    test(`${id} ${theme}`, async ({ page, baseURL }) => {
      await preparePage(page)
      if (isNarrowOnly(id)) await page.setViewportSize(NARROW_VIEWPORT)
      // With `test: 'error'` the addon runs axe in the story itself and a
      // violation marks the story failed, so take the error and scan anyway:
      // the report still lists what failed.
      let storyError: string | null = null
      const shot = await openStory(page, baseURL!, id, theme, {
        settleMs,
        onStoryError: (message) => (storyError = message),
      })
      test.skip(!!shot.skip, shot.skip)
      const violations = await scanStory(page, id, theme)
      test.skip(violations === null, 'parameters.a11y.test is off')
      expect(violations, 'WCAG A/AA violations').toEqual([])
      // A todo story is not failed for violations, but a story that errors is.
      expect(storyError, 'story error').toBeNull()
    })
  }
}
