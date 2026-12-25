import { expect, type Page } from '@playwright/test'
import '../stories/terminalHook.ts'

// Optional chaining: a freshly opened page (a detached window) has not set the hook yet.
export const bufferText = (page: Page) => page.evaluate(() => window.__terminal?.text() ?? '')

/** Click into the terminal so typed keys reach xterm's textarea. */
export async function focusTerminal(page: Page, index = 0): Promise<void> {
  await page.locator('.xterm-helper-textarea').nth(index).focus()
}

/** Wait until the buffer contains `needle`. */
export async function expectBufferToContain(
  page: Page,
  needle: string,
  timeout = 15_000,
): Promise<void> {
  await expect
    .poll(() => bufferText(page), { timeout, message: `terminal output to contain ${needle}` })
    .toContain(needle)
}

/** Wait for the shell's prompt (`$`, or `#` for root): typing before it garbles the line editor. */
export async function expectPrompt(page: Page): Promise<void> {
  await expect.poll(() => bufferText(page), { timeout: 15_000 }).toMatch(/[$#]\s/)
}
