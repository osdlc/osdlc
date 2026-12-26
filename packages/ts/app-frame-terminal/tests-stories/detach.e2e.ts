/**
 * Moving the terminal to a second browser window and back (`terminal/Detach`): two live pages, the
 * frame's real protocol between them and a real shell. Also a shell that exits, in a real split.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { openStory, preparePage } from '@osdlc/story-harness/playwright'
import { startDevServer, type DevServer } from './devServer.ts'
import { expectBufferToContain, expectPrompt, focusTerminal } from './helpers.ts'

let server: DevServer
test.beforeAll(async () => {
  server = await startDevServer()
})
test.afterAll(async () => {
  await server.stop()
})

/** The main window with one terminal, which has printed `mark-42`. */
async function openMain(context: BrowserContext, page: Page, baseURL: string | undefined) {
  await context.addInitScript(
    (dev) => {
      ;(window as unknown as { __TERMINAL_DEV: unknown }).__TERMINAL_DEV = dev
      localStorage.setItem('osdlc.terminal.settings.v1', JSON.stringify({ defaultProfile: 'sh' }))
    },
    { baseUrl: server.baseUrl, token: server.token },
  )
  await preparePage(page, { clock: false })
  await openStory(page, baseURL!, 'terminal-detach--main', 'light', { settleMs: 0 })
  await page.keyboard.press('Control+Backquote')
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused()
  await expectPrompt(page)
  await run(page, 'echo mark-$((40 + 2))')
  await expectBufferToContain(page, 'mark-42')
}

async function run(page: Page, command: string) {
  await page.keyboard.type(command)
  await page.keyboard.press('Enter')
}

/** Detach the showing tab and wait until the main window has let go of it. */
async function detachTab(page: Page): Promise<Page> {
  const opened = page.context().waitForEvent('page')
  await page.getByTestId('terminal-detach-tab').click()
  const popup = await opened
  await expectBufferToContain(popup, 'mark-42')
  await expect.poll(() => page.evaluate(() => window.__detach!.hidden().length)).toBe(1)
  return popup
}

/** Press the detached window's own button; the window closes. */
async function moveBack(popup: Page) {
  const closed = popup.waitForEvent('close')
  const click = popup.getByRole('button', { name: 'Move Back to Main Window' }).click()
  // The window can close before Playwright has finished the click.
  await Promise.all([closed, click.catch(() => {})])
}

const panelVisible = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __module: { panelVisible(): boolean } }).__module.panelVisible(),
  )
const sessions = () => server.call<{ id: string }[]>('list')

test('Move Back returns the last tab, with the output of both windows', async ({
  context,
  page,
  baseURL,
}) => {
  await openMain(context, page, baseURL)
  const popup = await detachTab(page)
  await focusTerminal(popup)
  await run(popup, 'echo popup-$((40 + 2))')
  await expectBufferToContain(popup, 'popup-42')
  await moveBack(popup)
  await expect(page.locator('.xterm-screen')).toBeVisible()
  await expectBufferToContain(page, 'mark-42')
  await expectBufferToContain(page, 'popup-42')
})

test('Move Back returns one tab of two, and shows it', async ({ context, page, baseURL }) => {
  await openMain(context, page, baseURL)
  await page.getByTestId('terminal-new').click()
  await expect(page.getByTestId('terminal-tab-1')).toBeVisible()
  await page.getByTestId('terminal-tab-0').click()
  const popup = await detachTab(page)
  await moveBack(popup)
  await expect(page.getByTestId('terminal-tab-1')).toBeVisible()
  await expectBufferToContain(page, 'mark-42')
})

test('Move Back opens a panel region that was collapsed meanwhile', async ({
  context,
  page,
  baseURL,
}) => {
  await openMain(context, page, baseURL)
  await page.getByTestId('terminal-new').click()
  await expect(page.getByTestId('terminal-tab-1')).toBeVisible()
  await page.getByTestId('terminal-tab-0').click()
  const popup = await detachTab(page)
  await page.getByRole('button', { name: 'Collapse panel' }).click()
  await expect.poll(() => panelVisible(page)).toBe(false)
  await moveBack(popup)
  await expect.poll(() => panelVisible(page)).toBe(true)
  await expectBufferToContain(page, 'mark-42')
})

test('a window whose last message is lost still gives the terminal back', async ({
  context,
  page,
  baseURL,
}) => {
  await openMain(context, page, baseURL)
  const popup = await detachTab(page)
  // As when the browser tears the page down before the message has left it.
  await popup.evaluate(() => {
    BroadcastChannel.prototype.postMessage = () => {}
  })
  await moveBack(popup)
  await expect(page.locator('.xterm-screen')).toBeVisible()
  await expectBufferToContain(page, 'mark-42')
})

test('exit closes one pane of a split, then the tab, and the host forgets both', async ({
  context,
  page,
  baseURL,
}) => {
  await openMain(context, page, baseURL)
  const before = (await sessions()).length
  await page.getByTestId('terminal-split-right').click()
  await expect(page.locator('.xterm-screen')).toHaveCount(2)
  await expect(page.locator('.xterm-helper-textarea').nth(1)).toBeFocused()
  await expectPrompt(page)
  await run(page, 'exit')
  await expect(page.locator('.xterm-screen')).toHaveCount(1)
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused()
  await expectBufferToContain(page, 'mark-42')
  await run(page, 'exit')
  await expect(page.getByTestId('terminal-empty-new')).toBeVisible()
  await expect.poll(async () => (await sessions()).length).toBe(before - 1)
})
