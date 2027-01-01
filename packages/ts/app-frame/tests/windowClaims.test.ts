/**
 * The window-owning claims (`hideTitlebar`, `hideAux`, `hideStatusbar`) reach
 * the layout, and `hideDocumentTabs` the tab
 * row, and only through the page's claim:
 * with nothing claimed, every region renders as the host configured it.
 *
 * The layout needs Nuxt to mount, so these read its source, as
 * `titlebarDragRegion.test.ts` does.
 */
import { dirname as pathDirname } from 'node:path'
import { fileURLToPath as urlToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  NO_SHELL_CHROME_OVERRIDE,
  mergeShellChromeOverrides,
} from '../app/composables/useShellChromeOverride'

const HERE = pathDirname(urlToPath(import.meta.url))
const layout = readFileSync(join(HERE, '../app/layouts/default.vue'), 'utf8')
const tabRow = readFileSync(join(HERE, '../app/components/ShellDocumentTabs.vue'), 'utf8')

describe('window claims in the layout', () => {
  test('nothing claimed hides nothing, so other pages render as before', () => {
    const merged = mergeShellChromeOverrides([])
    for (const value of Object.values(merged)) expect(value).toBe(false)
    expect(merged).toEqual({ ...NO_SHELL_CHROME_OVERRIDE })
  })

  test('the titlebar mounts unless a page claims hideTitlebar', () => {
    expect(layout).toContain('<template v-if="!chromeOverride.hideTitlebar" #titlebar>')
  })

  test('the status bar mounts under the host gate unless a page claims hideStatusbar', () => {
    expect(layout).toContain(
      `<template v-if="chrome.statusbar === 'full' && !chromeOverride.hideStatusbar" #statusbar>`,
    )
  })

  test('hideAux goes through the pane controller, as hideScope does', () => {
    expect(layout).toMatch(
      /auxHidden = computed\(\s*\(\) => Boolean\(chromeOverride\.value\.hideAux\) \|\|/,
    )
    expect(layout).toMatch(
      /\['aux', auxHidden\],[\s\S]*?\[controller, hidden, sideMaximized\],[\s\S]*?ctl\.hide\(id\)[\s\S]*?ctl\.show\(id\)/,
    )
  })

  test('a region with nothing in it is hidden the same way while the window is narrow', () => {
    expect(layout).toMatch(
      /secondaryHidden = computed\(\s*\(\) => narrow\.value && \(!hasSecondary\.value/,
    )
    expect(layout).toMatch(/\(narrow\.value && !hasAux\.value\)/)
  })

  test('hideAux also drops the main pane border at the window edge', () => {
    expect(layout).toContain(
      `:data-shell-chrome-aux-hidden="chromeOverride.hideAux ? '' : undefined"`,
    )
    expect(layout).toMatch(
      /\.pane-host\[data-shell-chrome-aux-hidden\] :deep\(\[data-pane='main'\]\) \{\s*border-right-width: 0;/,
    )
  })

  test('no pane draws a focus ring', () => {
    const ringless = [...layout.matchAll(/focusRing: false/g)].length
    expect(ringless).toBeGreaterThanOrEqual(4)
    expect(layout).not.toContain('hideStageFocusRing')
  })

  test('hideDocumentTabs hides the document tab row, tabs or a drag notwithstanding', () => {
    expect(tabRow).toContain(
      'v-if="!chromeOverride.hideDocumentTabs && (tabs.length || dragging !== null)"',
    )
  })
})
