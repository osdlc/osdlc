/**
 * The context menu re-places itself when its rows change, including when a
 * caller fills a group's `items` in place (a context-menu composable swaps a
 * "Loading…" row for the resolved rows on the same group object).
 *
 * happy-dom does no layout, so the menu box's height is stubbed as 40px per
 * rendered row and the viewport is set to 1000x800.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { reactive } from 'vue'

import { mountComponent } from '../setup/mountComponent'
import DsContextMenu from '../../app/components/DsContextMenu.vue'
import type { DsMenuGroup } from '../../app/components/DsMenu.vue'

const ROW = 40
let restore: () => void = () => {}

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true, writable: true })
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true, writable: true })
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.getAttribute('role') === 'menu' ? this.querySelectorAll('button').length * ROW : 0
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.getAttribute('role') === 'menu' ? 200 : 0
    },
  })
  restore = () => {
    if (height) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height)
    if (width) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', width)
  }
})

afterEach(() => restore())

/** Poll until `check` holds, or throw naming what never arrived. */
async function waitFor(check: () => boolean, what: string) {
  for (let i = 0; i < 50; i++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for ${what}`)
}

describe('DsContextMenu', () => {
  test('rows filled in place re-place the menu so it stays in the window', async () => {
    const groups = reactive<DsMenuGroup[]>([
      { label: 'Open in', items: [{ key: 'loading', label: 'Loading…', disabled: true }] },
    ])
    const mounted = mountComponent(DsContextMenu, { modelValue: true, x: 100, y: 700, groups })
    const menu = () => document.body.querySelector<HTMLElement>('[role="menu"]')!

    await waitFor(() => menu().style.top === '700px', 'the one-row menu to sit at the cursor')

    groups[0]!.items = Array.from({ length: 10 }, (_, i) => ({
      key: `app-${i}`,
      label: `App ${i}`,
    }))

    await waitFor(
      () => menu().querySelectorAll('button').length === 10,
      'the ten resolved rows to render',
    )
    // It flips above the cursor: 700 - 10 * 40.
    await waitFor(() => menu().style.top === '300px', `the menu to flip (top ${menu().style.top})`)

    mounted.unmount()
  })
  test('each row is a menuitem of the menu', async () => {
    const groups: DsMenuGroup[] = [
      {
        items: [
          { key: 'open', label: 'Open' },
          { key: 'copy', label: 'Copy path' },
        ],
      },
    ]
    const mounted = mountComponent(DsContextMenu, { modelValue: true, x: 100, y: 100, groups })
    const menu = () => document.body.querySelector<HTMLElement>('[role="menu"]')

    await waitFor(() => menu()?.querySelectorAll('button').length === 2, 'the two rows to render')
    const rows = [...menu()!.querySelectorAll('button')]
    expect(rows.map((row) => row.getAttribute('role'))).toEqual(['menuitem', 'menuitem'])

    mounted.unmount()
  })

  test('a trailing hint added in place re-places the menu', async () => {
    const groups = reactive<DsMenuGroup[]>([
      { label: 'Open in', items: [{ key: 'app', label: 'App' }] },
    ])
    const mounted = mountComponent(DsContextMenu, { modelValue: true, x: 900, y: 100, groups })
    const menu = () => document.body.querySelector<HTMLElement>('[role="menu"]')!
    // The width stub reads the hint: 200px, or 300px once one is drawn.
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.getAttribute('role') !== 'menu') return 0
        return this.textContent?.includes('/Applications') ? 300 : 200
      },
    })

    await waitFor(
      () => menu().style.left === '792px',
      `the menu at its 200px clamp (left ${menu().style.left})`,
    )

    groups[0]!.items[0]!.trailingText = '/Applications'

    await waitFor(
      () => menu().textContent?.includes('/Applications') ?? false,
      'the trailing text to render',
    )
    // Clamped again for the wider box: 1000 - 8 - 300.
    await waitFor(
      () => menu().style.left === '692px',
      `the menu to re-clamp (left ${menu().style.left})`,
    )

    mounted.unmount()
  })

  test('a finger outside closes it with no mouse event, a finger on it does not', () => {
    const closed: boolean[] = []
    const mounted = mountComponent(DsContextMenu, {
      modelValue: true,
      x: 1,
      y: 1,
      groups: [{ items: [{ key: 'a', label: 'A' }] }],
      'onUpdate:modelValue': (open: boolean) => closed.push(open),
    })
    const press = (el: Element) => el.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    press(document.body.querySelector('[role="menu"] button')!)
    expect(closed).toEqual([])
    press(document.body)
    expect(closed).toEqual([false])
    mounted.unmount()
  })
})
