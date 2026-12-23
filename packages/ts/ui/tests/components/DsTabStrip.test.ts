/**
 * The keyboard tests pin `onKeydown` in app/components/DsTabStrip.vue (see its
 * comment): keystrokes from the `#trailing` region are ignored, a keystroke
 * reaching the strip anywhere else still navigates, and the reorder chord
 * stops at the strip.
 */
import { describe, expect, test } from 'vitest'
import { h, nextTick, reactive } from 'vue'

import { mountComponent } from '../setup/mountComponent'
import DsTabStrip from '../../app/components/DsTabStrip.vue'
import { closeTab } from '../../app/utils/dsTabSet'

const TABS = [
  { key: 'a', label: 'A' },
  { key: 'b', label: 'B' },
  { key: 'c', label: 'C' },
]

function keydown(target: Element, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

/** The chip wrapping a tab: the tab and its close button are siblings in it. */
function chipOf(host: Element, key: string): Element {
  return host.querySelector(`[data-tab-key="${key}"]`)!.parentElement!
}

function closeOf(host: Element, key: string): Element | null {
  return chipOf(host, key).querySelector('button')
}

describe('DsTabStrip keyboard navigation', () => {
  test('a key pressed on #trailing content neither selects a tab nor is swallowed', () => {
    const selected: string[] = []
    const mounted = mountComponent(
      DsTabStrip,
      { tabs: TABS, active: 'a', onSelect: (key: string) => selected.push(key) },
      { trailing: () => h('button', { type: 'button', 'data-test': 'back' }, 'Back') },
    )

    const back = mounted.host.querySelector('[data-test="back"]')!
    for (const key of ['End', 'Home', 'ArrowRight', 'ArrowLeft']) {
      const event = keydown(back, key)
      expect(event.defaultPrevented).toBe(false)
    }
    expect(selected).toEqual([])

    mounted.unmount()
  })

  test('a key pressed on the root of the strip still moves the selection', () => {
    // The root has no tabindex, but a consumer may focus it
    // programmatically and a test may dispatch at it. The handler's job is to
    // ignore the trailing region, not everything that is not a tab.
    const selected: string[] = []
    const mounted = mountComponent(
      DsTabStrip,
      { tabs: TABS, active: 'a', onSelect: (key: string) => selected.push(key) },
      { trailing: () => h('button', { type: 'button', 'data-test': 'back' }, 'Back') },
    )

    const root = mounted.host.firstElementChild!
    expect(root.querySelector('[role="tablist"]')).not.toBeNull()
    expect(root.querySelector('[role="tablist"] [data-test="back"]')).toBeNull()
    expect(keydown(root, 'End').defaultPrevented).toBe(true)
    expect(selected).toEqual(['c'])

    mounted.unmount()
  })

  test('a key pressed on a tab still moves the selection', () => {
    const selected: string[] = []
    const mounted = mountComponent(DsTabStrip, {
      tabs: TABS,
      active: 'a',
      onSelect: (key: string) => selected.push(key),
    })

    const tab = mounted.host.querySelector('[data-tab-key="a"]')!
    expect(keydown(tab, 'ArrowRight').defaultPrevented).toBe(true)
    expect(keydown(tab, 'End').defaultPrevented).toBe(true)
    expect(selected).toEqual(['b', 'c'])

    mounted.unmount()
  })

  test('mod+shift+arrow reorders once and does not reach a window-level move command', () => {
    const reorders: Array<[number, number]> = []
    const atWindow: string[] = []
    const onWindow = (e: KeyboardEvent) => atWindow.push(e.key)
    window.addEventListener('keydown', onWindow)
    const mounted = mountComponent(DsTabStrip, {
      tabs: TABS,
      active: 'a',
      onReorder: (from: number, to: number) => reorders.push([from, to]),
    })

    const tab = mounted.host.querySelector('[data-tab-key="a"]')!
    expect(keydown(tab, 'ArrowRight', { metaKey: true, shiftKey: true }).defaultPrevented).toBe(
      true,
    )
    expect(reorders).toEqual([[0, 1]])
    expect(atWindow).toEqual([])
    // At the end there is nowhere to go: the strip leaves the chord alone.
    keydown(tab, 'ArrowLeft', { metaKey: true, shiftKey: true })
    expect(reorders).toEqual([[0, 1]])
    expect(atWindow).toEqual(['ArrowLeft'])

    window.removeEventListener('keydown', onWindow)
    mounted.unmount()
  })
})

describe('DsTabStrip pinned tabs', () => {
  const PINNED = [{ key: 'home', label: 'Home', pinned: true }, ...TABS]

  test('a pinned tab has no close button and ignores middle-click; others keep both', () => {
    const closed: string[] = []
    const mounted = mountComponent(DsTabStrip, {
      tabs: PINNED,
      active: 'home',
      onClose: (key: string) => closed.push(key),
    })
    const pinned = mounted.host.querySelector('[data-tab-key="home"]')!
    expect(closeOf(mounted.host, 'home')).toBeNull()
    expect(chipOf(mounted.host, 'home').getAttribute('draggable')).toBe('false')
    pinned.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }))
    expect(closed).toEqual([])

    const other = mounted.host.querySelector('[data-tab-key="a"]')!
    expect(closeOf(mounted.host, 'a')).not.toBeNull()
    other.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }))
    expect(closed).toEqual(['a'])
    mounted.unmount()
  })

  test('the keyboard never moves a pinned tab, or a tab onto or before one', () => {
    const reorders: Array<[number, number]> = []
    const mounted = mountComponent(DsTabStrip, {
      tabs: PINNED,
      active: 'home',
      onReorder: (from: number, to: number) => reorders.push([from, to]),
    })
    const chord = { metaKey: true, shiftKey: true }
    // The pinned tab itself.
    keydown(mounted.host.querySelector('[data-tab-key="home"]')!, 'ArrowRight', chord)
    expect(reorders).toEqual([])
    mounted.unmount()

    // The first free tab trying to step left past the pinned one.
    const second = mountComponent(DsTabStrip, {
      tabs: PINNED,
      active: 'a',
      onReorder: (from: number, to: number) => reorders.push([from, to]),
    })
    const left = keydown(second.host.querySelector('[data-tab-key="a"]')!, 'ArrowLeft', chord)
    expect(reorders).toEqual([])
    expect(left.defaultPrevented).toBe(false)
    // Between free tabs it still moves.
    keydown(second.host.querySelector('[data-tab-key="a"]')!, 'ArrowRight', chord)
    expect(reorders).toEqual([[1, 2]])
    second.unmount()
  })

  test('dragging a tab past a pinned one is refused, as the keyboard refuses it', () => {
    const reorders: Array<[number, number]> = []
    const mounted = mountComponent(DsTabStrip, {
      tabs: [TABS[0]!, { key: 'home', label: 'Home', pinned: true }, TABS[1]!],
      active: 'a',
      onReorder: (from: number, to: number) => reorders.push([from, to]),
    })
    const drag = (type: string, key: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      mounted.host.querySelector(`[data-tab-key="${key}"]`)!.dispatchEvent(event)
      return event
    }
    drag('dragstart', 'a')
    expect(drag('dragover', 'b').defaultPrevented).toBe(false)
    drag('drop', 'b')
    expect(reorders).toEqual([])
    mounted.unmount()
  })

  test('a drop of its own tab is prevented, so the browser opens nothing; another drop is not', () => {
    const mounted = mountComponent(DsTabStrip, { tabs: TABS, active: 'a' })
    const drag = (type: string, key: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      mounted.host.querySelector(`[data-tab-key="${key}"]`)!.dispatchEvent(event)
      return event
    }
    drag('dragstart', 'a')
    expect(drag('drop', 'c').defaultPrevented).toBe(true)
    drag('dragstart', 'a')
    expect(drag('drop', 'a').defaultPrevented).toBe(true)
    expect(drag('drop', 'c').defaultPrevented).toBe(false)
    mounted.unmount()
  })

  test('dropping a dragged tab onto a pinned tab is refused', () => {
    const reorders: Array<[number, number]> = []
    const mounted = mountComponent(DsTabStrip, {
      tabs: PINNED,
      active: 'a',
      onReorder: (from: number, to: number) => reorders.push([from, to]),
    })
    const drag = (type: string, key: string) =>
      mounted.host
        .querySelector(`[data-tab-key="${key}"]`)!
        .dispatchEvent(new Event(type, { bubbles: true, cancelable: true }))
    drag('dragstart', 'b')
    drag('drop', 'home')
    expect(reorders).toEqual([])
    drag('dragstart', 'b')
    drag('drop', 'a')
    expect(reorders).toEqual([[2, 1]])
    mounted.unmount()
  })

  test('Delete closes an unpinned tab, not a pinned one; close buttons are out of the tab order', () => {
    const closed: string[] = []
    const mounted = mountComponent(DsTabStrip, {
      tabs: PINNED,
      active: 'home',
      onClose: (key: string) => closed.push(key),
    })
    keydown(mounted.host.querySelector('[data-tab-key="home"]')!, 'Delete')
    expect(closed).toEqual([])
    mounted.unmount()

    const second = mountComponent(DsTabStrip, {
      tabs: PINNED,
      active: 'b',
      onClose: (key: string) => closed.push(key),
    })
    expect(
      keydown(second.host.querySelector('[data-tab-key="b"]')!, 'Delete').defaultPrevented,
    ).toBe(true)
    expect(closed).toEqual(['b'])
    const closeA = closeOf(second.host, 'a')!
    expect(closeA.getAttribute('tabindex')).toBe('-1')
    expect(closeA.getAttribute('aria-hidden')).toBe('true')
    expect(second.host.querySelector('[data-tab-key="a"]')!.getAttribute('aria-keyshortcuts')).toBe(
      'Delete',
    )
    expect(
      second.host.querySelector('[data-tab-key="home"]')!.hasAttribute('aria-keyshortcuts'),
    ).toBe(false)
    second.unmount()
  })

  test('idPrefix names the tabs and points the active one at the panel', () => {
    const mounted = mountComponent(DsTabStrip, { tabs: PINNED, active: 'a', idPrefix: 'x' })
    const a = mounted.host.querySelector('[data-tab-key="a"]')!
    expect(a.id).toBe('x-tab-a')
    expect(a.getAttribute('aria-controls')).toBe('x-panel')
    expect(mounted.host.querySelector('[data-tab-key="b"]')!.hasAttribute('aria-controls')).toBe(
      false,
    )
    mounted.unmount()
  })
})

describe('DsTabStrip focus and the active tab', () => {
  const settle = async () => {
    for (let i = 0; i < 3; i++) await nextTick()
  }
  const tabOf = (host: Element, key: string) =>
    host.querySelector<HTMLElement>(`[data-tab-key="${key}"]`)!
  const focusedKey = () => (document.activeElement as HTMLElement | null)?.dataset.tabKey

  test('closing the focused tab with Delete moves focus to the tab now active', async () => {
    const props = reactive({
      tabs: TABS,
      active: 'b' as string | undefined,
      onClose: (key: string) => {
        const next = closeTab(props.tabs, key, props.active)
        props.tabs = next.tabs
        props.active = next.active
      },
    })
    const mounted = mountComponent(DsTabStrip, props)
    tabOf(mounted.host, 'b').focus()
    keydown(tabOf(mounted.host, 'b'), 'Delete')
    await settle()
    expect(focusedKey()).toBe('c')
    mounted.unmount()
  })

  test('closing with Delete keeps focus in the strip when the caller removes the tab later', async () => {
    const props = reactive({
      tabs: TABS,
      active: 'b' as string | undefined,
      onClose: () => {},
    })
    const mounted = mountComponent(DsTabStrip, props)
    tabOf(mounted.host, 'b').focus()
    keydown(tabOf(mounted.host, 'b'), 'Delete')
    await settle()
    expect(focusedKey()).toBe('b')
    Object.assign(props, closeTab(props.tabs, 'b', props.active))
    await settle()
    expect(focusedKey()).toBe('c')
    mounted.unmount()
  })

  test('Delete leaves focus alone when the caller keeps the tab or focuses something else', async () => {
    const other = document.createElement('button')
    document.body.append(other)
    const props = reactive({
      tabs: TABS,
      active: 'b',
      onClose: undefined as ((key: string) => void) | undefined,
    })
    const mounted = mountComponent(DsTabStrip, props)
    tabOf(mounted.host, 'b').focus()
    keydown(tabOf(mounted.host, 'b'), 'Delete')
    await settle()
    expect(focusedKey()).toBe('b')
    props.onClose = (key) => {
      props.tabs = TABS.filter((t) => t.key !== key)
      other.focus()
    }
    await nextTick()
    keydown(tabOf(mounted.host, 'b'), 'Delete')
    await settle()
    expect(document.activeElement === other).toBe(true)
    mounted.unmount()
    other.remove()
  })

  test('an active key that names no tab leaves the first tab as the tab stop', () => {
    const mounted = mountComponent(DsTabStrip, { tabs: TABS, active: 'gone' })
    const stops = [...mounted.host.querySelectorAll<HTMLElement>('[role="tab"][tabindex="0"]')]
    expect(stops.map((el) => el.dataset.tabKey)).toEqual(['a'])
    mounted.unmount()
  })

  test('Enter and Space select a focused tab that is not active, and only that', () => {
    const selected: string[] = []
    const onSelect = (key: string) => selected.push(key)
    const none = mountComponent(DsTabStrip, { tabs: TABS, onSelect })
    expect(keydown(tabOf(none.host, 'a'), 'Enter').defaultPrevented).toBe(true)
    expect(keydown(tabOf(none.host, 'a'), ' ').defaultPrevented).toBe(true)
    expect(selected).toEqual(['a', 'a'])
    none.unmount()

    const active = mountComponent(DsTabStrip, { tabs: TABS, active: 'a', onSelect })
    keydown(tabOf(active.host, 'a'), 'Enter')
    // The close button's own Enter closes; it does not select its tab.
    keydown(closeOf(active.host, 'b')!, 'Enter')
    expect(selected).toEqual(['a', 'a'])
    active.unmount()
  })

  test('arrows, Home and End with Alt, Ctrl or Meta are left to the browser', () => {
    const selected: string[] = []
    const mounted = mountComponent(DsTabStrip, {
      tabs: TABS,
      active: 'b',
      onSelect: (key: string) => selected.push(key),
    })
    for (const init of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) {
      for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End']) {
        expect(keydown(tabOf(mounted.host, 'b'), key, init).defaultPrevented).toBe(false)
      }
    }
    expect(selected).toEqual([])
    mounted.unmount()
  })
})

describe('DsTabStrip nesting', () => {
  test('no role=tab contains a control; the close button is its sibling in the chip', () => {
    const mounted = mountComponent(DsTabStrip, { tabs: TABS, active: 'a' })
    for (const tab of mounted.host.querySelectorAll('[role="tab"]')) {
      expect(tab.querySelector('button, a, input')).toBeNull()
    }
    const tab = mounted.host.querySelector('[data-tab-key="a"]')!
    expect(tab.nextElementSibling?.tagName).toBe('BUTTON')
    mounted.unmount()
  })
})

describe('DsTabStrip overflow and close affordance', () => {
  test('every closable tab has a close button that shows on hover or focus, not only the active one', () => {
    const mounted = mountComponent(DsTabStrip, { tabs: TABS, active: 'a' })
    for (const key of ['a', 'b', 'c']) {
      const close = closeOf(mounted.host, key)!
      expect(close.getAttribute('aria-hidden')).toBe('true')
      expect(close.className).toContain('group-hover:opacity-100')
      expect(close.className).toContain('group-focus-within:opacity-100')
    }
    mounted.unmount()
  })

  test('the strip scrolls only itself to reveal the active tab, never the page', async () => {
    let pageScrolls = 0
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function () {
      pageScrolls++
    }
    // jsdom does no layout: fake a strip 200 wide with the chip at 500..600.
    const scrolled = new WeakMap<object, number>()
    const define = (name: string, descriptor: PropertyDescriptor) =>
      Object.defineProperty(HTMLElement.prototype, name, { configurable: true, ...descriptor })
    define('offsetLeft', {
      get(this: HTMLElement) {
        // The strip, the tablist, sits 300 in from the root; the chip is 500 into the strip.
        return this.getAttribute('role') === 'tablist' ? 300 : 500
      },
    })
    define('offsetWidth', { get: () => 100 })
    define('clientWidth', { get: () => 200 })
    define('scrollLeft', {
      get(this: HTMLElement) {
        return scrolled.get(this) ?? 0
      },
      set(this: HTMLElement, v: number) {
        scrolled.set(this, v)
      },
    })
    try {
      const mounted = mountComponent(DsTabStrip, { tabs: TABS, active: 'a' })
      await new Promise((r) => setTimeout(r, 0))
      const strip = mounted.host.querySelector<HTMLElement>('[role="tablist"]')!
      expect(strip.classList.contains('relative')).toBe(true)
      expect(strip.scrollLeft).toBe(400)
      expect(pageScrolls).toBe(0)
      mounted.unmount()
    } finally {
      Element.prototype.scrollIntoView = original
      for (const name of ['offsetLeft', 'offsetWidth', 'clientWidth', 'scrollLeft'])
        delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name]
    }
  })
})
