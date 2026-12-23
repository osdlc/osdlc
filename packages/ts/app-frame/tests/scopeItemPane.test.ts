/**
 * A double-click on a scope card or tile focuses it and does nothing else.
 *
 * A browser double-click is click, click, dblclick. The card body and the
 * rail tile both toggle scope on click and focus on dblclick, so they must not
 * act on the two clicks of a double-click: a host that rebuilds a scope entry
 * from its id alone (the host's `setScopeIds`) does not get its entry back
 * after out-then-in, and focus would stash that changed scope.
 *
 * The `●/○` toggle and the `⌖` button stop their clicks from reaching the
 * card, and they must stop the dblclick too, or it bubbles to the card's own
 * `@dblclick` and enters focus.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, type App, type Component } from 'vue'
import ScopeItemPane from '../app/components/ScopeItemPane.vue'
import ScopeItemRail from '../app/components/ScopeItemRail.vue'
import type { ScopeItem } from '../app/composables/useScopeSelection'

const ITEMS: ScopeItem[] = [
  { id: 'a', label: 'A' },
  { id: 'b', label: 'B' },
  { id: 'c', label: 'C' },
]

/** A scope entry the ids alone cannot rebuild: `b` carries a subtree pin. */
interface Entry {
  id: string
  subpath?: string
}

let mounted: { app: App; host: HTMLElement } | null = null

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  mounted?.app.unmount()
  mounted?.host.remove()
  mounted = null
  vi.useRealTimers()
})

/**
 * Mount a pane or rail over a host that keeps scope as entries, the way
 * the host's `useVaultScope` does: a surviving id keeps its entry, a new id
 * gets a fresh whole entry. Focus stashes the scope it found.
 */
function mountSurface(surface: Component) {
  const entries = ref<Entry[]>([{ id: 'a' }, { id: 'b', subpath: 'Journal' }])
  const focused = ref<string | null>(null)
  const stashed = ref<Entry[] | null>(null)
  const scopeEvents = ref(0)
  const scopeLog: string[][] = []
  const setScopeIds = (ids: string[]) => {
    scopeEvents.value++
    scopeLog.push(ids)
    const kept = entries.value.filter((e) => ids.includes(e.id))
    const added = ids.filter((id) => !kept.some((e) => e.id === id)).map((id) => ({ id }))
    entries.value = [...kept, ...added]
  }
  const setFocused = (id: string | null) => {
    if (id !== null) stashed.value = entries.value.map((e) => ({ ...e }))
    focused.value = id
  }
  const Host = defineComponent({
    setup: () => () =>
      h(surface, {
        items: ITEMS,
        scope: entries.value.map((e) => e.id),
        focused: focused.value,
        'onUpdate:scope': setScopeIds,
        'onUpdate:focused': setFocused,
      }),
  })
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp(Host)
  app.mount(host)
  mounted = { app, host }
  return { host, entries, focused, stashed, scopeEvents, scopeLog }
}

/** Dispatch a double-click the way a browser does: click, click, dblclick. */
async function doubleClick(el: Element): Promise<void> {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
  await nextTick()
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }))
  await nextTick()
  el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }))
  await nextTick()
}

/** Run out every pending timer, then let Vue re-render. */
async function settle(): Promise<void> {
  await vi.runAllTimersAsync()
  await nextTick()
}

const partOf = (host: HTMLElement, id: string, part: string) =>
  host.querySelector(`[data-scope-item="${id}"] [${part}]`)!
const cardOf = (host: HTMLElement, id: string) =>
  host.querySelector(`[data-scope-card][data-scope-item="${id}"]`)!
const tileOf = (host: HTMLElement, id: string) =>
  host.querySelector(`[data-scope-tile][data-scope-item="${id}"]`)!

const ORIGINAL: Entry[] = [{ id: 'a' }, { id: 'b', subpath: 'Journal' }]

describe('a double-click on an inner button stays on that button', () => {
  test('double-clicking the scope toggle does not enter focus', async () => {
    const pane = mountSurface(ScopeItemPane)

    await doubleClick(partOf(pane.host, 'b', 'data-scope-toggle'))
    await settle()

    expect(pane.focused.value).toBeNull()
    // Two toggles, so the item ends where it started.
    expect(pane.entries.value.map((e) => e.id)).toEqual(['a', 'b'])
  })

  test('double-clicking the focus button toggles focus twice, not three times', async () => {
    const pane = mountSurface(ScopeItemPane)

    await doubleClick(partOf(pane.host, 'b', 'data-scope-focus'))
    await settle()

    expect(pane.focused.value).toBeNull()
  })
})

describe('a double-click on the card body or a rail tile only focuses', () => {
  test('double-clicking a card focuses it and leaves a subtree pin alone', async () => {
    const pane = mountSurface(ScopeItemPane)

    await doubleClick(cardOf(pane.host, 'b'))
    await settle()

    expect(pane.focused.value).toBe('b')
    expect(pane.scopeEvents.value).toBe(0)
    expect(pane.stashed.value).toEqual(ORIGINAL)
  })

  test('double-clicking a rail tile focuses it and leaves a subtree pin alone', async () => {
    const rail = mountSurface(ScopeItemRail)

    await doubleClick(tileOf(rail.host, 'b'))
    await settle()

    expect(rail.focused.value).toBe('b')
    expect(rail.scopeEvents.value).toBe(0)
    expect(rail.stashed.value).toEqual(ORIGINAL)
  })

  test('a single click on a card still toggles scope, once the double-click window passes', async () => {
    const pane = mountSurface(ScopeItemPane)

    cardOf(pane.host, 'b').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await settle()

    expect(pane.entries.value).toEqual([{ id: 'a' }])
    expect(pane.focused.value).toBeNull()
  })

  test('a single click on a rail tile still toggles scope, once the double-click window passes', async () => {
    const rail = mountSurface(ScopeItemRail)

    tileOf(rail.host, 'b').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await settle()

    expect(rail.entries.value).toEqual([{ id: 'a' }])
  })

  test('a keyboard press on a rail tile toggles scope at once', async () => {
    const rail = mountSurface(ScopeItemRail)

    // A button activated by Enter or Space fires `click` with `detail` 0.
    tileOf(rail.host, 'b').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
    await nextTick()

    expect(rail.entries.value).toEqual([{ id: 'a' }])
  })

  test('a click still waiting out the window lands when the surface unmounts', async () => {
    const rail = mountSurface(ScopeItemRail)

    tileOf(rail.host, 'b').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    mounted!.app.unmount()

    expect(rail.entries.value).toEqual([{ id: 'a' }])
    mounted = null
  })
})

describe('a click still waiting out the window keeps its place in line', () => {
  test('a card click followed at once by its ⌖ toggles before it focuses', async () => {
    const pane = mountSurface(ScopeItemPane)

    cardOf(pane.host, 'b').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await nextTick()
    partOf(pane.host, 'b', 'data-scope-focus').dispatchEvent(
      new MouseEvent('click', { bubbles: true, detail: 1 }),
    )
    await settle()

    // The toggle landed first, so focus stashed the scope the click made.
    expect(pane.stashed.value).toEqual([{ id: 'a' }])
    expect(pane.focused.value).toBe('b')
    expect(pane.scopeEvents.value).toBe(1)
  })

  test('a card click followed at once by another card’s ●/○ keeps both, in order', async () => {
    const pane = mountSurface(ScopeItemPane)

    cardOf(pane.host, 'a').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await nextTick()
    partOf(pane.host, 'c', 'data-scope-toggle').dispatchEvent(
      new MouseEvent('click', { bubbles: true, detail: 1 }),
    )
    await settle()

    // The card's toggle ran first, and the button's toggle built on it rather
    // than on the scope from before it.
    expect(pane.scopeLog).toEqual([['b'], ['b', 'c']])
  })

  test('a tile click followed at once by a double-click on another tile toggles first', async () => {
    const rail = mountSurface(ScopeItemRail)

    tileOf(rail.host, 'a').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await nextTick()
    await doubleClick(tileOf(rail.host, 'b'))
    await settle()

    expect(rail.stashed.value).toEqual([{ id: 'b', subpath: 'Journal' }])
    expect(rail.focused.value).toBe('b')
  })

  test('focus entered from outside drops a card click still waiting', async () => {
    const pane = mountSurface(ScopeItemPane)

    cardOf(pane.host, 'b').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await nextTick()
    // The host enters focus some other way (a band, a shortcut).
    pane.stashed.value = pane.entries.value.map((e) => ({ ...e }))
    pane.focused.value = 'a'
    await settle()

    // A late toggle would edit the focused scope behind the stash's back.
    expect(pane.scopeEvents.value).toBe(0)
    expect(pane.entries.value).toEqual(ORIGINAL)
  })
})
