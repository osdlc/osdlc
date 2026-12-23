/**
 * The overlay title bar applies only in the main window, and only when the host asks for it
 * (`shell.overlayTitlebar`) or merges the title bar into the chrome. `useAppConfig` and `useState`
 * reach the composables as Nuxt auto-imports, so they are installed as globals here.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { ref, type Ref } from 'vue'

import { useWindowOverlayTitlebar } from '../app/composables/useWindowOverlayTitlebar'
import { MAIN_SHELL_WINDOW_ID, useShellWindow } from '../app/composables/useShellWindow'

const globals = globalThis as Record<string, unknown>

function atAppConfig(shell: unknown): void {
  globals.useAppConfig = () => ({ shell })
}

beforeEach(() => {
  const slots = new Map<string, Ref<unknown>>()
  globals.useState = (key: string, init: () => unknown) => {
    let slot = slots.get(key)
    if (!slot) {
      slot = ref(init())
      slots.set(key, slot)
    }
    return slot
  }
})

afterEach(() => {
  delete globals.useState
  delete globals.useAppConfig
})

describe('useWindowOverlayTitlebar', () => {
  test('is off when the host declares nothing', () => {
    atAppConfig(undefined)
    expect(useWindowOverlayTitlebar().value).toBe(false)
  })

  test('is on in the main window when the host sets overlayTitlebar', () => {
    atAppConfig({ overlayTitlebar: true })
    expect(useShellWindow().value.id).toBe(MAIN_SHELL_WINDOW_ID)
    expect(useWindowOverlayTitlebar().value).toBe(true)
  })

  test('is on in the main window when the title bar is merged', () => {
    atAppConfig({ chrome: { titlebar: 'merged' } })
    expect(useWindowOverlayTitlebar().value).toBe(true)
  })

  test('is off in a window that is not the main one', () => {
    atAppConfig({ overlayTitlebar: true })
    const window = useShellWindow()
    window.value = { id: 'surface-1', mode: 'surface', item: 'x' }
    expect(useWindowOverlayTitlebar().value).toBe(false)
  })
})
