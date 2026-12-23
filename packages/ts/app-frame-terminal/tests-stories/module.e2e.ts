/**
 * The terminal module in the frame's real registry, dispatcher and
 * panel region (`terminal/Module`, story `InFrame`), against a real shell behind
 * the loopback dev server, in a browser. The Nuxt layer around the frame (routing,
 * the palette UI) is not mounted; see the story's note.
 */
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

async function openFrame(page: Page, baseURL: string | undefined): Promise<void> {
  await preparePage(page, { clock: false })
  await page.addInitScript(
    (dev) => {
      ;(window as unknown as { __TERMINAL_DEV: unknown }).__TERMINAL_DEV = dev
      // A plain `sh`, so the user's own shell rc files cannot change what the specs see.
      localStorage.setItem('osdlc.terminal.settings.v1', JSON.stringify({ defaultProfile: 'sh' }))
    },
    { baseUrl: server.baseUrl, token: server.token },
  )
  await openStory(page, baseURL!, 'terminal-module--in-frame', 'light', { settleMs: 0 })
}

const panelVisible = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __module: { panelVisible(): boolean } }).__module.panelVisible(),
  )
const palette = (page: Page) =>
  page.evaluate(() => (window as unknown as { __module: { palette(): string } }).__module.palette())

test('ctrl+` opens the panel with a terminal, echo works, mod+k clears, mod+shift+p opens the palette', async ({
  page,
  baseURL,
}) => {
  await openFrame(page, baseURL)
  expect(await panelVisible(page)).toBe(false)

  await page.keyboard.press('Control+Backquote')
  await expect(page.locator('.xterm-screen')).not.toHaveCount(0)
  await expect.poll(() => panelVisible(page)).toBe(true)
  // The terminal took focus, so typing reaches the shell.
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused()
  // Typing before the shell has drawn its prompt garbles the line editor.
  await expectBufferToContain(page, '$ ')

  await page.keyboard.type('echo hi-$((40 + 2))')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await bufferText(page)).split('\n').includes('hi-42')).toBe(true)

  // On macOS mod+k runs terminal.clear, not the palette. Elsewhere clear has no chord
  // (ctrl+k is the shell's kill-line), so there is nothing to press.
  if (process.platform === 'darwin') {
    await page.keyboard.press(`${MOD}+k`)
    await expect.poll(async () => (await bufferText(page)).includes('hi-42')).toBe(false)
    expect(await palette(page)).toBe('')
  }

  // mod+shift+p belongs to the app even with the terminal focused.
  await page.keyboard.press(`${MOD}+Shift+p`)
  await expect.poll(() => palette(page)).toBe('commands')
})

test('ctrl+c reaches the shell: it interrupts a running command', async ({ page, baseURL }) => {
  await openFrame(page, baseURL)
  await page.keyboard.press('Control+Backquote')
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused()
  // Typing before the shell has drawn its prompt garbles the line editor.
  await expectBufferToContain(page, '$ ')
  await page.keyboard.type('sleep 60')
  await page.keyboard.press('Enter')
  // ctrl+c reaches the foreground process group, so wait until `sleep` is it:
  // pressed earlier, the shell may still be forking and takes the SIGINT itself.
  await expect
    .poll(async () =>
      (await server.call<{ pid: number; foregroundPid: number | null }[]>('list')).some(
        (s) => s.foregroundPid !== null && s.foregroundPid !== s.pid,
      ),
    )
    .toBe(true)
  await page.keyboard.press('Control+c')
  // The sum is only printed by the shell, never by the echoed keystrokes, so a
  // line equal to it proves the shell got back to its prompt well before the
  // sleep would have ended.
  await page.keyboard.type('echo after-$((20 + 22))')
  await page.keyboard.press('Enter')
  await expect
    .poll(async () => (await bufferText(page)).split('\n').includes('after-42'))
    .toBe(true)
})

test('a reload reattaches the sessions with their earlier output', async ({ page, baseURL }) => {
  await openFrame(page, baseURL)
  await page.keyboard.press('Control+Backquote')
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused()
  // Typing before the shell has drawn its prompt garbles the line editor.
  await expectBufferToContain(page, '$ ')
  await page.keyboard.type('echo before-reload')
  await page.keyboard.press('Enter')
  await expectBufferToContain(page, 'before-reload')
  await page.getByTestId('terminal-new').click()
  await expect(page.getByTestId('terminal-tab-1')).toBeVisible()

  await page.reload()
  const tabs = () =>
    page.evaluate(
      () => (window as unknown as { __module?: { tabs(): number } }).__module?.tabs() ?? -1,
    )
  // The layout restores asynchronously. Wait for it so the assertions below see the
  // restored tabs (a toggle pressed earlier would merge with them, not replace them).
  await expect.poll(tabs).toBe(2)
  // Open the panel only if the reload left it collapsed.
  if (!(await panelVisible(page))) await page.keyboard.press('Control+Backquote')
  await expect.poll(() => panelVisible(page)).toBe(true)
  await expect(page.getByTestId('terminal-tab-1')).toBeVisible()
  expect(await tabs()).toBe(2)
  await page.getByTestId('terminal-tab-0').click()
  await expectBufferToContain(page, 'before-reload')
})
