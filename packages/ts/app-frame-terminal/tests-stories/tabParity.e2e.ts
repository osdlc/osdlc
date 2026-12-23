/**
 * Terminal tabs take the notes strip's verbs (`terminal/Module`, story
 * `InFrameDesktop`, against a real shell): the frame's move, close and reopen
 * chords from a focused terminal, the strip's close button, and a reopen that
 * starts a new shell in the closed tab's directory with its title. With
 * `TAB_PARITY_SHOTS=1` each step writes a screenshot to
 * `docs/screenshots/tab-parity/`.
 */
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { openStory, preparePage } from '@osdlc/story-harness/playwright'
import { startDevServer, type DevServer } from './devServer.ts'
import { bufferText, expectBufferToContain } from './helpers.ts'

let server: DevServer
test.beforeAll(async () => {
  server = await startDevServer()
})
test.afterAll(async () => {
  await server.stop()
})

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
const SHOTS = join(import.meta.dirname, '../docs/screenshots/tab-parity')

async function openFrame(page: Page, baseURL: string | undefined): Promise<void> {
  await preparePage(page, { clock: false })
  await page.addInitScript(
    (dev) => {
      ;(window as unknown as { __TERMINAL_DEV: unknown }).__TERMINAL_DEV = dev
      localStorage.setItem('osdlc.terminal.settings.v1', JSON.stringify({ defaultProfile: 'sh' }))
    },
    { baseUrl: server.baseUrl, token: server.token },
  )
  await openStory(page, baseURL!, 'terminal-module--in-frame-desktop', 'light', { settleMs: 0 })
}

const titles = (page: Page) =>
  page.evaluate(() => (window as unknown as { __module: { titles(): string[] } }).__module.titles())

/**
 * Name the focused shell's tab and report its directory, as a shell prompt
 * would (OSC 0, OSC 7). A plain prompt keeps the machine's name out of the shots.
 */
async function nameTab(page: Page, title: string, dir: string): Promise<void> {
  await expectBufferToContain(page, '$ ')
  await page.keyboard.type(
    `PS1='$ '; cd ${dir} && printf '\\033]0;${title}\\007\\033]7;file://localhost%s\\007' "$PWD" && clear`,
  )
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await titles(page)).includes(title)).toBe(true)
}

async function shoot(page: Page, name: string): Promise<void> {
  if (!process.env['TAB_PARITY_SHOTS']) return
  await page.getByTestId('terminal-panel').screenshot({ path: join(SHOTS, `${name}.png`) })
}

test('move, close and reopen terminal tabs as document tabs', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 520 })
  await openFrame(page, baseURL)
  await page.keyboard.press('Control+Backquote')
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused()
  await nameTab(page, 'alpha', '/')
  for (const [title, dir] of [
    ['beta', '/tmp'],
    ['gamma', '/usr'],
  ] as const) {
    await page.getByTestId('terminal-new').click()
    await expect(page.locator('.xterm-helper-textarea:focus')).toHaveCount(1)
    await nameTab(page, title, dir)
  }
  expect(await titles(page)).toEqual(['alpha', 'beta', 'gamma'])
  await shoot(page, 'three-tabs--after')

  // ⇧⌘← from the focused terminal moves its tab.
  await page.keyboard.press(`${MOD}+Shift+ArrowLeft`)
  await expect.poll(() => titles(page)).toEqual(['alpha', 'gamma', 'beta'])
  await shoot(page, 'move-left')

  // ⌘W closes it; the tab to its right takes over.
  await page.keyboard.press(`${MOD}+w`)
  await expect.poll(() => titles(page)).toEqual(['alpha', 'beta'])
  await expect(page.getByTestId('terminal-tab-1')).toHaveAttribute('aria-selected', 'true')
  await shoot(page, 'close-chord')

  // ⇧⌘T reopens it where it was: a new shell in /usr, titled gamma.
  await page.keyboard.press(`${MOD}+Shift+t`)
  await expect.poll(() => titles(page)).toEqual(['alpha', 'gamma', 'beta'])
  await expect(page.getByTestId('terminal-tab-1')).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('.xterm-helper-textarea:focus')).toHaveCount(1)
  await expectBufferToContain(page, '$ ')
  await page.keyboard.type("PS1='$ '; clear; pwd")
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await bufferText(page)).split('\n').includes('/usr')).toBe(true)
  await shoot(page, 'reopen')

  // The strip's close button closes a tab too.
  await page.getByTestId('terminal-tab-close-0').click()
  await expect.poll(() => titles(page)).toEqual(['gamma', 'beta'])
  await shoot(page, 'close-button')
})
